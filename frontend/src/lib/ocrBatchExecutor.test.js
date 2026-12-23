import {describe,it,expect,vi} from 'vitest';
import {executeBatch,canParallelNative} from './ocrBatchExecutor';
import {adaptResult,workerRequest,failureOutcome} from './ocrBatchAdapters';
import {claimOcrResources,beginOcrOperation} from './ocrResourceOwnership';
import domain from '@poneglyph/shared/ocr-batch';
import service from '../../../backend/src/services/ocrBatchService';

const makeState=()=>{
    const voters=Array.from({length:5},(_,i)=>({recognizerId:`m${i}`,executionKey:`m${i}`,artifactRevision:'fake',lineage:`family${i%3}`,task:'region-transcription',settings:{}}));
    const detector={executionKey:'detector',recognizerId:'detector',artifactRevision:'fake',task:'region-detection',settings:{}};
    const pageEngine={...detector,executionKey:'page',recognizerId:'page',task:'page-transcription-with-regions'};
    const state={job:{id:'job',status:'running',revision:1,fence:1,config:{voters,detector,discovery:[pageEngine],policy:'supermajority',auditRate:1},auditSeed:'fixed',auditFrozen:false},
        pages:[1,2,3].map(n=>({id:`page${n}`,sourcePageId:n,number:n,width:200,height:200,imageFingerprint:'image',revision:1,baseline:[],excluded:false,discovered:false})),
        regions:[],tasks:[],predictions:[],attempts:[],decisions:[]};
    service.planDiscovery(state);return state;
};
const box=(id,x,y=0)=>({id,geometry:{x,y,w:25,h:25},text:''});

