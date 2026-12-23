const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {transition,changes,planDiscovery}=require('../src/services/ocrBatchService');
const d=require('@poneglyph/shared/ocr-batch');
const actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',owner=crypto.randomUUID();

test('PostgreSQL: staging, leases, rollback, private memberships and idempotent application',async()=>{
  const db=new PGlite();
  const rpc=async(name,args)=>{ const values=Object.values(args); const names=Object.keys(args);
    return (await db.query(`select public.${name}(${names.map((k,i)=>`${k}=>$${i+1}`).join(',')}) as result`,values)).rows[0].result; };
  try {
    await db.exec(fs.readFileSync(path.join(__dirname,'postgres/ocr_batch_setup.sql'),'utf8'));
    for(const file of ['2026-08-01_lock_moderated_bubble_mutations.sql','2026-08-01_secure_bubble_reordering.sql',
      '2026-09-05_allow_textless_page_review.sql','2026-09-06_review_bubble_order.sql','2026-10-24_add_ocr_batches.sql','2026-10-25_admin_ocr_workflow.sql','2026-10-25_ocr_review_preferences.sql','2026-10-25_admin_annotation_permissions.sql'])
      await db.exec(fs.readFileSync(path.join(__dirname,'../sql',file),'utf8'));
    await db.query('insert into profiles values($1,\'Admin\')',[actor]);
    await db.exec("insert into chapitres values(1),(2); insert into pages values(1,1,1,'r2://private/page1','not_started',null),(2,1,2,'r2://private/page2','not_started',null),(3,2,1,'r2://private/page3','not_started',null)");
    const catalog=d.capabilities().filter(m=>m.supported&&['lighton3BubbleWebgpu','suryaWebgpu','falconWebgpu','ppocrv6Line','poneglyphLocal'].includes(m.executionKey));
    const detector=d.capabilities().find(m=>m.executionKey==='readernet-yolo');
    const config=d.freezeConfig({voterKeys:catalog.map(m=>m.executionKey),availability:Object.fromEntries([...catalog,detector].map(m=>[m.executionKey,{available:true,artifactRevision:m.artifactRevision,maxNewTokens:128,dtype:'float16',backend:'transformers'}]))});
    const job={id:crypto.randomUUID(),config,status:'running',auditSeed:'fixed',auditFrozen:false,expandedReview:false};
    const pages=[1,2].map(n=>({id:crypto.randomUUID(),sourcePageId:n,number:n,imageRef:`r2://private/page${n}`,imageFingerprint:'a'.repeat(64),
      width:100,height:100,baseline:[],baselineStatus:'not_started',revision:1,excluded:false,discovered:false,coverage:null,applied:false}));
    const initial={job,pages,tasks:[]}; planDiscovery(initial);
    const createArgs={p_actor:actor,p_chapter:1,p_operation:crypto.randomUUID(),p_hash:'create',p_job:job,p_pages:pages,p_tasks:initial.tasks};
    assert.equal(await rpc('begin_ocr_batch',createArgs),job.id);
    assert.equal(await rpc('begin_ocr_batch',createArgs),job.id);
    await assert.rejects(rpc('begin_ocr_batch',{...createArgs,p_operation:crypto.randomUUID(),p_chapter:2,p_job:{...job,id:crypto.randomUUID()},p_pages:[pages[0]]}),/étrangère/);
    const otherActor=crypto.randomUUID();await db.query("insert into profiles values($1,'Admin')",[otherActor]);
    await assert.rejects(rpc('read_ocr_batch',{p_actor:otherActor,p_job:job.id}),/introuvable/);
    let lease=await rpc('lease_ocr_batch',{p_actor:actor,p_job:job.id,p_owner:owner});
    await assert.rejects(rpc('lease_ocr_batch',{p_actor:actor,p_job:job.id,p_owner:crypto.randomUUID()}),/autre onglet/);
    await assert.rejects(rpc('read_ocr_batch',{p_actor:crypto.randomUUID(),p_job:job.id}),/administrateurs/);
    const read=()=>rpc('read_ocr_batch',{p_actor:actor,p_job:job.id});
    let state=await read();
    const command=async cmd=>{
      const after=transition(state,cmd,actor);
      await rpc('save_ocr_batch',{p_actor:actor,p_job:job.id,p_owner:owner,p_fence:lease.fence,p_revision:state.job.revision,
        p_payload:after.job,p_patch:changes(state,after),p_operation:crypto.randomUUID(),p_hash:JSON.stringify(cmd),p_type:cmd.type});
      state=await read();
    };
    const finish=async(task,text,findings)=>{
      const attemptId=crypto.randomUUID();await command({type:'task-batch',commands:[{type:'start-task',taskId:task.id,attemptId},
      {type:'result',taskId:task.id,attemptId,result:{outcome:text===null?'no_text':'text',text,
        artifactRevision:task.model.artifactRevision,imageFingerprint:'a'.repeat(64),regionRevision:task.regionRevision||undefined,
        runtime:task.model.runtime||'fake',executionSettings:{maxNewTokens:128,dtype:'float16',backend:'transformers'},findings:findings||[]}}]});
    };
    await finish(state.tasks.find(t=>t.pageId===pages[0].id),'',[{id:'a',geometry:{x:5,y:5,w:20,h:20},text:''}]);
    await finish(state.tasks.find(t=>t.pageId===pages[1].id),null,[]);
    for(const task of state.tasks.filter(t=>t.regionId)) await finish(task,'A');
    const region=state.regions[0];assert.equal(d.effectiveDecision(state,region).kind,'auto');
    await command({type:'freeze-audit'});
    assert.throws(()=>d.applyPreconditions(state,pages[0].id),/audit_pending/);
    await command({type:'review',regionId:region.id,revision:1,kind:'corrected',text:'B'});
    await command({type:'review',regionId:region.id,revision:1,kind:'confirmed',text:'A'});
    assert.equal(state.job.auditFailureDetected,true);assert.equal(state.job.expandedReview,false);
    const evidenceCount=state.predictions.length;
    await command({type:'review-options',ignoreCase:false,auditRate:0});
    assert.equal(state.predictions.length,evidenceCount);assert.equal(state.job.config.auditRate,0);
    assert.equal(state.regions[0].decision.text,'A');
    await assert.rejects(rpc('save_ocr_batch',{p_actor:actor,p_job:job.id,p_owner:owner,p_fence:lease.fence,p_revision:state.job.revision,
      p_payload:{...state.job,config:{...state.job.config,voters:[]}},p_patch:{},p_operation:crypto.randomUUID(),p_hash:'tamper',p_type:'review-options'}),/préférences/);
    for(const p of state.pages) await command({type:'coverage',pageId:p.id,revision:p.revision,order:p.id===region.pageId?[region.id]:[],textless:p.id!==region.pageId,acknowledgeFindings:false});
    const applyArgs=p=>({p_actor:actor,p_job:job.id,p_page:p.id,p_owner:owner,p_fence:lease.fence,p_revision:state.job.revision,
      p_operation:crypto.randomUUID(),p_regions:state.regions.filter(r=>r.pageId===p.id).map(r=>({...r,decision:d.effectiveDecision(state,r)}))});
    const args=applyArgs(pages[0]);
    await assert.rejects(rpc('apply_ocr_batch_page',{...args,p_page:crypto.randomUUID()}),/étrangère/);
    await assert.rejects(rpc('apply_ocr_batch_page',{...args,p_regions:[{...args.p_regions[0],revision:999}]}),/périmée/);
    await db.exec("update pages set statut='in_progress' where id=1");
    await assert.rejects(rpc('apply_ocr_batch_page',args),/modifiés depuis/);
    await db.exec("update pages set statut='not_started' where id=1; insert into pages values(4,1,3,'r2://private/new','not_started',null)");
    await assert.rejects(rpc('apply_ocr_batch_page',args),/liste des pages/);
    await db.exec('delete from pages where id=4');
    await db.query("insert into bulles(id_page,id_user_createur,x,y,w,h,texte_propose,\"order\") values(1,$1,50,50,10,10,'concurrent',1)",[actor]);
    await assert.rejects(rpc('apply_ocr_batch_page',args),/modifiés depuis/);
    await db.exec('delete from bulles where id_page=1');
    await db.exec("create function fail_batch_history() returns trigger language plpgsql as $$ begin raise exception 'forced rollback'; end $$; create trigger fail_history before insert on bubble_history for each row execute function fail_batch_history()");
    await assert.rejects(rpc('apply_ocr_batch_page',args),/forced rollback/);
    assert.equal((await db.query('select count(*)::int n from bulles')).rows[0].n,0);
    assert.equal((await db.query('select statut from pages where id=1')).rows[0].statut,'not_started');
    await db.exec('drop trigger fail_history on bubble_history');
    await rpc('apply_ocr_batch_page',args); // pretend the HTTP reply was lost
    await rpc('apply_ocr_batch_page',args);
    state=await read();
    assert.equal((await db.query('select count(*)::int n from bulles')).rows[0].n,1);
    const b=(await db.query('select * from bulles')).rows[0];
    assert.equal(b.texte_propose,'A');assert.equal(b.statut,'Validé');assert.equal(b.transcription_provenance,'human_confirmed');
    assert.equal((await db.query('select count(*)::int n from ocr_human_ground_truth')).rows[0].n,1);
    assert.equal((await db.query('select statut from pages where id=1')).rows[0].statut,'pending_review');
    await assert.rejects(db.query("update bulles set texte_propose='changed' where id=$1",[b.id]),/immuable/);
    const approveArgs=()=>({p_actor:actor,p_job:job.id,p_owner:owner,p_fence:lease.fence,p_revision:state.job.revision,p_operation:crypto.randomUUID()});
    await assert.rejects(rpc('approve_ocr_batch',approveArgs()),/Envoyez toutes/);
    await rpc('apply_ocr_batch_page',applyArgs(pages[1]));
    assert.equal((await db.query('select statut from pages where id=2')).rows[0].statut,'pending_review');
    state=await read(); assert.equal(d.summarize(state).appliedPages,2);
    await db.exec("update pages set statut='in_progress' where id=2");
    await assert.rejects(rpc('approve_ocr_batch',approveArgs()),/rouverte/);
    assert.equal((await db.query('select statut from pages where id=1')).rows[0].statut,'pending_review'); // Whole chapter rollback.
    await db.exec("update pages set statut='pending_review' where id=2");
    await db.exec("update bulles set transcription_provenance='consensus_only' where id_page=1");
    await assert.rejects(rpc('approve_ocr_batch',approveArgs()),/annotation a changé/);
    await db.exec("update bulles set transcription_provenance='human_confirmed' where id_page=1");
    const finalApproval=approveArgs();await rpc('approve_ocr_batch',finalApproval);await rpc('approve_ocr_batch',finalApproval);
    assert.deepEqual((await db.query('select id,statut from pages order by id')).rows,[{id:1,statut:'completed'},{id:2,statut:'completed'},{id:3,statut:'not_started'}]);
    assert.equal((await db.query('select transcription_provenance from bulles where id_page=1')).rows[0].transcription_provenance,'human_confirmed');
    assert.equal((await db.query("select has_function_privilege('authenticated','public.approve_ocr_batch(uuid,uuid,uuid,bigint,integer,uuid)','execute') allowed")).rows[0].allowed,false);
    await db.exec("update ocr_batch_jobs set lease_until=clock_timestamp()-interval '1 second'");
    await assert.rejects(rpc('lease_ocr_batch',{p_actor:actor,p_job:job.id,p_owner:owner,p_fence:lease.fence}),/expiré/);
    const replacement=await rpc('lease_ocr_batch',{p_actor:actor,p_job:job.id,p_owner:crypto.randomUUID()});
    assert.ok(replacement.fence>lease.fence);
    const grants=await db.query("select has_function_privilege('authenticated','public.apply_ocr_batch_page(uuid,uuid,uuid,uuid,bigint,integer,uuid,jsonb)','execute') allowed");
    assert.equal(grants.rows[0].allowed,false);
    await db.query("insert into bulles(id_page,id_user_createur,x,y,w,h,texte_propose,\"order\",transcription_provenance) values(3,$1,0,0,10,10,'pseudo',1,'consensus_only'),(3,$1,20,0,10,10,'legacy',2,'legacy_unknown')",[actor]);
    assert.equal((await db.query('select count(*)::int n from ocr_training_bubbles where id_page=3')).rows[0].n,0);
    assert.equal((await db.query('select count(*)::int n from ocr_human_ground_truth where id_page=3')).rows[0].n,0);
    await db.exec("select set_config('request.jwt.claim.role','authenticated',false)");
    await assert.rejects(db.query("update bulles set transcription_provenance='human_confirmed' where id_page=3"),/provenance/);
  } finally {await db.close();}
});
