import {describe,it,expect,vi} from 'vitest';
import {executeBatch,batchConcurrency} from './ocrBatchExecutor';
import service from '../../../backend/src/services/ocrBatchService';

const fixture=()=>{
    const model=(key,task,runtime)=>({executionKey:key,recognizerId:key,artifactRevision:'fake',lineage:key,task,runtime,settings:{}});
    const voters=[model('native','region-transcription','tauri'),...['a','b','c','d'].map(k=>model(k,'region-transcription','webgpu'))];
    const state={job:{id:'job',status:'running',revision:1,fence:1,config:{voters,
        detector:model('detector','region-detection','wasm'),discovery:[model('page','page-transcription-with-regions','webgpu')],
        policy:'supermajority',auditRate:0.05},auditSeed:'fixed',auditFrozen:false},
        pages:[1,2,3].map(n=>({id:`p${n}`,sourcePageId:n,number:n,width:200,height:200,imageFingerprint:'image',revision:1,baseline:[],excluded:false,discovered:false})),
        regions:[],tasks:[],predictions:[],attempts:[],decisions:[]};
    service.planDiscovery(state);return state;
};
const result=task=>({artifactRevision:'fake',imageFingerprint:'image',runtime:'fake',outcome:'text',text:'A',truncated:false,
    ...(task.regionId?{regionRevision:task.regionRevision}:{}),findings:task.regionId?[]:[{id:'one',geometry:{x:1,y:1,w:25,h:25},text:''}]});
const inputs={image:async()=>({}),decode:async()=>({close:vi.fn()}),crop:async()=>({}),hash:async()=> 'image'};
const options={browserWorkers:3,discoveryWorkers:2,parallelNative:true};

