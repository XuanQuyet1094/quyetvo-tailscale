'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {claim}=require('./rewards-state.cjs');
const date='2026-11-02',slot=3;
const original={status:'failed',errorCode:'AUTH_REQUIRED',retryable:false,runId:'42',runAttempt:'1',
 diagnostic:{loginState:'LOGGED_IN',errors:['UNCLASSIFIED_ERROR']}};
const row=(title,message,level='warn')=>'[stdout] __REWARDS_EVENT__ '+JSON.stringify({version:2,
 runId:date+':3:42',ts:'2026-11-02T01:00:00Z',platform:'MOBILE',title,message,level});
const log=[row('LOGIN','Successfully logged in','info'),
 row('BOOTSTRAP','Failed to fetch /dashboard HTML | status=503 - snapshot incomplete'),
 row('BOOTSTRAP','Failed acquiring context | error=Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting','error'),
 '[stdout] __REWARDS_EVENT__ '+JSON.stringify({version:2,runId:date+':3:42',ts:'2026-11-02T01:00:00Z',platform:'MAIN',
 title:'ACCOUNT-END',level:'error',data:{kind:'account',status:'failed',reason:'Failed to acquire rewards context: Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting'}})].join('\n');
test('proven partial 503 authorizes one SHA-leased retry without altering the morning claim; conflicts fail closed',async t=>{
 t.mock.method(Date,'now',()=>Date.parse('2026-11-02T05:40:00Z'));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dashboard-claim-')),previous={...process.env},oldFetch=global.fetch;
 let saved={schema:1,date,accountId:slot,morning:structuredClone(original)},puts=0,conflict=false;
 try {
  Object.assign(process.env,{RUN_DATE:date,ACCOUNT_SLOT:String(slot),RUN_MODE:'retry',RUNNER_TEMP:dir,
   REWARDS_PRIVATE_REPO:'fixture/private-state',REWARDS_STATE_TOKEN:'fixture',GITHUB_RUN_ID:'100',
   GITHUB_RUN_ATTEMPT:'1',GITHUB_OUTPUT:path.join(dir,'output')});
  global.fetch=async(url,options={})=>{
   let body;
   if(options.method==='PUT'){
    assert.equal(JSON.parse(options.body).sha,'fixture-sha');
    if(conflict)return {ok:false,status:409,json:async()=>({})};
    saved=JSON.parse(Buffer.from(JSON.parse(options.body).content,'base64'));puts++;body={};
   }else if(url.endsWith('/fixture/private-state'))body={private:true};
   else if(url.includes('/branches/'))body={name:'rewards-state'};
   else if(url.includes('/state/'))body={sha:'fixture-sha',content:Buffer.from(JSON.stringify(saved)).toString('base64')};
   else if(url.includes('/logs/'))body={content:Buffer.from(log).toString('base64')};
   else return {ok:false,status:404};
   return {ok:true,status:200,json:async()=>body};
  };
  await claim();assert.equal(puts,1);assert.deepEqual(saved.morning,original);
  assert.equal(saved.retry.status,'running');assert.equal(saved.retry.runId,'100');
  for(const status of ['running','failed','completed','cancelled']){
   saved.retry.status=status;await claim();assert.equal(puts,1);assert.deepEqual(saved.morning,original);
  }
  saved={schema:1,date,accountId:slot,morning:structuredClone(original)};conflict=true;
  fs.writeFileSync(process.env.GITHUB_OUTPUT,'');
  await assert.rejects(claim());assert.equal(puts,1);assert.deepEqual(saved.morning,original);
  assert.ok(!fs.readFileSync(process.env.GITHUB_OUTPUT,'utf8').includes('run=true'));
 } finally {
  global.fetch=oldFetch;for(const k of Object.keys(process.env))if(!(k in previous))delete process.env[k];
  Object.assign(process.env,previous);fs.rmSync(dir,{recursive:true,force:true});
 }
});
