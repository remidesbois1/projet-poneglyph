const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const d=require('@poneglyph/shared/ocr-batch');
const {transition,planDiscovery,createOcrBatchService}=require('../src/services/ocrBatchService');
const {evaluate,exportRecords}=require('@poneglyph/shared/ocr-batch/evaluation');
const {syntheticFixture}=require('../scripts/evaluate_ocr_batch');
function fixture(){
  const voters=Array.from({length:5},(_,i)=>({recognizerId:`m${i}`,executionKey:`e${i}`,artifactRevision:'r',lineage:`f${i%2}`,task:'region-transcription',settings:{}}));
  const detector={executionKey:'detector',recognizerId:'detector',artifactRevision:'r',task:'region-detection',settings:{}};
  const s={job:{id:'job',status:'running',revision:1,fence:1,leaseOwner:'owner',config:{voters,detector,discovery:[],policy:'supermajority'},auditSeed:'seed',auditFrozen:false},
    pages:[{id:'page',sourcePageId:1,revision:1,imageFingerprint:'image',width:100,height:100,baseline:[],excluded:false,discovered:false}],
    regions:[],tasks:[],attempts:[],predictions:[],decisions:[]};
  planDiscovery(s);return s;
}
function complete(s,task,result){
  const attemptId=crypto.randomUUID();s=transition(s,{type:'start-task',taskId:task.id,attemptId},'admin');
  return transition(s,{type:'result',taskId:task.id,attemptId,result:{artifactRevision:'r',imageFingerprint:'image',runtime:'fake',
    ...(task.regionId?{regionRevision:task.regionRevision}:{}),outcome:'text',...result}},'admin');
}
function settled(){let s=fixture();s=complete(s,s.tasks[0],{findings:[{id:'x',geometry:{x:0,y:0,w:10,h:10},text:''}]});
  for(const t of s.tasks.filter(t=>t.regionId))s=complete(s,t,{text:'A'});return s;}

test('consensus cannot overwrite an existing annotation without an explicit human decision',()=>{
  let s=settled();s.regions[0].existingBubbleId=7;
  s.pages[0].baseline=[{id:7,texte_propose:'Texte humain original'}];
  assert.equal(d.decisionFor(s,s.regions[0]).autoAccept,false);
  assert.ok(d.decisionFor(s,s.regions[0]).reasons.includes('existing_annotation_conflict'));
  assert.equal(d.effectiveDecision(s,s.regions[0]).kind,'unresolved');
  s=transition(s,{type:'review',regionId:s.regions[0].id,revision:1,kind:'confirmed',text:'A'},'admin');
  assert.equal(d.effectiveDecision(s,s.regions[0]).kind,'confirmed');
});