describe('durable chapter executor',()=>{
    it('only enables the native GPU lane with verified CUDA memory and compatible discovery engines',()=>{
        const config={voters:[{runtime:'tauri'}],discovery:[{runtime:'webgpu'}],detector:{runtime:'wasm'}};
        expect(canParallelNative({device:'cuda',gpu_memory_total_mb:32768},config)).toBe(true);
        expect(canParallelNative({device:'cuda',gpu_memory_total_mb:16384},config)).toBe(false);
        expect(canParallelNative(null,config)).toBe(false);
        expect(canParallelNative({device:'cpu',gpu_memory_total_mb:32768},config)).toBe(false);
        expect(canParallelNative({device:'cuda',gpu_memory_total_mb:32768},{...config,discovery:[{runtime:'tauri'}]})).toBe(false);
    });
    it('starts native crops as soon as a page is discovered, while the browser reads following pages',async()=>{
        let state=makeState(),releasePageTwo,nativeRan=false;
        for(const t of state.tasks.filter(t=>t.model.executionKey==='detector'))t.model.runtime='wasm';
        state.job.config.voters[0].runtime='tauri';
        const common={artifactRevision:'fake',imageFingerprint:'image',runtime:'fake',outcome:'text',text:'A',truncated:false};
        const run=async(task,page)=>{
            if(task.regionId&&task.model.runtime==='tauri'){
                nativeRan=true;releasePageTwo?.();
                return {...common,regionRevision:task.regionRevision};
            }
            if(!task.regionId&&task.model.executionKey==='page'&&page.number===2&&!nativeRan)
                await new Promise(resolve=>{releasePageTwo=resolve;});
            return {...common,...(task.regionId?{regionRevision:task.regionRevision}:{}),findings:task.regionId?[]:[box('one',0)]};
        };
        const cpu={dispose:vi.fn(),run},native={dispose:vi.fn(),run};let forks=0;
        const adapters={dispose:vi.fn(),run,fork:()=>forks++?native:cpu};
        await executeBatch({getState:()=>state,command:async cmd=>{state=service.transition(state,cmd,'admin');},adapters,
            signal:new AbortController().signal,parallelNative:true,image:async()=>({}),decode:async()=>({close:vi.fn()}),crop:async()=>({}),hash:async()=> 'image'});
        expect(nativeRan).toBe(true);expect(state.tasks.every(t=>t.status==='finished')).toBe(true);
        expect(native.dispose).toHaveBeenCalledOnce();
    });
    it('loads OCR models once per page window, overlaps the CPU detector, and bounds image downloads',async()=>{
        let state=makeState(),gpuActive=0,cpuActive=0,overlapped=false,downloads=0,peakDownloads=0;
        for(const task of state.tasks.filter(t=>t.model.executionKey==='detector'))task.model.runtime='wasm';
        const loads=[],cpuRuns=[],gpuRuns=[];let activeKey=null;
        const perform=async(task,page,cpu)=>{
            if(cpu){cpuActive++;cpuRuns.push(page.id);}else{gpuActive++;gpuRuns.push(page.id);expect(gpuActive).toBe(1);if(activeKey!==task.model.executionKey){loads.push(task.model.executionKey);activeKey=task.model.executionKey;}}
            overlapped ||= gpuActive>0&&cpuActive>0;
            await new Promise(resolve=>setTimeout(resolve,1));
            if(cpu)cpuActive--;else gpuActive--;
            return {artifactRevision:'fake',imageFingerprint:'image',runtime:'fake',outcome:'text',text:'A',truncated:false,
                ...(task.regionId?{regionRevision:task.regionRevision}:{}),findings:task.regionId?[]:[box('one',0)]};
        };
        const cpu={dispose:vi.fn(),run:(task,page)=>perform(task,page,true)};
        const adapters={dispose:vi.fn(),fork:()=>cpu,run:(task,page)=>perform(task,page,false)};
        await executeBatch({getState:()=>state,command:async cmd=>{state=service.transition(state,cmd,'admin');},
            adapters,signal:new AbortController().signal,
            image:async()=>{downloads++;peakDownloads=Math.max(peakDownloads,downloads);await new Promise(resolve=>setTimeout(resolve,1));downloads--;return {};},
            decode:async()=>({close:vi.fn()}),crop:async()=>({}),hash:async()=> 'image'});
        expect(overlapped).toBe(true);expect(peakDownloads).toBe(3);
        expect(cpuRuns).toHaveLength(3);expect(gpuRuns).toHaveLength(18);
        expect(loads).toHaveLength(6); // One page OCR + five voters, across all three pages (previously 18 loads).
        expect(state.tasks.every(t=>t.status==='finished')).toBe(true);
        expect(cpu.dispose).toHaveBeenCalledOnce();expect(adapters.dispose).toHaveBeenCalledOnce();
    });
    it('resumes a multi-page five-engine run; retains minority, missing detection, truncation, failure and a textless page',async()=>{
        let state=makeState(),controller=new AbortController(),interrupted=false;
        const commands=[],runs=[],bitmaps=[];
        const command=async cmd=>{commands.push(cmd);state=service.transition(state,cmd,'admin');
            if(!interrupted&&cmd.type==='result'&&state.predictions.filter(p=>p.regionId).length===2){interrupted=true;controller.abort();}};
        const adapters={dispose:vi.fn(),run:vi.fn(async(task,page)=>{
            runs.push(task.id);const common={artifactRevision:'fake',imageFingerprint:'image',runtime:'fake',outcome:'text',truncated:null,findings:[]};
            if(!task.regionId){
                const findings=page.number===3?[]:page.number===1?[box('normal',0),box('minority',80)]:[box('truncated',0),box('failure',80)];
                if(page.number===2&&task.model.executionKey==='page')findings.push(box('missed-by-yolo',0,80));
                return {...common,findings,outcome:findings.length?'text':'no_text'};
            }
            const r=state.regions.find(r=>r.id===task.regionId),name=r.sources[0].id;
            if(name==='failure'&&task.model.executionKey==='m4')throw Object.assign(new Error('timeout'),{code:'timeout'});
            return {...common,regionRevision:r.revision,text:name==='missed-by-yolo'?'Retrouvé':task.model.executionKey==='m4'?'B':'A',
                truncated:name==='truncated'&&task.model.executionKey==='m0'};
        })};
        const image=vi.fn(async()=>({})),decode=vi.fn(async()=>{const bitmap={close:vi.fn()};bitmaps.push(bitmap);return bitmap;});
        const run=()=>executeBatch({getState:()=>state,command,image,adapters,signal:controller.signal,decode,crop:async()=>({}),hash:async()=> 'image',wait:async()=>{}});
        await expect(run()).rejects.toMatchObject({name:'AbortError'});
        const completed=state.tasks.filter(t=>t.status==='finished').map(t=>t.id);
        state=JSON.parse(JSON.stringify(state));controller=new AbortController();state.job.fence++;
        await run();
        expect(state.regions).toHaveLength(5);expect(state.pages[2].discovered).toBe(true);
        expect(state.regions.some(r=>r.sources.some(s=>s.id==='missed-by-yolo'))).toBe(true);
        for(const id of completed)expect(runs.filter(x=>x===id)).toHaveLength(1);
        expect(state.tasks.every(t=>t.status==='finished')).toBe(true);
        const byName=name=>state.regions.find(r=>r.sources[0].id===name);
        expect(domain.decisionFor(state,byName('normal')).autoAccept).toBe(true);
        expect(domain.decisionFor(state,byName('normal')).winner.count).toBe(4);
        expect(domain.decisionFor(state,byName('failure')).autoAccept).toBe(false);
        expect(domain.decisionFor(state,byName('truncated')).reasons).toContain('truncation');
        await command({type:'freeze-audit'});
        expect(()=>domain.applyPreconditions(state,'page1')).toThrow('audit_pending');
        for(const original of [...state.regions]){
            const minority=original.sources[0].id==='minority';
            await command({type:'review',regionId:original.id,revision:1,kind:minority?'corrected':'confirmed',
                text:minority?'B':domain.decisionFor(state,original).winner.text,acknowledgeIncomplete:true});
        }
        expect(domain.summarize(state).auditFailed).toBe(1);
        expect(()=>domain.applyPreconditions(state,'page1')).toThrow('coverage_required');
        for(const p of state.pages){
            await command({type:'coverage',pageId:p.id,revision:p.revision,order:state.regions.filter(r=>r.pageId===p.id).map(r=>r.id),textless:p.number===3,acknowledgeFindings:true});
            expect(()=>domain.applyPreconditions(state,p.id)).not.toThrow();
        }
        expect(domain.summarize(state)).toMatchObject({humanConfirmed:4,humanCorrected:1,auditCompleted:3,auditFailed:1,inferenceFailed:1,unresolved:0});
        expect(state.predictions.filter(p=>p.regionId)).toHaveLength(27); // 25 first attempts + two bounded transient retries
        expect(state.predictions.filter(p=>!p.regionId)).toHaveLength(6);
        expect(bitmaps.every(b=>b.close.mock.calls.length===1)).toBe(true);
        expect(image).toHaveBeenCalledTimes(5); // Three prefetched pages; only two still have unfinished work on resume.
    });
    it('fences an unabortable late callback and never starts the next task after cancellation',async()=>{
        let state=makeState();const controller=new AbortController();let finish;
        state.job.config.voters[0].runtime='tauri';
        const command=vi.fn(async cmd=>{state=service.transition(state,cmd,'admin');});
        const adapters={dispose:vi.fn(),fork:()=>({dispose:vi.fn(),run:vi.fn()}),run:()=>new Promise(resolve=>{finish=resolve;})};
        const pending=executeBatch({getState:()=>state,command,image:async()=>({}),adapters,signal:controller.signal,
            decode:async()=>({close:vi.fn()}),hash:async()=> 'image',parallelNative:true});
        await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
        controller.abort();state=service.transition(state,{type:'cancel'},'admin');finish({outcome:'no_text'});
        await expect(pending).rejects.toMatchObject({name:'AbortError'});
        expect(state.job.status).toBe('cancelled');expect(state.predictions).toHaveLength(0);expect(command).toHaveBeenCalledTimes(1);
    });
});

