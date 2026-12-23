const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const crypto=require('node:crypto');
const d=require('@poneglyph/shared/ocr-batch');
const {planDiscovery,transition,changes}=require('../src/services/ocrBatchService');
const admin='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',modo='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
test('Admin edits/deletes validated publications; moderators and direct writes remain blocked; audit survives deletion',async()=>{
  const db=new PGlite();
  try {
    await db.exec(fs.readFileSync(path.join(__dirname,'postgres/ocr_batch_setup.sql'),'utf8'));
    for(const file of ['2026-08-01_lock_moderated_bubble_mutations.sql','2026-08-01_secure_bubble_reordering.sql',
      '2026-09-05_allow_textless_page_review.sql','2026-09-06_review_bubble_order.sql','2026-10-24_add_ocr_batches.sql','2026-10-25_admin_ocr_workflow.sql','2026-10-25_ocr_review_preferences.sql','2026-10-25_admin_annotation_permissions.sql'])
      await db.exec(fs.readFileSync(path.join(__dirname,'../sql',file),'utf8'));
    await db.query("insert into profiles values($1,'Admin'),($2,'Modo')",[admin,modo]);
    await db.exec("insert into chapitres values(1); insert into pages values(1,1,1,'private','in_progress',null)");
    await db.query("insert into bulles(id_page,id_user_createur,x,y,w,h,texte_propose,\"order\") values(1,$1,0,0,10,10,'A',1)",[modo]);
    await db.exec("update bulles set statut='Validé'; update pages set statut='completed'");
    const edit=actor=>db.query('select public.update_editable_bubble($1,1,$2)',[actor,JSON.stringify({texte_propose:'Corrigé !!',x:2})]);
    await assert.rejects(edit(modo),/immuable/);
    await assert.rejects(db.query('select public.delete_editable_bubble($1,1)',[modo]),/supprimée/);
    await edit(admin);
    const b=(await db.query('select * from bulles')).rows[0];
    assert.equal(b.texte_propose,'Corrigé !!');assert.equal(b.x,2);assert.equal(b.statut,'Validé');assert.equal(b.transcription_provenance,'human_corrected');
    assert.equal((await db.query('select statut from pages')).rows[0].statut,'completed');
    await assert.rejects(db.exec("update bulles set texte_propose='bypass'"),/immuable/);
    await assert.rejects(db.query('select public.update_editable_bubble($1,1,$2)',[admin,JSON.stringify({statut:'Proposé'})]),/invalide/);
    await db.query('select public.update_editable_bubble($1,1,$2)',[admin,JSON.stringify({w:12})]);
    assert.equal((await db.query('select transcription_provenance from bulles')).rows[0].transcription_provenance,'legacy_unknown');
    const job='11111111-1111-4111-8111-111111111111',page='22222222-2222-4222-8222-222222222222',region='33333333-3333-4333-8333-333333333333';
    await db.query("insert into ocr_batch_jobs(id,chapter_id,created_by,operation_key,request_hash,status,payload) values($1,1,$2,$1,'test','running','{}')",[job,admin]);
    await db.query("insert into ocr_batch_pages values($1,$2,1,'private','[]','in_progress','{}')",[page,job]);
    await db.query("insert into ocr_batch_regions values($1,$2,$3,'{}')",[region,job,page]);
    await db.query("insert into ocr_batch_publications(job_id,page_id,region_id,bubble_id,provenance) values($1,$2,$3,1,'auto')",[job,page,region]);
    await db.query('select public.delete_editable_bubble($1,1)',[admin]);
    assert.equal((await db.query('select count(*)::int n from bulles')).rows[0].n,0);
    assert.deepEqual((await db.query('select bubble_id,published_bubble_id from ocr_batch_publications')).rows,[{bubble_id:null,published_bubble_id:1}]);
    const audit=(await db.query('select operation,before_data,after_data from admin_bubble_audit order by created_at')).rows;
    assert.equal(audit.length,3);assert.equal(audit[0].before_data.texte_propose,'A');assert.equal(audit[0].after_data.texte_propose,'Corrigé !!');assert.equal(audit[2].operation,'delete');
    assert.equal((await db.query("select has_function_privilege('authenticated','public.update_editable_bubble(uuid,bigint,jsonb)','execute') allowed")).rows[0].allowed,false);
  } finally {await db.close();}
});

