import {renderHook,waitFor,act,cleanup} from '@testing-library/react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
const m=vi.hoisted(()=>({api:{catalog:vi.fn(),list:vi.fn(),create:vi.fn(),get:vi.fn(),lease:vi.fn(),apply:vi.fn(),approve:vi.fn()},preflight:vi.fn(),local:{},worker:{releaseIdleModels:vi.fn()}}));
vi.mock('@/lib/api',()=>({ocrBatchApi:m.api}));
vi.mock('@/context/WorkerContext',()=>({useWorker:()=>m.worker}));
vi.mock('@/context/TauriLocalOcrContext',()=>({useTauriLocalOcrContext:()=>m.local}));
vi.mock('@/lib/ocrBatchAdapters',()=>({preflightModels:m.preflight,createBatchAdapters:vi.fn()}));
import {useOcrBatch} from './useOcrBatch';
import domain from '@poneglyph/shared/ocr-batch';
afterEach(cleanup);
beforeEach(()=>{
    vi.clearAllMocks();
    m.api.catalog.mockResolvedValue([{executionKey:'poneglyphLocal',runtime:'tauri',label:'Poneglyph'}]);
    m.api.list.mockResolvedValue([]);
    m.api.create.mockResolvedValue({job:{id:'new',revision:1},pages:[],tasks:[]});
    m.preflight.mockResolvedValue({errors:[],availability:{poneglyphLocal:{available:true}}});
    m.local.isTauri=true;
    m.local.refreshLocalDiagnostics=vi.fn().mockResolvedValue({health:{models:{base:{installed:true}}}});
    m.local.loadLocalTextModel=vi.fn().mockResolvedValue({ready:true});
    m.local.downloadLocalTextModel=vi.fn().mockResolvedValue({ok:true});
});
const selection={voterKeys:['poneglyphLocal'],discoveryKeys:[],policy:'review-only',auditRate:.05};
describe('durable chapter finalization',()=>{
    it('stops on a failed page, retains completed pages, and resumes only the remaining selection',async()=>{
        const check=vi.spyOn(domain,'applyPreconditions').mockImplementation(()=>[]);
        const pages=[1,2,3].map(n=>({id:`p${n}`,number:n}));
        let state={job:{id:'job',revision:1},pages,tasks:[],regions:[]};
        m.api.get.mockImplementation(async()=>state);m.api.lease.mockResolvedValue({owner:'owner',fence:1});
        m.api.apply.mockImplementation(async(_job,page)=>{
            if(page==='p2'&&state.job.revision===2)throw Object.assign(new Error('Conflit'),{response:{status:409}});
            state={...state,job:{...state.job,revision:state.job.revision+1},pages:state.pages.map(p=>p.id===page?{...p,applied:true}:p)};return state;
        });
        const {result}=renderHook(()=>useOcrBatch());await waitFor(()=>expect(result.current.catalog).toHaveLength(1));
        await act(()=>result.current.open('job'));
        await act(async()=>{await expect(result.current.applyAll()).rejects.toThrow('Conflit');});
        expect(result.current.state.pages[0].applied).toBe(true);
        expect(m.api.apply.mock.calls.map(c=>c[1])).toEqual(['p1','p2']);
        state={...state,job:{...state.job,revision:3}};
        await act(()=>result.current.open('job'));await act(()=>result.current.applyAll());
        expect(m.api.apply.mock.calls.map(c=>c[1])).toEqual(['p1','p2','p2','p3']);
        expect(result.current.state.pages.every(p=>p.applied)).toBe(true);check.mockRestore();
    });
});
describe('automatic model preparation',()=>{
    it('loads the installed native model before strict preflight and snapshot creation',async()=>{
        const {result}=renderHook(()=>useOcrBatch());await waitFor(()=>expect(result.current.catalog).toHaveLength(1));
        await act(()=>result.current.create(85,selection));
        expect(m.local.loadLocalTextModel).toHaveBeenCalledWith({owner:expect.any(String)});
        expect(m.local.loadLocalTextModel.mock.invocationCallOrder[0]).toBeLessThan(m.preflight.mock.invocationCallOrder[0]);
        expect(m.api.create).toHaveBeenCalledWith(expect.objectContaining({chapterId:85,config:expect.objectContaining({availability:{poneglyphLocal:{available:true}}})}));
    });
    it('downloads a missing native model automatically, then loads it',async()=>{
        m.local.refreshLocalDiagnostics.mockResolvedValue({health:{models:{base:{installed:false}}}});
        const {result}=renderHook(()=>useOcrBatch());await waitFor(()=>expect(result.current.catalog).toHaveLength(1));
        await act(()=>result.current.create(85,selection));
        expect(m.local.downloadLocalTextModel).toHaveBeenCalledOnce();
        expect(m.local.downloadLocalTextModel.mock.invocationCallOrder[0]).toBeLessThan(m.local.loadLocalTextModel.mock.invocationCallOrder[0]);
    });
    it('does not create a batch after a model load fails and releases ownership for retry',async()=>{
        m.local.loadLocalTextModel.mockResolvedValueOnce({error:'Chargement impossible'});
        const {result}=renderHook(()=>useOcrBatch());await waitFor(()=>expect(result.current.catalog).toHaveLength(1));
        await act(async()=>{await expect(result.current.create(85,selection)).rejects.toThrow('Chargement impossible');});
        expect(m.api.create).not.toHaveBeenCalled();
        await act(()=>result.current.create(85,selection));expect(m.api.create).toHaveBeenCalledOnce();
    });
    it('cancelling during native loading prevents a delayed batch from being created or started',async()=>{
        let finishLoad;
        m.local.loadLocalTextModel.mockImplementationOnce(()=>new Promise(resolve=>{finishLoad=resolve;}));
        const {result}=renderHook(()=>useOcrBatch());await waitFor(()=>expect(result.current.catalog).toHaveLength(1));
        let pending;act(()=>{pending=result.current.create(85,selection);});
        await waitFor(()=>expect(finishLoad).toBeTypeOf('function'));
        act(()=>result.current.cancelPreparation());
        await act(async()=>{finishLoad({ready:true});await pending;});
        expect(m.api.create).not.toHaveBeenCalled();expect(result.current.preparing).toBe(false);
    });
});
