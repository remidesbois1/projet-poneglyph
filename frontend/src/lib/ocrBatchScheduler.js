import { failureOutcome, fingerprint, losslessCrop } from './ocrBatchAdapters';
import { abortableDelay, retryDelay } from './ocrBatchRetry';

// Every browser slot owns a worker (and thus its model/decoder state). A worker
// never receives concurrent runs. Page OCR may have two independent replicas;
// Recognizers may have independent replicas; native Python retains one lane.
export const modelMemoryMb = model => model.executionKey==='lighton3Webgpu'?6144
    : ['falconWebgpu','ppocrv6Line'].includes(model.executionKey)?1024:4096;
export async function executeConcurrentBatch({ getState, command, image, adapters, signal,
    decode = createImageBitmap, crop = losslessCrop, hash = fingerprint, onTask = () => {},
    wait = abortableDelay, windowSize = 8, parallelNative = false, browserWorkers = 3, discoveryWorkers = 2,
    recognizerWorkers = 1, browserMemoryBudgetMb = 0 }) {
    const stopped = new AbortController(), executionSignal = AbortSignal.any([signal, stopped.signal]);
    const check = () => executionSignal.throwIfAborted();
    const waiters = new Set();
    const wake = () => { for (const resolve of waiters) resolve(); waiters.clear(); };
    executionSignal.addEventListener('abort', wake, {once:true});
    const lanes = [];
    const addLane = (kind, adapter, discovery = false) => {
        const lane = {kind, adapter, discovery, key:null, task:null, bitmap:null, pageId:null,residentKey:null,residentMb:0};
        lanes.push(lane);return lane;
    };
    const browserCount = Math.max(2, Math.min(6, browserWorkers));
    for (let i=0;i<browserCount;i++) addLane('browser', adapters.fork({signal:executionSignal}), i<discoveryWorkers);
    addLane('cpu', adapters.fork({signal:executionSignal}));
    if (parallelNative) addLane('native', adapters.fork({signal:executionSignal}));
    const claimed = new Set();
    const pages = getState().pages.filter(p=>!p.excluded&&!p.applied).sort((a,b)=>a.number-b.number);
    try {
        for (let offset=0;offset<pages.length;offset+=windowSize) {
            check();
            const window=pages.slice(offset,offset+windowSize).filter(p=>getState().tasks.some(t=>t.pageId===p.id&&!t.obsolete&&t.status!=='finished'));
            const ids=new Set(window.map(p=>p.id)), originals=new Map();
            const pending=()=>getState().tasks.filter(t=>ids.has(t.pageId)&&!t.obsolete&&t.status!=='finished');
            let nextImage=0;
            const downloads=await Promise.allSettled(Array.from({length:Math.min(3,window.length)},async()=>{
                while(nextImage<window.length) {
                    check();const page=window[nextImage++],blob=await image(page.id,executionSignal);check();
                    if(await hash(blob)!==page.imageFingerprint)throw new Error('Empreinte de l’image différente du lot.');
                    originals.set(page.id,blob);
                }
            }));
            const failedDownload=downloads.find(r=>r.status==='rejected');
            if(failedDownload)throw failedDownload.reason;
            const fits=(lane,task)=>{
                const runtime=task.model.runtime;
                if(runtime==='wasm')return lane.kind==='cpu';
                if(lane.kind==='cpu')return false;
                if(runtime==='tauri')return parallelNative?lane.kind==='native':lane.kind==='browser';
                return lane.kind==='browser';
            };
            const heldElsewhere=(lane,task)=>{
                const limit=task.model.runtime==='tauri'||task.model.runtime==='wasm'?1
                    :task.regionId?Math.max(1,Math.min(2,recognizerWorkers)):discoveryWorkers;
                return lanes.filter(other=>other!==lane&&other.key===task.model.executionKey).length>=limit;
            };
            const fitsMemory=(lane,task)=>!browserMemoryBudgetMb||lane.kind!=='browser'
                ||lanes.reduce((sum,l)=>sum+(l.kind==='browser'&&l!==lane?l.residentMb:0),0)
                    +modelMemoryMb(task.model)<=browserMemoryBudgetMb;
            const choose=lane=>{
                const remaining=pending();
                const discovery=remaining.filter(t=>!t.regionId);
                let available=remaining.filter(t=>!claimed.has(t.id)&&fits(lane,t)&&!heldElsewhere(lane,t)&&fitsMemory(lane,t));
                if(lane.kind==='browser') {
                    available=available.filter(t=>Boolean(t.regionId)||lane.discovery);
                    // A native backend has one mutable loaded model: when it shares
                    // browser slots on smaller cards, reserve it across all slots.
                    available=available.filter(t=>t.model.runtime!=='tauri'||!lanes.some(other=>other!==lane&&other.key&&
                        getState().tasks.some(s=>s.model.executionKey===other.key&&s.model.runtime==='tauri')));
                }
                if(lane.key) {
                    const same=available.filter(t=>t.model.executionKey===lane.key);
                    if(same.length)available=same;
                    else {
                        const isRecognizer=getState().job.config.voters.some(m=>m.executionKey===lane.key);
                        if(isRecognizer&&discovery.length)return null; // retain weights until more pages arrive
                        lane.key=null;
                        // Releasing the key may unblock a waiting lane.
                        wake();
                    }
                }
                if(!available.length)return null;
                // Discovery-capable slots prioritize feeding the pipeline. Other
                // slots can already read regions while subsequent pages are read.
                const activePages=new Set(lanes.filter(l=>l!==lane&&l.task).map(l=>l.task.pageId));
                available.sort((a,b)=>Number(Boolean(a.regionId))-Number(Boolean(b.regionId))
                    ||Number(activePages.has(a.pageId))-Number(activePages.has(b.pageId))
                    ||window.findIndex(p=>p.id===a.pageId)-window.findIndex(p=>p.id===b.pageId)
                    ||a.model.executionKey.localeCompare(b.model.executionKey)||a.id.localeCompare(b.id));
                const task=available[0];
                lane.key=task.model.executionKey;lane.task=task;claimed.add(task.id);
                // Reserve before awaiting a load, so peers cannot overcommit.
                lane.residentKey=lane.key;lane.residentMb=lane.kind==='browser'?modelMemoryMb(task.model):0;
                return task;
            };
            const prepare=async(lane,task)=>{
                check();const page=getState().pages.find(p=>p.id===task.pageId),blob=originals.get(page.id);
                if(!task.regionId)return {page,input:blob,cropHash:null};
                if(lane.pageId!==page.id) {
                    lane.bitmap?.close();lane.bitmap=null;lane.pageId=null;
                    lane.bitmap=await decode(blob);lane.pageId=page.id;check();
                }
                const region=getState().regions.find(r=>r.id===task.regionId);
                const input=await crop(lane.bitmap,region.geometry);check();
                return {page,input,cropHash:await hash(input)};
            };
            const work=async lane=>{
                try {
                    while(true) {
                        check();const next=choose(lane);
                        if(!next) {
                            if(!pending().length)break;
                            if(!lane.key&&lane.residentKey) {
                                await lane.adapter.dispose();lane.residentKey=null;lane.residentMb=0;wake();continue;
                            }
                            // choose() and registration are synchronous, so a completion
                            // cannot slip between checking for work and subscribing.
                            await new Promise(resolve=>waiters.add(resolve));continue;
                        }
                        const attemptId=crypto.randomUUID();
                        const prepared=prepare(lane,next).then(value=>({value}),error=>({error}));lane.prepared=prepared;
                        await command({type:'start-task',taskId:next.id,attemptId});check();
                        const task=getState().tasks.find(t=>t.id===next.id),page=getState().pages.find(p=>p.id===task.pageId);
                        onTask(task,page);
                        const input=await prepared;let result;
                        try {
                            if(input.error)throw input.error;
                            result=await lane.adapter.run(task,page,input.value.input,input.value.cropHash);
                        } catch(error) {
                            check();await lane.adapter.dispose();lane.residentKey=null;lane.residentMb=0;wake();
                            result={...failureOutcome(error),artifactRevision:task.model.artifactRevision,imageFingerprint:page.imageFingerprint,
                                ...(task.regionId?{regionRevision:task.regionRevision}:{}),runtime:task.model.runtime||'browser-worker',truncated:null};
                        }
                        check();await command({type:'result',taskId:task.id,attemptId,result});
                        if(task.regionId&&result.error?.retryable&&task.attempt<3&&!getState().pages.some(p=>p.applied)) {
                            await wait(retryDelay(task.attempt,result.error.retryAfterMs),executionSignal);check();
                            await command({type:'retry',taskId:task.id,automatic:true});
                        }
                        claimed.delete(task.id);lane.task=null;wake();
                    }
                } catch(error) {stopped.abort(error);wake();throw error;}
                finally {await lane.prepared;lane.prepared=null;}
            };
            const results=await Promise.allSettled(lanes.map(work));
            for(const lane of lanes){lane.bitmap?.close();lane.bitmap=null;lane.pageId=null;lane.key=null;lane.task=null;}
            const failure=results.find(r=>r.status==='rejected');
            if(failure)throw failure.reason;
            originals.clear();
        }
    } finally {
        const wasAborted=executionSignal.aborted;
        stopped.abort();wake();executionSignal.removeEventListener('abort',wake);
        for(const lane of lanes){lane.bitmap?.close();lane.bitmap=null;}
        const cleanup=await Promise.allSettled([...lanes.map(lane=>lane.adapter.dispose()),adapters.dispose()]);
        const failure=cleanup.find(r=>r.status==='rejected');if(failure&&!wasAborted)throw failure.reason;
    }
}