test('pause during loading fences callbacks and resume creates attempts rather than votes',()=>{
  let s=fixture();const task=s.tasks[0],attemptId=crypto.randomUUID();
  s=transition(s,{type:'start-task',taskId:task.id,attemptId},'admin');
  assert.throws(()=>transition(s,{type:'start-task',taskId:task.id,attemptId:crypto.randomUUID()},'admin'),/task_already_running/);
  s=transition(s,{type:'pause'},'admin');
  assert.throws(()=>transition(s,{type:'result',taskId:task.id,attemptId,result:{}},'admin'),/job_paused/);
  s.job.fence++;s=transition(s,{type:'resume'},'admin');s=complete(s,s.tasks[0],{outcome:'no_text',findings:[]});
  assert.equal(s.attempts.length,2);assert.equal(s.predictions.length,1);assert.equal(s.pages[0].discovered,true);
});
test('stolen leases and cancel prevent late and out-of-order responses',()=>{
  let s=fixture();const id=s.tasks[0].id,attemptId=crypto.randomUUID();s=transition(s,{type:'start-task',taskId:id,attemptId},'admin');
  s.job.fence++;
  assert.throws(()=>transition(s,{type:'result',taskId:id,attemptId,result:{}},'admin'),/stale_fence/);
  s=transition(s,{type:'start-task',taskId:id,attemptId:crypto.randomUUID()},'admin');
  assert.throws(()=>transition(s,{type:'result',taskId:id,attemptId,result:{}},'admin'),/stale_attempt/);
  s=transition(s,{type:'cancel'},'admin');assert.throws(()=>transition(s,{type:'resume'},'admin'),/job_cancelled/);
});
test('foreign task, region and page IDs fail membership validation',()=>{
  const s=settled();for(const cmd of [{type:'retry',taskId:'foreign'},{type:'review',regionId:'foreign'},
    {type:'coverage',pageId:'foreign'},{type:'geometry',pageId:'foreign'}])assert.throws(()=>transition(s,cmd,'admin'),/n’appartient pas/);
});
test('geometry edits preserve stable identity, increment revision and invalidate all dependent state',()=>{
  let s=settled(),r=s.regions[0];s=transition(s,{type:'freeze-audit'},'admin');
  s=transition(s,{type:'review',regionId:r.id,revision:1,kind:'confirmed',text:'A'},'admin');
  s=transition(s,{type:'coverage',pageId:'page',revision:1,order:[r.id],textless:false},'admin');
  s=transition(s,{type:'geometry',pageId:'page',revision:1,replaceIds:[r.id],geometries:[{x:1,y:1,w:10,h:10}]},'admin');
  assert.equal(s.regions[0].id,r.id);assert.equal(s.regions[0].revision,2);assert.equal(s.regions[0].decision,null);
  assert.equal(s.pages[0].coverage,null);assert.equal(s.job.auditFrozen,false);assert.equal(s.predictions.length,6);
  assert.equal(d.effectiveDecision(s,s.regions[0]).kind,'unresolved');
  assert.throws(()=>transition(s,{type:'review',regionId:r.id,revision:1,kind:'confirmed',text:'A'},'admin'),/stale_region/);
});
test('retry preserves diagnostic failure and cannot use prior success until new attempt finishes',()=>{
  let s=settled(),r=s.regions[0],task=s.tasks.find(t=>t.regionId);assert.equal(d.effectiveDecision(s,r).kind,'auto');
  s=transition(s,{type:'retry',taskId:task.id},'admin');assert.equal(d.effectiveDecision(s,s.regions[0]).kind,'unresolved');
  assert.equal(s.predictions.length,6);s=complete(s,s.tasks.find(t=>t.id===task.id),{outcome:'timeout',error:{message:'timeout',retryable:true}});
  assert.equal(d.decisionFor(s,s.regions[0]).n,5);assert.equal(d.summarize(s).inferenceFailed,1);
  assert.throws(()=>transition(s,{type:'review',regionId:r.id,revision:1,kind:'confirmed',text:'A'},'admin'),/incomplete_evidence_ack_required/);
  s=transition(s,{type:'review',regionId:r.id,revision:1,kind:'confirmed',text:'A',acknowledgeIncomplete:true},'admin');
  assert.equal(d.summarize(s).humanConfirmed,1);assert.equal(d.summarize(s).inferenceFailed,1);
});
test('discovery retry explicitly retires dependent regions and retains every previous prediction',()=>{
  let s=settled(),task=s.tasks.find(t=>!t.regionId),old=s.regions[0].id;
  assert.throws(()=>transition(s,{type:'retry-discovery',taskId:task.id,pageRevision:1},'admin'),/stale_page/);
  s=transition(s,{type:'retry-discovery',taskId:task.id,pageRevision:1,confirmReset:true},'admin');
  assert.equal(s.regions[0].retired,true);assert.equal(s.predictions.length,6);assert.equal(s.pages[0].discovered,false);
  s=complete(s,s.tasks.find(t=>t.id===task.id),{findings:[{id:'new',geometry:{x:10,y:10,w:20,h:20},text:''}]});
  assert.equal(s.regions.filter(r=>!r.retired).length,1);assert.notEqual(s.regions.find(r=>!r.retired).id,old);
  assert.equal(s.tasks.filter(t=>t.regionId&&!t.obsolete).length,5);
});
test('automatic retries require a transient error and stop after three attempts',()=>{
  let s=settled(),task=s.tasks.find(t=>t.regionId);
  assert.throws(()=>transition(s,{type:'retry',taskId:task.id,automatic:true},'admin'),/retry_limit/);
  s=transition(s,{type:'retry',taskId:task.id},'admin');
  s=complete(s,s.tasks.find(t=>t.id===task.id),{outcome:'timeout',error:{retryable:true}});
  s=transition(s,{type:'retry',taskId:task.id,automatic:true},'admin');
  s=complete(s,s.tasks.find(t=>t.id===task.id),{outcome:'timeout',error:{retryable:true}});
  assert.throws(()=>transition(s,{type:'retry',taskId:task.id,automatic:true},'admin'),/retry_limit/);
});
test('undo/redo and deferral counts reconcile without deleting failures or candidates',()=>{
  let s=settled(),id=s.regions[0].id;
  s=transition(s,{type:'review',regionId:id,revision:1,kind:'deferred'},'admin');assert.equal(d.summarize(s).deferred,1);assert.equal(d.summarize(s).humanConfirmed,0);
  s=transition(s,{type:'review',regionId:id,revision:1,kind:'corrected',text:'Aa'},'admin');assert.equal(s.regions[0].decision.incorrectAgreement,true);
  s=transition(s,{type:'undo',regionId:id},'admin');assert.equal(d.summarize(s).deferred,1);
  s=transition(s,{type:'redo',regionId:id},'admin');assert.equal(d.summarize(s).humanCorrected,1);assert.equal(s.predictions.length,6);
});
test('geometry, retries and audit rewrites cannot change a partially published chapter',()=>{
  let s=settled();s=transition(s,{type:'freeze-audit'},'admin');s.pages.push({id:'published',applied:true});
  for(const cmd of [{type:'retry',taskId:s.tasks.find(t=>t.regionId).id},{type:'review',regionId:s.regions[0].id},
    {type:'geometry',pageId:'page',revision:1,replaceIds:[],geometries:[]},{type:'expand-review'}])assert.throws(()=>transition(s,cmd,'admin'),/application a commencé/);
});
test('retrying and resampling cannot hide an observed audit failure',()=>{
  let s=settled(),r=s.regions[0],task=s.tasks.find(t=>t.regionId);
  s=transition(s,{type:'freeze-audit'},'admin');
  s=transition(s,{type:'review',regionId:r.id,revision:1,kind:'corrected',text:'B'},'admin');
  s=transition(s,{type:'retry',taskId:task.id},'admin');
  s=complete(s,s.tasks.find(t=>t.id===task.id),{text:'A'});
  s=transition(s,{type:'freeze-audit'},'admin');
  s=transition(s,{type:'review',regionId:r.id,revision:1,kind:'confirmed',text:'A'},'admin');
  s=transition(s,{type:'coverage',pageId:'page',revision:s.pages[0].revision,order:[r.id]},'admin');
  assert.equal(d.summarize(s).auditFailed,0);assert.equal(s.job.auditFailureDetected,true);
  assert.doesNotThrow(()=>d.applyPreconditions(s,'page'));
});
test('service rejects unowned fencing tokens before mutation and replays the same operation',async()=>{
  let s=settled(),saved=0,replay=null;
  const repo={get:async()=>s,event:async()=>replay,save:async()=>{saved++;}};
  const service=createOcrBatchService(repo);
  await assert.rejects(service.command('admin','job',{owner:'other',fence:1},{type:'pause'},'op'),/stale_fence/);assert.equal(saved,0);
  const command={type:'pause'};const {sha256}=require('../src/services/ocrBatchService');replay={requestHash:sha256(d.stableStringify(command))};
  assert.equal(await service.command('admin','job',{owner:'other',fence:0},command,'op'),s);assert.equal(saved,0);
});
test('case and audit preferences reuse all predictions and human decisions without forced global review',()=>{
  let s=settled(),r=s.regions[0];s=transition(s,{type:'freeze-audit'},'admin');
  s=transition(s,{type:'review',regionId:r.id,revision:1,kind:'corrected',text:'B'},'admin');
  s.job.expandedReview=true;const before=structuredClone(s);
  s=transition(s,{type:'review-options',ignoreCase:true,auditRate:0},'admin');
  assert.deepEqual(s.predictions,before.predictions);assert.deepEqual(s.decisions,before.decisions);
  assert.deepEqual(s.regions[0].decision,before.regions[0].decision);assert.equal(s.regions[0].audit,null);
  assert.equal(s.job.expandedReview,false);assert.equal(s.job.auditFailureDetected,true);
  assert.equal(s.job.config.ignoreCase,true);assert.equal(s.job.config.auditRate,0);
  assert.equal(s.job.reviewPreferencesHistory.length,1);
  s=transition(s,{type:'coverage',pageId:'page',revision:1,order:[r.id]},'admin');
  assert.doesNotThrow(()=>d.applyPreconditions(s,'page'));
});
test('a case-only human change follows the configured comparison policy during audit',()=>{
  let s=settled();s.job.config.ignoreCase=true;s=transition(s,{type:'freeze-audit'},'admin');
  const r=s.regions[0];s=transition(s,{type:'review',regionId:r.id,revision:1,kind:'corrected',text:'a'},'admin');
  assert.equal(s.regions[0].decision.auditOutcome,'pass');assert.equal(s.regions[0].decision.incorrectAgreement,false);
  assert.equal(s.regions[0].decision.text,'a');
});
test('one failed audit correction leaves the other regions automatically accepted and publishable',()=>{
  let s=settled(),first=s.regions[0];
  s.regions.push({...structuredClone(first),id:'second'});
  const tasks=s.tasks.filter(t=>t.regionId===first.id);
  s.tasks.push(...tasks.map(t=>({...structuredClone(t),id:`${t.id}-second`,regionId:'second'})));
  s.predictions.push(...s.predictions.filter(p=>p.regionId===first.id).map(p=>({...structuredClone(p),id:`${p.id}-second`,taskId:`${p.taskId}-second`,regionId:'second'})));
  s=transition(s,{type:'freeze-audit'},'admin');
  const audited=s.regions.find(r=>r.audit),other=s.regions.find(r=>r.id!==audited.id);
  s=transition(s,{type:'review',regionId:audited.id,revision:1,kind:'corrected',text:'B'},'admin');
  s=transition(s,{type:'coverage',pageId:'page',revision:1,order:[first.id,'second']},'admin');
  assert.equal(s.job.auditFailureDetected,true);assert.equal(d.effectiveDecision(s,other).kind,'auto');
  assert.equal(s.regions.find(r=>r.id===other.id).decision,null);assert.doesNotThrow(()=>d.applyPreconditions(s,'page'));
});
test('task batches commit once, remain atomic on a bad member and replay without duplicating evidence',async()=>{
  let s=settled();s=transition(s,{type:'retry',taskId:s.tasks.find(t=>t.regionId).id},'admin');
  const id=s.tasks.find(t=>t.regionId).id,attemptId=crypto.randomUUID();
  const command={type:'task-batch',commands:[{type:'start-task',taskId:id,attemptId},
    {type:'result',taskId:id,attemptId,result:{outcome:'text',text:'A',artifactRevision:'r',imageFingerprint:'image',regionRevision:1,runtime:'fake'}}]};
  const before=structuredClone(s),pristine=structuredClone(s);let writes=0,replay=null;
  const repo={get:async()=>s,event:async()=>replay,save:async args=>{writes++;s=structuredClone(s);Object.assign(s.job,args.job);s.job.revision++;replay={requestHash:args.requestHash};}};
  const service=createOcrBatchService(repo),lease={owner:'owner',fence:1};
  const done=await service.command('admin','job',lease,command,'op');
  assert.equal(writes,1);assert.equal(done.predictions.length,before.predictions.length+1);
  await service.command('admin','job',lease,command,'op');assert.equal(writes,1);
  assert.throws(()=>transition(before,{type:'task-batch',commands:[command.commands[0],{type:'result',taskId:'foreign'}]},'admin'),/appartient pas/);
  assert.deepEqual(before,pristine);
  assert.throws(()=>transition(before,{type:'task-batch',commands:[{type:'cancel'}]},'admin'),/invalid_command_batch/);
});
test('short task snapshot reuse avoids rereading the chapter, but SQL conflicts drop the cache',async()=>{
  let stored=fixture(),reads=0,writes=0,conflict=false;
  const repo={get:async()=>{reads++;return structuredClone(stored);},event:async()=>null,save:async args=>{
    if(conflict)throw Object.assign(new Error('revision conflict'),{code:'40001'});
    assert.equal(args.expectedRevision,stored.job.revision);writes++;
    stored.job={...args.job,revision:stored.job.revision+1};
    for(const [key,rows] of Object.entries(args.patch))for(const row of rows){const i=stored[key].findIndex(x=>x.id===row.id);if(i>=0)stored[key][i]=row;else stored[key].push(row);}
  }};
  const service=createOcrBatchService(repo),lease={owner:'owner',fence:1},task=stored.tasks[0],attemptId=crypto.randomUUID();
  await service.command('admin','job',lease,{type:'start-task',taskId:task.id,attemptId},'start');
  await service.command('admin','job',lease,{type:'result',taskId:task.id,attemptId,result:{outcome:'text',findings:[{id:'one',geometry:{x:0,y:0,w:10,h:10}}],artifactRevision:'r',imageFingerprint:'image',runtime:'fake'}},'result');
  assert.equal(reads,1);assert.equal(writes,2);assert.equal(stored.predictions.length,1);
  const work=stored.tasks.find(t=>t.regionId),a=crypto.randomUUID();
  conflict=true;await assert.rejects(service.command('admin','job',lease,{type:'start-task',taskId:work.id,attemptId:a},'conflict'),/revision conflict/);
  const beforeReads=reads;conflict=false;
  await service.command('admin','job',lease,{type:'pause'},'pause');assert.equal(reads,beforeReads+2);
});
test('offline evaluation exposes minority-correct and wrong-unanimous outcomes and forbids split leakage',()=>{
  const fixture=syntheticFixture(),report=evaluate(fixture);assert.equal(report.synthetic,true);
  const r=report.reports['test:supermajority'];assert.deepEqual(r.autoAcceptanceCoverage,{numerator:3,denominator:4});
  assert.deepEqual(r.wrongAutoAccept,{numerator:2,denominator:3});assert.deepEqual(r.minorityOnlyCorrect,['minority']);assert.deepEqual(r.wrongUnanimous,['wrong-unanimous']);
  fixture.records[0].split='calibration';assert.throws(()=>evaluate(fixture),/disjoints/);
});
test('exports exclude pseudo-labels unless explicitly requested and never imply independent gold labels',()=>{
  let s=settled();assert.deepEqual(exportRecords(s),[]);assert.equal(exportRecords(s,{includePseudoLabels:true})[0].provenance,'consensus_only');
  s=transition(s,{type:'review',regionId:s.regions[0].id,revision:1,kind:'confirmed',text:'A'},'admin');
  assert.equal(exportRecords(s)[0].provenance,'human_confirmed');assert.equal(exportRecords(s)[0].independentlyLabeled,false);
});
