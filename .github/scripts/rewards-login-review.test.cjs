'use strict';
const {test} = require('node:test'), assert = require('node:assert/strict');
const {confirmedFormTimeout,confirmedDashboard503,selectionView} = require('./rewards-login-review.cjs');
const {eligible} = require('./rewards-state.cjs');
const entry = {status:'failed',errorCode:'AUTH_REQUIRED',runId:'42',runAttempt:'1',diagnostic:{errors:['TIMEOUT','UNCLASSIFIED_ERROR']}};
const ctx = {date:'2026-11-02',slot:3,mode:'retry'};
const event = data => '[stdout] __REWARDS_EVENT__ ' + JSON.stringify({version:2,runId:'2026-11-02:3:42',ts:'2026-11-02T01:00:00Z',...data});
const log = [event({level:'error',title:'LOGIN-ENTER-EMAIL',message:'locator.fill: Timeout 30000ms exceeded; element was detached from the DOM'}),
  event({data:{kind:'account',status:'failed',reason:'Login failed or aborted at state: EMAIL_INPUT'}})].join('\n');
test('legacy v5 form timeout gets one guarded selection correction without editing the original claim',async()=>{
 const state={schema:1,date:ctx.date,accountId:3,morning:entry},before=JSON.stringify(state);
 const view=await selectionView(state,ctx,async()=>log);
 assert.equal(view.morning.errorCode,'LOGIN_TRANSIENT_ERROR');assert.equal(eligible(view,ctx.date,3),true);
 assert.equal(JSON.stringify(state),before);assert.equal(eligible({...view,retry:{status:'running'}},ctx.date,3),false);
 assert.equal(eligible({...view,retry:{status:'failed'}},ctx.date,3),false);
});
test('missing, mismatched, real authentication and conflicting evidence never relax the guard',()=>{
 assert.equal(confirmedFormTimeout(entry,'',ctx.date,3),false);
 assert.equal(confirmedFormTimeout(entry,log,ctx.date,2),false);
 assert.equal(confirmedFormTimeout(entry,log.replaceAll(':42',':43'),ctx.date,3),false);
 assert.equal(confirmedFormTimeout({...entry,diagnostic:{errors:['TIMEOUT','MICROSOFT_LOGIN_ERROR']}},log,ctx.date,3),false);
 assert.equal(confirmedFormTimeout(entry,log+'\n'+event({level:'error',title:'LOGIN',message:'TOTP rejected'}),ctx.date,3),false);
 assert.equal(confirmedFormTimeout({...entry,status:'running'},log,ctx.date,3),false);
});

test('confirmed post-login dashboard 503 permits retry without changing claims', async()=>{
 const e={...entry,diagnostic:{loginState:'LOGGED_IN',errors:['UNCLASSIFIED_ERROR']}};
 const state={schema:1,date:ctx.date,accountId:3,morning:e}, before=JSON.stringify(state);
 const row=(title,message,level='warn',platform='MOBILE')=>event({title,message,level,platform});
 const lines=[row('LOGIN','Successfully logged in','info'),
  row('BOOTSTRAP','Failed to fetch /earn HTML | status=503 - snapshot incomplete'),
  row('BOOTSTRAP','Failed to fetch /dashboard HTML | status=503 - snapshot incomplete'),
  row('BOOTSTRAP','Failed acquiring context | error=Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting','error'),
  event({data:{kind:'account',status:'failed',reason:'Failed to acquire rewards context: Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting'}})];
 const review=async log=>selectionView(state,ctx,async()=>log.join('\n'));
 const view=await review(lines);
 assert.equal(view.morning.errorCode,'HTTP_503');assert.equal(eligible(view,ctx.date,3),true);
 assert.equal(JSON.stringify(state),before);assert.equal(eligible({...view,retry:{status:'completed'}},ctx.date,3),false);
 for (const bad of [lines.slice(1), [lines[0],lines[1],lines[4]],
  [lines[0],lines[1],row('BOOTSTRAP','Failed to fetch /dashboard HTML | status=403'),lines[3],lines[4]],
  [lines[0],row('BOOTSTRAP','Failed to fetch /dashboard HTML | status=503','warn','DESKTOP'),lines[3],lines[4]],
  [...lines.slice(0,-1),row('LOGIN','TOTP rejected','error'),lines[4]]])
  assert.equal((await review(bad)).morning.errorCode,'AUTH_REQUIRED');
});
test('v5 result adapter recognizes only the explicit dashboard bootstrap marker',()=>{
 const {failure}=require('./rewards-v5-events.cjs');
 assert.equal(failure('Failed to acquire rewards context: REWARDS_BOOTSTRAP_HTTP_503: /earn and /dashboard unavailable'),'HTTP_503');
 assert.equal(failure('Microsoft login error 503'), 'AUTH_REQUIRED');
 assert.equal(failure('Failed to acquire rewards context: Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting'),'DASHBOARD_UNAVAILABLE');
});