describe('actual adapter contracts with lightweight messages',()=>{
    it('keeps explicit zero text, errors and unknown termination distinct',()=>{
        const task={regionId:'r',regionRevision:1,model:{task:'region-transcription',artifactRevision:'r1',settings:{}}};
        const p=adaptResult({text:'',rawText:'',artifactRevision:'r1'},task,{imageFingerprint:'image'},'crop');
        expect(p.outcome).toBe('no_text');expect(p.truncated).toBeNull();expect(p.rawResponse).toBe('');
        expect(()=>adaptResult({},task,{})).toThrow('absente');
        expect(failureOutcome(new Error('GPU device lost')).outcome).toBe('provider_error');
        expect(failureOutcome(Object.assign(new Error('time'),{code:'timeout'})).outcome).toBe('timeout');
    });
    it('preserves literal punctuation and rejects changed runtime identities',()=>{
        const task={regionId:'r',regionRevision:1,model:{task:'region-transcription',artifactRevision:'r1',settings:{}}};
        expect(adaptResult({text:'"éé !!"',rawText:'"éé !!"',artifactRevision:'r1'},task,{},'crop').text).toBe('"éé !!"');
        expect(()=>adaptResult({text:'A',artifactRevision:'other'},task,{})).toThrow('Révision');
    });
    it('terminates loading and removes listeners so ready cannot start cancelled work',async()=>{
        const listeners=new Map();const worker={addEventListener:(k,v)=>listeners.set(k,v),removeEventListener:(k)=>listeners.delete(k),postMessage:vi.fn(),terminate:vi.fn()};
        const controller=new AbortController(),pending=workerRequest(worker,{type:'init'},{signal:controller.signal,ready:true});
        controller.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});
        expect(worker.terminate).toHaveBeenCalledOnce();expect(listeners.size).toBe(0);
    });
    it('blocks model unload/reload races with other consumers',()=>{
        const end=beginOcrOperation();expect(()=>claimOcrResources('batch')).toThrow();end();
        const release=claimOcrResources('batch');expect(()=>beginOcrOperation()).toThrow();
        const own=beginOcrOperation('batch');own();release();const other=beginOcrOperation();other();
    });
});
