import { failureOutcome, fingerprint, losslessCrop } from './ocrBatchAdapters';
import { abortableDelay, retryDelay } from './ocrBatchRetry';
import { executeConcurrentBatch } from './ocrBatchScheduler';

export function canParallelNative(health,config) {
    return health?.device==='cuda'&&health.gpu_memory_total_mb>=24*1024
        &&config.voters.some(m=>m.runtime==='tauri')
        &&![config.detector,...config.discovery].some(m=>m.runtime==='tauri');
}

export function batchConcurrency(health,config) {
    const memory=health?.device==='cuda'?health.gpu_memory_total_mb:0;
    const parallelNative=canParallelNative(health,config);
    return {browserWorkers:memory>=30*1024?6:memory>=24*1024?4:memory>=16*1024?2:1,
        discoveryWorkers:memory>=30*1024?2:1,parallelNative,
        recognizerWorkers:memory>=24*1024?2:1,
        browserMemoryBudgetMb:memory?Math.floor(memory*.8)-(parallelNative?4096:0):0,
        windowSize:memory>=30*1024?16:8};
}

// Keep models resident across eight pages, with a CPU detector lane. On a CUDA
// device with >=24 GiB, one native model may overlap one browser model. Smaller
// or unknown devices keep one GPU lane. Completed results remain durable.
export async function executeBatch({ getState, command, image, adapters, signal,
    decode = createImageBitmap, crop = losslessCrop, hash = fingerprint, onTask = () => {},
    wait = abortableDelay, windowSize = 8, parallelNative = false, browserWorkers = 1, discoveryWorkers = 1,
    recognizerWorkers = 1, browserMemoryBudgetMb = 0 }) {
    if(browserWorkers>1&&adapters.fork)return executeConcurrentBatch({getState,command,image,adapters,signal,
        decode,crop,hash,onTask,wait,windowSize,parallelNative,browserWorkers,discoveryWorkers,recognizerWorkers,browserMemoryBudgetMb});
    const stopped = new AbortController();
    const executionSignal = AbortSignal.any([signal, stopped.signal]);
    const check = () => executionSignal.throwIfAborted();
    const pages = getState().pages.filter(p=>!p.excluded&&!p.applied).sort((a,b)=>a.number-b.number);
    const pending = (ids, discovery, key) => getState().tasks.filter(t=>ids.has(t.pageId)&&!t.obsolete&&t.status!=='finished'
        && Boolean(t.regionId)!==discovery && (!key||t.model.executionKey===key));
    const cpu = adapters.fork?.();
    const native=parallelNative?adapters.fork?.():null;
    const waiters=new Set(),wake=()=>{for(const resolve of waiters)resolve();waiters.clear();};
    executionSignal.addEventListener('abort',wake,{once:true});
    try {
        for(let offset=0;offset<pages.length;offset+=windowSize) {
            check();
            const window=pages.slice(offset,offset+windowSize).filter(p=>getState().tasks.some(t=>t.pageId===p.id&&!t.obsolete&&t.status!=='finished'));
            const ids=new Set(window.map(p=>p.id)), originals=new Map();
            let nextImage=0;
            const downloads=await Promise.allSettled(Array.from({length:Math.min(3,window.length)},async()=>{
                while(nextImage<window.length) {
                    const page=window[nextImage++];check();
                    const blob=await image(page.id,executionSignal);check();
                    if(await hash(blob)!==page.imageFingerprint)throw new Error('Empreinte de l’image différente du lot.');
                    originals.set(page.id,blob);
                }
            }));
            const downloadFailure=downloads.find(r=>r.status==='rejected');
            if(downloadFailure)throw downloadFailure.reason;
            const runGroup=async(key,lane,discovery)=>{
                let bitmap=null,currentPageId=null,prepared=null,inputOutcome=null;
                const prepare=async task=>{
                    check();const page=getState().pages.find(p=>p.id===task.pageId),blob=originals.get(page.id);
                    if(!task.regionId)return {page,input:blob,cropHash:null};
                    if(currentPageId!==page.id) {
                        bitmap?.close();bitmap=null;currentPageId=null;
                        bitmap=await decode(blob);currentPageId=page.id;check();
                    }
                    const region=getState().regions.find(r=>r.id===task.regionId);
                    const input=await crop(bitmap,region.geometry);check();
                    return {page,input,cropHash:await hash(input)};
                };
                try {
                    while(true) {
                        check();
                        const tasks=pending(ids,discovery,key).sort((a,b)=>
                            window.findIndex(p=>p.id===a.pageId)-window.findIndex(p=>p.id===b.pageId)||a.id.localeCompare(b.id));
                        const next=tasks[0];if(!next)break;
                        const attemptId=crypto.randomUUID();
                        if(prepared&&prepared.id!==next.id)await prepared.value.catch(()=>{});
                        const inputPromise=prepared?.id===next.id?prepared.value:prepare(next);
                        inputOutcome=inputPromise.then(value=>({value}),error=>({error}));
                        await command({type:'start-task',taskId:next.id,attemptId});check();
                        const task=getState().tasks.find(t=>t.id===next.id),page=getState().pages.find(p=>p.id===task.pageId);
                        onTask(task,page);
                        const input=await inputOutcome;let result;
                        try {
                            if(input.error)throw input.error;
                            const inference=lane.run(task,page,input.value.input,input.value.cropHash);
                            const following=tasks[1];
                            prepared=following?{id:following.id,value:prepare(following)}:null;
                            prepared?.value.catch(()=>{});
                            result=await inference;
                        } catch(error) {
                            check();await lane.dispose();
                            result={...failureOutcome(error),artifactRevision:task.model.artifactRevision,imageFingerprint:page.imageFingerprint,
                                ...(task.regionId?{regionRevision:task.regionRevision}:{}),runtime:task.model.runtime||'browser-worker',truncated:null};
                        }
                        check();await command({type:'result',taskId:task.id,attemptId,result});wake();
                        if(task.regionId&&result.error?.retryable&&task.attempt<3&&!getState().pages.some(p=>p.applied)) {
                            await wait(retryDelay(task.attempt,result.error.retryAfterMs),executionSignal);check();
                            await command({type:'retry',taskId:task.id,automatic:true});
                        }
                    }
                } finally {
                    await inputOutcome;await prepared?.value.catch(()=>{});bitmap?.close();
                }
            };
            const keys=discovery=>[...new Set(pending(ids,discovery).map(t=>t.model.executionKey))].sort();
            const cpuKeys=cpu?keys(true).filter(key=>pending(ids,true,key)[0]?.model.runtime==='wasm'):[];
            const nativeKeys=native?getState().job.config.voters.filter(m=>m.runtime==='tauri').map(m=>m.executionKey).sort():[];
            let discoveryComplete=false;
            const guarded=async work=>{try{await work();}catch(error){stopped.abort(error);wake();throw error;}};
            const nativeWork=guarded(async()=>{
                for(const key of nativeKeys) {
                    while(true) {
                        check();
                        if(pending(ids,false,key).length)await runGroup(key,native,false);
                        else if(discoveryComplete)break;
                        else await new Promise(resolve=>waiters.add(resolve));
                    }
                }
            });
            nativeWork.catch(()=>{});
            try {
                const discoveryLanes=await Promise.allSettled([
                    guarded(async()=>{for(const key of cpuKeys)await runGroup(key,cpu,true);}),
                    guarded(async()=>{for(const key of keys(true).filter(key=>!cpuKeys.includes(key)))await runGroup(key,adapters,true);}),
                ]);
                discoveryComplete=true;wake();
                const failure=discoveryLanes.find(r=>r.status==='rejected');if(failure)throw failure.reason;
                const readers=await Promise.allSettled([nativeWork,guarded(async()=>{
                    for(const key of keys(false).filter(key=>!nativeKeys.includes(key)))await runGroup(key,adapters,false);
                })]);
                const readFailure=readers.find(r=>r.status==='rejected');if(readFailure)throw readFailure.reason;
            } finally {discoveryComplete=true;wake();await nativeWork.catch(()=>{});}
            originals.clear();
        }
    } finally {stopped.abort();wake();executionSignal.removeEventListener('abort',wake);await cpu?.dispose();await native?.dispose();await adapters.dispose();}
}