const dashboardEntry={...entry,retryable:false,diagnostic:{loginState:'LOGGED_IN',errors:['UNCLASSIFIED_ERROR']}};
const dashboardRow=(title,message,level='warn',platform='MOBILE',extra={})=>event({title,message,level,platform,...extra});
const dashboardTerminal=dashboardRow('BOOTSTRAP','Failed acquiring context | error=Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting','error');
const dashboardEnd=event({platform:'MAIN',title:'ACCOUNT-END',level:'error',data:{kind:'account',status:'failed',reason:'Failed to acquire rewards context: Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting'}});
const dashboardRows=[dashboardRow('LOGIN','Successfully logged in','info'),
 dashboardRow('BOOTSTRAP','Failed to fetch /dashboard HTML | status=503 - snapshot incomplete'),dashboardTerminal,dashboardEnd];
test('partial 503 proof is scoped to the failing platform/run/day and never clears real auth or ambiguous DOM failures',()=>{
 const check=(rows,e=dashboardEntry)=>confirmedDashboard503(e,rows.join('\n'),ctx.date,3);
 assert.equal(check(dashboardRows),true);
 assert.equal(check(dashboardRows,{...dashboardEntry,errorCode:'DASHBOARD_UNAVAILABLE'}),true);
 for(const rows of [[],dashboardRows.slice(1),dashboardRows.filter((_,i)=>i!==1),
  dashboardRows.filter((_,i)=>i!==2),
  [dashboardRows[0],dashboardRows[1].replace('MOBILE','DESKTOP'),dashboardTerminal,dashboardEnd],
  [dashboardRows[0],dashboardRows[1].replaceAll(':42',':43'),dashboardTerminal,dashboardEnd],
  [dashboardRows[0],dashboardRows[1].replace('2026-11-02T01:00:00Z','2026-11-03T01:00:00Z'),dashboardTerminal,dashboardEnd],
  [dashboardRows[0],dashboardRows[1].replace('2026-11-02T01:00:00Z','2026-11-02T00:00:00Z'),dashboardTerminal,dashboardEnd],
  [dashboardRows[0],dashboardRows[1].replace('status=503','error=unknown'),dashboardTerminal,dashboardEnd],
  [dashboardRows[0],dashboardRows[1],dashboardRow('BOOTSTRAP','Failed to fetch /dashboard HTML | error=unknown'),dashboardTerminal,dashboardEnd]])
   assert.equal(check(rows),false);
 for(const message of ['Microsoft login error: invalid password','TOTP rejected','AUTH_REQUIRED: code needed',
  'Failed to fetch /earn HTML | status=401','Failed to fetch /earn HTML | status=403',
  'Unknown state at login.microsoft.com/bridge/fido, waiting','Could not verify Bing session',
  'Request page navigated away from the target origin','serviceAbuse','Fraud_UserWarning'])
   assert.equal(check([...dashboardRows.slice(0,-1),dashboardRow('LOGIN',message),dashboardEnd]),false,message);
 for(const e of [{...dashboardEntry,status:'running'},{...dashboardEntry,errorCode:'TOTP_REJECTED'},
  {...dashboardEntry,runAttempt:'invalid'},{...dashboardEntry,diagnostic:{loginState:'LOGGED_IN',errors:['CHROMEWEBDATA_ERROR']}},
  {...dashboardEntry,diagnostic:{loginState:'ERROR_ALERT',errors:[]}}]) assert.equal(check(dashboardRows,e),false);
});
test('partial dashboard correction preserves claims and existing retry/blocked-attempt limits',async()=>{
 const state={schema:1,date:ctx.date,accountId:3,morning:structuredClone(dashboardEntry)},before=structuredClone(state);
 const view=await selectionView(state,ctx,async()=>dashboardRows.join('\n'));
 assert.equal(view.morning.errorCode,'HTTP_503');assert.equal(eligible(view,ctx.date,3),true);
 assert.deepEqual(state,before);
 for(const status of ['running','failed','completed','cancelled']) assert.equal(eligible({...view,retry:{status}},ctx.date,3),false);
 assert.equal(eligible({...view,test:{status:'failed',errorCode:'TOTP_REJECTED'}},ctx.date,3),false);
 assert.equal(await selectionView(state,{...ctx,mode:'morning'},()=>{throw Error('no read')}),state);
 assert.equal((await selectionView(state,ctx,async()=>'')).morning.errorCode,'AUTH_REQUIRED');
});

