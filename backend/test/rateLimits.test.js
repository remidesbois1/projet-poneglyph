const test=require('node:test');
const assert=require('node:assert/strict');
process.env.SUPABASE_URL='http://127.0.0.1:1';
process.env.SUPABASE_ANON_KEY='offline-test';
process.env.SUPABASE_SERVICE_ROLE_KEY='offline-test';
const express=require('express');
const {createAuthMiddleware,createAdminRateLimitSkip}=require('../src/middleware/auth');
const {createRateLimiters}=require('../src/middleware/rateLimits');

async function fixture(t,{limits={global:2,stats:1,public:1,login:1},profileFailure=false}={}) {
  const roles={admin:'Admin',modo:'Modo',user:'User'},calls={auth:0,profile:0};
  const authClient={auth:{async getUser(token){calls.auth++;
    if(!roles[token])return {data:{user:null},error:{status:401}};
    // A claimed Admin role in the auth payload is not a database role.
    return {data:{user:{id:token,role:'Admin',user_metadata:{role:'Admin'}}},error:null};
  }}};
  const profileClient={from(){let id;const q={select:()=>q,eq:(_key,value)=>{id=value;return q;},maybeSingle:async()=>{
    calls.profile++;return {data:profileFailure?null:{role:roles[id]},error:profileFailure?{code:'unavailable'}:null};
  }};return q;}};
  const options={authClient,profileClient},skipAdmin=createAdminRateLimitSkip(options);
  const {globalLimiter,statsLimiter,publicLimiter,loginLimiter}=createRateLimiters({skipAdmin,limits});
  const app=express();
  app.use((req,_res,next)=>{if(req.headers['x-forge-user'])req.user={id:'forged',role:'Admin'};next();});
  app.use(globalLimiter);
  app.get('/protected',createAuthMiddleware(options),(req,res)=>res.json({role:req.user.role}));
  app.get('/stats',statsLimiter,(_req,res)=>res.sendStatus(200));
  app.get('/public',publicLimiter,(_req,res)=>res.sendStatus(200));
  app.get('/login',loginLimiter,(_req,res)=>res.sendStatus(200));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const call=(path,token,headers={})=>fetch(`http://127.0.0.1:${server.address().port}${path}`,{headers:{...headers,...(token?{authorization:`Bearer ${token}`}:{})}});
  return {call,calls,roles};
}

test('a verified Admin bypasses an exhausted IP bucket and reuses verification for route auth',async t=>{
  const f=await fixture(t);
  assert.equal((await f.call('/public')).status,200);
  assert.equal((await f.call('/protected','user')).status,200);
  assert.equal((await f.call('/protected','user')).status,429);
  for(let i=0;i<12;i++) {
    const before={...f.calls},response=await f.call('/protected','admin');
    assert.equal(response.status,200);assert.equal((await response.json()).role,'Admin');
    assert.equal(response.headers.has('ratelimit-limit'),false);
    assert.equal(f.calls.auth-before.auth,1);assert.equal(f.calls.profile-before.profile,1);
  }
  assert.equal((await f.call('/protected','modo')).status,429);
});

test('stats, public and login limits all exempt Admins while ordinary requests still hit their own limits',async t=>{
  const f=await fixture(t,{limits:{global:100,stats:1,public:1,login:1}});
  for(const path of ['/stats','/public','/login']) {
    assert.equal((await f.call(path)).status,200);
    assert.equal((await f.call(path)).status,429);
    for(let i=0;i<3;i++)assert.equal((await f.call(path,'admin')).status,200);
  }
});

test('forged client roles, invalid tokens, and profile outages do not confer immunity',async t=>{
  for(const options of [{token:'modo'},{token:'invalid'},{token:null},{token:'admin',profileFailure:true}]) {
    const f=await fixture(t,{profileFailure:options.profileFailure,limits:{global:1,public:100}});
    const headers={'x-forge-user':'yes','x-user-role':'Admin','x-role':'Admin'};
    assert.equal((await f.call('/public',options.token,headers)).status,200);
    assert.equal((await f.call('/public',options.token,headers)).status,429);
  }
});

test('Admin demotion is respected on the very next request, without a cross-request role cache',async t=>{
  const f=await fixture(t,{limits:{global:1,public:100}});
  assert.equal((await f.call('/protected','admin')).status,200);
  f.roles.admin='Modo';
  assert.equal((await f.call('/protected','admin')).status,200);
  assert.equal((await f.call('/protected','admin')).status,429);
});
