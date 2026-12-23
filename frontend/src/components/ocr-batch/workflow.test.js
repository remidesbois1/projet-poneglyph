import {describe,it,expect} from 'vitest';
import {reviewItems,pageProgress} from './workflow';
const region=(id,kind,extra={})=>({id,pageId:'p',effectiveDecision:{kind},...extra});
describe('guided chapter workflow',()=>{
    it('shows unresolved texts and pending audits, hides automatic and completed human decisions',()=>{
        const state={job:{},pages:[{id:'p',number:1},{id:'protected',excluded:true}],regions:[
            region('auto','auto'),region('disagree','unresolved'),region('later','deferred'),
            region('audit','auto',{audit:true}),region('done','confirmed',{audit:true,decision:{auditOutcome:'pass'}}),
            region('hidden','unresolved',{pageId:'protected'}),region('retired','unresolved',{retired:true})
        ]};
        expect(reviewItems(state).map(r=>r.id)).toEqual(['disagree','audit','later']);
    });
    it('keeps automatic agreements after audit failure, including old expanded-review jobs',()=>{
        const state={job:{expandedReview:true},pages:[{id:'p',number:1}],regions:[
            region('auto','auto'),region('done','corrected'),region('rejected','rejected'),region('later','deferred')
        ]};
        expect(reviewItems(state).map(r=>r.id)).toEqual(['later']);
    });
    it('prioritizes structural or failed evidence, then disagreements, then audits; deferrals remain last',()=>{
        const state={job:{},pages:[{id:'p',number:1}],regions:[region('audit','auto',{audit:true}),region('disagree','unresolved'),
            region('structural','unresolved',{flags:['split_merge_conflict']}),region('deferred','deferred',{flags:['split_merge_conflict']})]};
        expect(reviewItems(state).map(r=>r.id)).toEqual(['structural','disagree','audit','deferred']);
    });
    it('counts completed pages and partial current-page work without counting protected pages or obsolete tasks',()=>{
        const state={pages:[{id:'p1',number:1,discovered:true},{id:'p2',number:2,discovered:true},{id:'p3',number:3},{id:'x',number:4,excluded:true}],
            tasks:[{pageId:'p1',status:'finished'},{pageId:'p1',status:'queued',obsolete:true},{pageId:'p2',regionId:'r1',status:'finished'},{pageId:'p2',regionId:'r2',status:'queued'}]};
        expect(pageProgress(state)).toEqual(expect.objectContaining({total:3,done:1,percent:53,current:state.pages[1]}));
    });
    it('includes progress on other concurrent pages before the first page has finished',()=>{
        const state={pages:[{id:'p1',number:1},{id:'p2',number:2}],tasks:[{pageId:'p1',status:'queued'},{pageId:'p2',status:'finished'},{pageId:'p2',status:'queued'}]};
        expect(pageProgress(state).percent).toBe(5);
    });
});