{
const date='2026-12-13', ctx={date,slot:1,mode:'retry'};
const entry={runId:'10',runAttempt:'1',status:'failed',errorCode:'AUTH_REQUIRED',retryable:false,
  diagnostic:{stage:'LOGIN',loginState:'2FA_TOTP',errors:['TOTP_NOT_ADVANCED']},finishedAt:date+'T01:00:00Z'};
const state={schema:1,date,accountId:1,morning:entry};
const event=(id,x)=>'__REWARDS_EVENT__ '+JSON.stringify({version:2,ts:date+'T00:59:00Z',runId:date+':1:'+id,...x});
function failed(label,id='10'){
 const message=label+': TOTP challenge did not advance after submitting the code';
 return [event(id,{title:'LOGIN-TOTP',level:'error',message}),event(id,{message,data:{kind:'account',status:'failed',reason:message}})].join('\n');
}
test('verified waiting and browser errors only release the next daily slot, never an existing claim',async()=>{
 for(const label of ['TOTP_WAIT_TIMEOUT','TOTP_BROWSER_ERROR']){
   const before=JSON.stringify(state);
   const read=async()=>failed(label);
   const view=await selectionView(state,ctx,read);
   assert.equal(eligible(view,date,1),true);
   assert.equal(JSON.stringify(state),before);
   const used={...state,retry:{...entry,runId:'11'}};
   assert.equal(eligible(await selectionView(used,ctx,read),date,1),false);
   const evening=await selectionView(used,{...ctx,mode:'reconcile'},async e=>failed(label,e.runId));
   assert.equal(evening.retry.errorCode,'LOGIN_TRANSIENT_ERROR');
   assert.equal(evening.morning.errorCode,'LOGIN_TRANSIENT_ERROR');
   assert.equal(eligible({...view,test:{status:'running'}},date,1),false);
 }
});
test('missing, ambiguous, mismatched and security evidence remains blocked',async()=>{
 for(const log of ['',failed(''),failed('TOTP_WAIT_TIMEOUT','12'),failed('TOTP_WAIT_TIMEOUT').replaceAll(':1:',':2:'),
   ...['TOTP_PROVIDER_REJECTED','TOTP_UNCONFIRMED_ALERT','BOT_WARNING','ACCOUNT_LOCKED','TOTP_UNKNOWN_ERROR'].map(x=>failed('TOTP_WAIT_TIMEOUT')+'\n'+x)]){
   assert.equal(await selectionView(state,ctx,async()=>log),state);
 }
});
test('legacy ambiguity requires later successful login for this same account',async()=>{
 const proof={status:'completed',runId:'20',runAttempt:'1',startedAt:date+'T02:00:00Z',diagnostic:{loginState:'LOGGED_IN',errors:[]}};
 const read=async e=>e.runId==='10'?failed(''):[event('20',{title:'LOGIN',message:'Successfully logged in'}),event('20',{data:{kind:'account',status:'completed'}})].join('\n').replaceAll('00:59:00','02:01:00');
 const s={...state,test:proof};
 assert.equal(eligible(await selectionView(s,ctx,read),date,1),true);
 for(const test of [{...proof,runId:'30'},{...proof,status:'failed'},{...proof,startedAt:date+'T00:00:00Z'}])
   assert.equal(eligible(await selectionView({...state,test},ctx,read),date,1),false);
});
}