describe('bounded multi-model, multi-page scheduler',()=>{
    it('adapts slots to GPU memory and does not guess unknown hardware',()=>{
        const config=fixture().job.config;
        expect(batchConcurrency({device:'cuda',gpu_memory_total_mb:32607},config)).toEqual({browserWorkers:6,discoveryWorkers:2,parallelNative:true,recognizerWorkers:2,browserMemoryBudgetMb:21989,windowSize:16});
        expect(batchConcurrency({device:'cuda',gpu_memory_total_mb:24576},config)).toMatchObject({browserWorkers:4,discoveryWorkers:1,parallelNative:true,recognizerWorkers:2});
        expect(batchConcurrency({device:'cuda',gpu_memory_total_mb:16384},config)).toMatchObject({browserWorkers:2,discoveryWorkers:1,parallelNative:false,recognizerWorkers:1});
        expect(batchConcurrency({device:'cpu',gpu_memory_total_mb:32768},config).browserWorkers).toBe(1);
        expect(batchConcurrency(null,config)).toMatchObject({browserWorkers:1,discoveryWorkers:1,parallelNative:false,recognizerWorkers:1});
    });
    it('reads two pages concurrently and streams distinct recognizers before discovery finishes, without duplicate claims',async()=>{
        let state=fixture(),releaseFirstPages,releaseLastPage;
        const firstPages=new Set(),started=[],active=new Map(),loads=[],instances=[];
        const barrier=new Promise(resolve=>{releaseFirstPages=resolve;});
        let nativeOverlap=false,browserOverlap=false,multiPage=false;
        const makeAdapter=()=>{
            let key=null,running=0;
            const adapter={dispose:vi.fn(),fork:()=>makeAdapter(),run:async(task,page)=>{
                expect(++running).toBe(1);started.push(task.id);
                if(key!==task.model.executionKey){loads.push(task.model.executionKey);key=task.model.executionKey;}
                active.set(task.id,{task,page});
                multiPage ||= new Set([...active.values()].map(v=>v.page.id)).size>1;
                const readers=[...active.values()].filter(v=>v.task.regionId);
                nativeOverlap ||= readers.some(v=>v.task.model.runtime==='tauri')&&[...active.values()].some(v=>v.task.model.executionKey==='page');
                browserOverlap ||= readers.some(v=>v.task.model.runtime==='webgpu')&&[...active.values()].some(v=>v.task.model.executionKey==='page');
                if(browserOverlap&&nativeOverlap)releaseLastPage?.();
                if(task.model.executionKey==='page'&&page.number<=2){firstPages.add(page.id);if(firstPages.size===2)releaseFirstPages();await barrier;}
                if(task.model.executionKey==='page'&&page.number===3&&!(browserOverlap&&nativeOverlap))await new Promise(resolve=>{releaseLastPage=resolve;});
                await new Promise(resolve=>setTimeout(resolve,2));active.delete(task.id);running--;return result(task);
            }};instances.push(adapter);return adapter;
        };
        const adapters=makeAdapter();
        await executeBatch({...inputs,...options,getState:()=>state,command:async cmd=>{state=service.transition(state,cmd,'admin');},adapters,signal:new AbortController().signal});
        expect(firstPages.size).toBe(2);expect(multiPage).toBe(true);expect(nativeOverlap).toBe(true);expect(browserOverlap).toBe(true);
        expect(new Set(started).size).toBe(started.length);expect(state.tasks.every(t=>t.status==='finished')).toBe(true);
        expect(state.predictions).toHaveLength(21);expect(loads.filter(k=>k==='page')).toHaveLength(2);
        for(const key of ['detector','native','a','b','c','d'])expect(loads.filter(k=>k===key)).toHaveLength(1);
        for(const adapter of instances)expect(adapter.dispose).toHaveBeenCalled();
    });
    it('uses two replicas of one recognizer on different pages and respects the resident memory budget',async()=>{
        let state=fixture();state.job.config.discovery=[];
        state.job.config.voters=state.job.config.voters.filter(m=>['a','b','c'].includes(m.executionKey));
        state.tasks=[];service.planDiscovery(state);
        const active=new Map(),resident=new Map();let sameModelPages=false,peakMemory=0,peakReaders=0;
        const makeAdapter=()=>{
            const id=crypto.randomUUID();
            return {fork:()=>makeAdapter(),dispose:vi.fn(async()=>{resident.delete(id);}),run:async(task,page)=>{
                if(task.model.runtime==='webgpu')resident.set(id,4096);
                const memory=[...resident.values()].reduce((a,b)=>a+b,0);peakMemory=Math.max(peakMemory,memory);
                expect(memory).toBeLessThanOrEqual(16384);
                active.set(id,{task,page});
                const readers=[...active.values()].filter(v=>v.task.regionId);
                peakReaders=Math.max(peakReaders,readers.length);
                for(const value of readers) {
                    const copies=readers.filter(v=>v.task.model.executionKey===value.task.model.executionKey);
                    expect(copies.length).toBeLessThanOrEqual(2);
                    sameModelPages ||= new Set(copies.map(v=>v.page.id)).size===2;
                }
                await new Promise(resolve=>setTimeout(resolve,5));active.delete(id);return result(task);
            }};
        };
        await executeBatch({...inputs,browserWorkers:6,discoveryWorkers:2,recognizerWorkers:2,browserMemoryBudgetMb:16384,
            getState:()=>state,command:async cmd=>{state=service.transition(state,cmd,'admin');},adapters:makeAdapter(),signal:new AbortController().signal});
        expect(sameModelPages).toBe(true);expect(peakReaders).toBeGreaterThan(2);expect(peakMemory).toBe(16384);
        expect(state.tasks.every(t=>t.status==='finished')).toBe(true);expect(resident.size).toBe(0);
        expect(new Set(state.predictions.map(p=>p.taskId)).size).toBe(state.tasks.length);
    });
    it('drains all lanes on cancellation, fences late results, and resumes completed tasks without re-running them',async()=>{
        let state=fixture(),controller=new AbortController(),cancelled=false;
        const runs=[];
        const makeAdapter=()=>({dispose:vi.fn(),fork:()=>makeAdapter(),run:async task=>{
            runs.push(task.id);await new Promise(resolve=>setTimeout(resolve,2));return result(task);
        }});
        const adapters=makeAdapter();
        const command=async cmd=>{
            state=service.transition(state,cmd,'admin');
            if(!cancelled&&cmd.type==='result'&&state.predictions.length>=7){cancelled=true;controller.abort();state=service.transition(state,{type:'pause'},'admin');}
        };
        const run=()=>executeBatch({...inputs,...options,getState:()=>state,command,adapters,signal:controller.signal});
        await expect(run()).rejects.toMatchObject({name:'AbortError'});
        const finished=state.tasks.filter(t=>t.status==='finished').map(t=>t.id),predictions=state.predictions.length;
        await new Promise(resolve=>setTimeout(resolve,5));expect(state.predictions).toHaveLength(predictions);
        expect(state.tasks.some(t=>t.status==='running')).toBe(false);
        state=JSON.parse(JSON.stringify(state));state=service.transition(state,{type:'resume'},'admin');controller=new AbortController();
        await run();
        for(const id of finished)expect(runs.filter(t=>t===id)).toHaveLength(1);
        expect(state.tasks.every(t=>t.status==='finished')).toBe(true);expect(state.predictions).toHaveLength(21);
    });
    it('aborts peer workers when persistence fails instead of leaving waiting lanes alive',async()=>{
        let state=fixture();const signals=[],instances=[];
        const makeAdapter=signal=>{
            const adapter={dispose:vi.fn(),fork:({signal:child})=>{signals.push(child);return makeAdapter(child);},run:async task=>{
                if(task.model.executionKey==='page')await new Promise((resolve,reject)=>{
                    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
                });
                return result(task);
            }};instances.push(adapter);return adapter;
        };
        const adapters=makeAdapter(new AbortController().signal);
        await expect(executeBatch({...inputs,...options,getState:()=>state,command:async cmd=>{
            if(cmd.type==='result')throw new Error('Persistence unavailable');
            state=service.transition(state,cmd,'admin');
        },adapters,signal:new AbortController().signal})).rejects.toThrow('Persistence unavailable');
        expect(signals.every(s=>s.aborted)).toBe(true);expect(state.predictions).toHaveLength(0);
        for(const adapter of instances)expect(adapter.dispose).toHaveBeenCalledOnce();
    });
});
