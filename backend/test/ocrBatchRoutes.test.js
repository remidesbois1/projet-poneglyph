const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
// No real credentials or Supabase calls: every repository operation is injected.
process.env.SUPABASE_URL='http://127.0.0.1:1';
process.env.SUPABASE_ANON_KEY='offline-test';
process.env.SUPABASE_SERVICE_ROLE_KEY='offline-test';
const express=require('express');
const {createOcrBatchRouter}=require('../src/routes/ocrBatchRoutes');
const actor=crypto.randomUUID(),jobId=crypto.randomUUID(),pageId=crypto.randomUUID();
async function serve(t,{repository={},enabled=()=>true,authenticate}={}) {
  const app=express();app.use(express.json({limit:'1mb'}));
  app.use('/batches',createOcrBatchRouter({repository,enabled,authenticate:authenticate||((req,res,next)=>{
    if(!req.headers['x-test-role'])return res.sendStatus(401);
    req.user={id:actor,role:req.headers['x-test-role']};next();
  })}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  return (path,body,role='Admin')=>fetch(`http://127.0.0.1:${server.address().port}/batches${path}`,{
    headers:{...(role?{'x-test-role':role}:{}),'Content-Type':'application/json'},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
}
test('all batch and image routes require authentication and Admin',async t=>{
  let reads=0;const call=await serve(t,{repository:{list:async()=>{reads++;return [];}}});
  for(const path of ['', '/capabilities',`/${jobId}/pages/${pageId}/image`]) {
    assert.equal((await call(path,null,null)).status,401);
    assert.equal((await call(path,null,'Modo')).status,403);
  }
  assert.equal((await call('')).status,200);assert.equal(reads,1);
});
test('feature flag and missing migration fail with actionable errors',async t=>{
  const disabled=await serve(t,{enabled:()=>false});
  assert.equal((await (await disabled('/capabilities')).json()).code,'batch_disabled');
  const missing=await serve(t,{repository:{list:async()=>{throw {code:'42P01'};}}});
  const response=await missing('');assert.equal(response.status,503);
  assert.equal((await response.json()).code,'migration_required');
});
test('final approval is Admin-only and binds the authenticated actor to a single job',async t=>{
  const calls=[],state={job:{id:jobId},pages:[],tasks:[],regions:[],predictions:[]};
  const call=await serve(t,{repository:{approve:async(...args)=>{calls.push(args);return state;}}});
  const body={lease:{owner:crypto.randomUUID(),fence:3},operationKey:crypto.randomUUID()};
  assert.equal((await call(`/${jobId}/approve`,body,'Modo')).status,403);
  assert.equal(calls.length,0);
  assert.equal((await call(`/${jobId}/approve`,{...body,pageIds:[123]})).status,422);
  assert.equal((await call(`/${jobId}/approve`,body)).status,200);
  assert.deepEqual(calls,[[actor,jobId,body.lease,body.operationKey]]);
});
test('bounded strict schemas reject forged winners, URLs and unknown commands before a write',async t=>{
  let touched=false;const call=await serve(t,{repository:{get:async()=>{touched=true;}}});
  const lease={owner:crypto.randomUUID(),fence:1},operationKey=crypto.randomUUID();
  for(const command of [{type:'result',taskId:crypto.randomUUID(),attemptId:crypto.randomUUID(),result:{winner:'injected'}},
    {type:'approve-page'}, {type:'pause',providerUrl:'http://private-host'},
    {type:'task-batch',commands:[{type:'cancel'}]}, {type:'task-batch',commands:[]},
    {type:'task-batch',commands:Array.from({length:7},()=>({type:'start-task',taskId:crypto.randomUUID(),attemptId:crypto.randomUUID()}))},
    {type:'review-options',ignoreCase:true,auditRate:-.01}]) {
    assert.equal((await call(`/${jobId}/commands`,{lease,operationKey,command})).status,422);
  }
  assert.equal((await call('/not-a-uuid')).status,422);assert.equal(touched,false);
});
test('private media passes verified actor and job/page scope; foreign membership is rejected',async t=>{
  const calls=[];const call=await serve(t,{repository:{image:async(job,page,user,thumb)=>{
    calls.push({job,page,user,thumb});if(page!==pageId)throw Object.assign(new Error('Page étrangère'),{code:'invalid_membership'});
    return {buffer:Buffer.from('private-image'),contentType:'image/png'};
  }}});
  const response=await call(`/${jobId}/pages/${pageId}/image?thumbnail=1`);
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(calls[0],{job:jobId,page:pageId,user:actor,thumb:true});
  assert.equal((await call(`/${jobId}/pages/${crypto.randomUUID()}/image`)).status,409);
});