test('an explicitly rejected existing false positive is deleted during batch application, including a textless page',async()=>{
  const db=new PGlite(),owner=crypto.randomUUID();
  const rpc=async(name,args)=>(await db.query(`select public.${name}(${Object.keys(args).map((key,i)=>`${key}=>$${i+1}`).join(',')}) result`,Object.values(args))).rows[0].result;
  try {
    await db.exec(fs.readFileSync(path.join(__dirname,'postgres/ocr_batch_setup.sql'),'utf8'));
    for(const file of ['2026-08-01_lock_moderated_bubble_mutations.sql','2026-08-01_secure_bubble_reordering.sql',
      '2026-09-05_allow_textless_page_review.sql','2026-09-06_review_bubble_order.sql','2026-10-24_add_ocr_batches.sql','2026-10-25_admin_ocr_workflow.sql','2026-10-25_ocr_review_preferences.sql','2026-10-25_admin_annotation_permissions.sql'])
      await db.exec(fs.readFileSync(path.join(__dirname,'../sql',file),'utf8'));
    await db.query("insert into profiles values($1,'Admin')",[admin]);
    await db.exec("insert into chapitres values(1); insert into pages values(1,1,1,'private','in_progress',null)");
    await db.query("insert into bulles(id_page,id_user_createur,x,y,w,h,texte_propose,\"order\") values(1,$1,0,0,10,10,'A',1)",[admin]);
    await db.exec("update bulles set statut='Validé'");
    const selected=d.capabilities().filter(m=>m.supported&&['lighton3BubbleWebgpu','suryaWebgpu','falconWebgpu','ppocrv6Line','poneglyphLocal','readernet-yolo'].includes(m.executionKey));
    const config=d.freezeConfig({voterKeys:selected.filter(m=>m.task==='region-transcription').map(m=>m.executionKey),discoveryKeys:[],
      availability:Object.fromEntries(selected.map(m=>[m.executionKey,{available:true,artifactRevision:m.artifactRevision,maxNewTokens:128,dtype:'float16',backend:'transformers'}]))});
    let state={job:{id:crypto.randomUUID(),config,status:'running',auditSeed:'fixed',auditFrozen:false,expandedReview:false},
      pages:[{id:crypto.randomUUID(),sourcePageId:1,number:1,imageRef:'private',imageFingerprint:'a'.repeat(64),width:100,height:100,
        baseline:await rpc('ocr_batch_baseline',{p_page:1}),baselineStatus:'in_progress',revision:1,excluded:false,discovered:false,coverage:null,applied:false}],tasks:[]};
    planDiscovery(state);await rpc('begin_ocr_batch',{p_actor:admin,p_chapter:1,p_operation:crypto.randomUUID(),p_hash:'test',p_job:state.job,p_pages:state.pages,p_tasks:state.tasks});
    const lease=await rpc('lease_ocr_batch',{p_actor:admin,p_job:state.job.id,p_owner:owner});
    const read=()=>rpc('read_ocr_batch',{p_actor:admin,p_job:state.job.id});state=await read();
    const command=async cmd=>{const after=transition(state,cmd,admin);await rpc('save_ocr_batch',{p_actor:admin,p_job:state.job.id,p_owner:owner,p_fence:lease.fence,p_revision:state.job.revision,
      p_payload:after.job,p_patch:changes(state,after),p_operation:crypto.randomUUID(),p_hash:JSON.stringify(cmd),p_type:cmd.type});state=await read();};
    const finish=async task=>{const attemptId=crypto.randomUUID();await command({type:'start-task',taskId:task.id,attemptId});await command({type:'result',taskId:task.id,attemptId,
      result:{outcome:'text',text:'A',runtime:'test',artifactRevision:task.model.artifactRevision,imageFingerprint:'a'.repeat(64),regionRevision:task.regionRevision||undefined,
        executionSettings:{maxNewTokens:128,dtype:'float16',backend:'transformers'},findings:task.regionId?[]:[{id:'one',geometry:{x:0,y:0,w:10,h:10},text:''}]}});};
    await finish(state.tasks[0]);for(const task of state.tasks.filter(t=>t.regionId))await finish(task);
    await command({type:'freeze-audit'});await command({type:'review',regionId:state.regions[0].id,revision:1,kind:'rejected',reason:'Décor sans texte'});
    await command({type:'expand-review'});await command({type:'coverage',pageId:state.pages[0].id,revision:1,order:[],textless:true,acknowledgeFindings:true});
    assert.deepEqual(d.applyPreconditions(state,state.pages[0].id),[]);
    await rpc('apply_ocr_batch_page',{p_actor:admin,p_job:state.job.id,p_page:state.pages[0].id,p_owner:owner,p_fence:lease.fence,p_revision:state.job.revision,
      p_operation:crypto.randomUUID(),p_regions:state.regions.map(r=>({...r,decision:d.effectiveDecision(state,r)}))});
    assert.equal((await db.query('select count(*)::int n from bulles')).rows[0].n,0);
    assert.equal((await db.query('select statut from pages')).rows[0].statut,'pending_review');
    assert.equal((await db.query("select count(*)::int n from admin_bubble_audit where operation='delete'")).rows[0].n,1);
  } finally {await db.close();}
});
