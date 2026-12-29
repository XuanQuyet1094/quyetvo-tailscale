'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const visual=require('./rewards-visual-search.cjs');
const {collector}=require('./rewards-v5-events.cjs');
const {safeReport,eligible}=require('./rewards-state.cjs');
const {runAccount,accountMessage,summaryMessage}=require('./rewards-runner.cjs');
const {combinedSummary}=require('./rewards-combined-summary.cjs');
const env={RUN_DATE:'2026-12-01',ACCOUNT_EMAIL:'fixture@example.invalid',REWARDS_RUN_ID:'fixture-run'};
const stamp='2026-12-01T02:00:00Z';
const streak={partner:'visualsearch',isEnabled:true,completedToday:false,resetAt:'2026-12-01T17:00:00Z'};
function event(data,platform='DESKTOP',extra={}) {
 return '__REWARDS_EVENT__ '+JSON.stringify({version:2,runId:env.REWARDS_RUN_ID,user:env.ACCOUNT_EMAIL,
  ts:stamp,platform,title:'ACTIVITY-RESULT',message:'synthetic',level:'info',data,...extra});
}
const activity=(extra={})=>({kind:'activity',activity:'visual-search',status:'confirmed',
 reason:'day-registration-verified',pointsKnown:true,pointsGained:5,...extra});

test('Visual Search needs same-account same-run same-day evidence',()=>{
 const c=collector(env,1);
 for(const extra of [{user:'other@example.invalid'},{runId:'other'},{ts:'2026-11-30T02:00:00Z'}])
  c.accept(event(activity(),'DESKTOP',extra));
 assert.equal(c.state.visualSearch.status,'not_run');
 c.accept(event(activity()));
 assert.deepEqual(c.state.visualSearch,{status:'complete',attempted:true,points:5,reason:'day-verified'});
});
test('mobile not-applicable cannot erase a desktop result or declare a failure',()=>{
 const c=collector(env,1);
 c.accept(event(activity({status:'skipped',reason:'mobile-not-applicable'}),'MOBILE'));
 assert.equal(c.state.visualSearch.status,'not_run');
 c.accept(event(activity()));
 c.accept(event(activity({status:'skipped',reason:'mobile-not-applicable'}),'MOBILE'));
 assert.equal(c.state.visualSearch.status,'complete');
});
test('acknowledgement and activation alone never prove a completed visual day',()=>{
 const c=collector(env,1);
 c.accept(event(activity({status:'unconfirmed',reason:'day-registration-unconfirmed',pointsKnown:false,
 activation:{status:'activated',acknowledged:true}})));
 assert.equal(c.state.visualSearch.status,'unknown');
 assert.equal(c.state.visualSearch.attempted,true);
 assert.equal(c.state.visualSearch.points,null);
});
test('fresh Visual Search snapshots are accepted; old, absent-reset and unrelated streaks are ignored',()=>{
 const c=collector(env,1);
 for(const resetAt of [undefined,'invalid','2026-11-30T17:00:00Z'])
  c.accept(event({kind:'account-info',streaks:[{...streak,completedToday:true,resetAt}]}));
 c.accept(event({kind:'account-info',streaks:[{...streak,partner:'bing',completedToday:true}]}));
 assert.equal(c.state.visualSearch.status,'not_run');
 c.accept(event({kind:'account-info',streaks:[streak]},'MOBILE'));
 assert.equal(c.state.visualSearch.status,'incomplete');
 c.accept(event({kind:'account-info',streaks:[{...streak,completedToday:true}]},'MOBILE'));
 assert.equal(c.state.visualSearch.status,'complete');
 assert.equal(c.state.visualSearch.points,null,'snapshot completion cannot invent a points receipt');
});
test('confirmed day survives failed reads and replay without double-counting points',()=>{
 const c=collector(env,1);
 c.accept(event(activity())); c.accept(event(activity()));
 c.accept(event(activity({status:'skipped',reason:'already-complete',pointsGained:0})));
 c.accept(event(activity({status:'unconfirmed',reason:'earn-pass-incomplete',pointsKnown:false})));
 assert.equal(c.state.visualSearch.status,'complete');assert.equal(c.state.visualSearch.points,5);
});
test('actual attempt, skipped task pass, unavailable and failure have distinct labels',()=>{
 const c=collector(env,1);
 c.accept(event(null,'DESKTOP',{title:'VISUAL-SEARCH',message:'Visual Search attempt 1/4'}));
 assert.equal(c.state.visualSearch.attempted,true);
 assert.match(visual.line(c.state.visualSearch),/Đã thử/);
 const skipped=visual.activity(visual.initial(),activity({status:'unconfirmed',reason:'earn-pass-incomplete'}),'desktop');
 assert.equal(skipped.attempted,false);assert.match(visual.line(skipped),/Chưa có dữ liệu/);
 const unavailable=visual.activity(visual.initial(),activity({status:'unavailable',reason:'offer-not-present'}),'desktop');
 assert.match(visual.line(unavailable),/Không khả dụng/);
 const failed=visual.activity(visual.initial(),activity({status:'failed',reason:'HTTP_503'}),'desktop');
 assert.match(visual.line(failed),/Thực thi gặp lỗi/);
});
test('final account completion restores filtered visual evidence',()=>{
 const c=collector(env,1);
 c.accept(event({kind:'account',status:'completed',pointsKnown:true,initialPoints:100,currentBalance:105,durationSeconds:5,
 completion:{completed:[{...activity(),platform:'desktop'}]}} ,'MAIN'));
 assert.equal(c.state.visualSearch.status,'complete');assert.equal(c.state.visualSearch.points,5);
});
test('private report normalization drops arbitrary raw visual fields',()=>{
 const input={accountId:1,date:env.RUN_DATE,status:'completed',visualSearch:{status:'complete',attempted:true,points:5,
 reason:'day-verified',query:'PRIVATE-QUERY',hash:'PRIVATE-HASH',email:'PRIVATE-EMAIL',url:'PRIVATE-URL'}};
 const r=safeReport(input,1,env.RUN_DATE);
 assert.deepEqual(r.visualSearch,{status:'complete',attempted:true,points:5,reason:'day-verified'});
 assert.doesNotMatch(JSON.stringify(r),/PRIVATE-/);
 assert.equal(safeReport({...input,visualSearch:undefined},1,env.RUN_DATE).visualSearch.status,'unknown');
});
test('one combined session report contains one true Visual Search line per available account',()=>{
 const jobs={};
 for(const [id,status]of [[1,'complete'],[2,'failed'],[3,'not_run']])
  jobs['account_'+id]={outputs:{result:JSON.stringify({accountId:id,date:env.RUN_DATE,status:'completed',tasks:{},
   visualSearch:{status,attempted:status!=='not_run',reason:status==='complete'?'day-verified':'not-observed',points:null}})}};
 const text=combinedSummary(jobs,{RUN_DATE:env.RUN_DATE,RUN_MODE:'retry'},summaryMessage,accountMessage);
 assert.equal((text.match(/<b>Visual Search:<\/b>/g)||[]).length,3);
 assert.match(text,/Đã xác minh hoàn thành/);assert.match(text,/Thực thi gặp lỗi/);assert.match(text,/Chưa ghi nhận thực thi/);
 assert.doesNotMatch(text,/Chưa có dữ liệu xác minh riêng/);
});
test('visual reporting neither modifies historical claims nor reopens an already claimed retry',()=>{
 const state={schema:1,date:env.RUN_DATE,accountId:1,
 morning:{status:'completed',visualSearch:{status:'incomplete'}},retry:{status:'failed',runId:'123',runAttempt:'1'}};
 const before=JSON.stringify(state);
 assert.equal(eligible(state,env.RUN_DATE,1),false);
 assert.equal(eligible({...state,retry:{...state.retry,visualSearch:{status:'failed'}}},env.RUN_DATE,1),false);
 assert.equal(JSON.stringify(state),before);
});
test('machine event reaches local result, private sanitizer and Telegram without leaking raw metadata',async t=>{
 const date=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
 t.mock.method(Date,'now',()=>Date.parse(date+'T05:00:00Z'));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'visual-report-test-'));
 try {
  fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({workers:{doVisualSearch:true}}));
  const events=[
   {platform:'DESKTOP',data:activity({query:'PRIVATE-QUERY',hash:'PRIVATE-HASH'})},
   {platform:'MAIN',data:{kind:'account',status:'completed',pointsKnown:true,initialPoints:100,currentBalance:105,durationSeconds:5}}
  ];
  const child='for(const e of '+JSON.stringify(events)+') console.log("__REWARDS_EVENT__ "+JSON.stringify({...e,version:2,runId:process.env.REWARDS_RUN_ID,user:process.env.ACCOUNT_2_EMAIL,ts:'+JSON.stringify(date+'T05:00:01Z')+',title:"ACTIVITY-RESULT",message:"synthetic",level:"info"}));';
  const report=path.join(dir,'result.json');
  const code=await runAccount({command:process.execPath,args:['-e',child],timeoutMs:3000,env:{
   ACCOUNT_SLOT:'2',ACCOUNT_EMAIL:'fixture@example.invalid',RUN_DATE:date,BOT_DIR:dir,RUNNER_TEMP:dir,REPORT_PATH:report}});
  assert.equal(code,0);
  const r=JSON.parse(fs.readFileSync(report,'utf8'));
  assert.equal(r.visualSearch.status,'complete');assert.equal(r.visualSearch.points,5);
  const privateReport=safeReport(r,2,date),message=accountMessage(privateReport,'fixture@example.invalid');
  assert.match(message,/\+5 điểm xác minh trong lượt/);
  assert.doesNotMatch(message,/PRIVATE-/);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('missing activation data is not a search attempt, including after private report normalization',()=>{
 for(const reason of ['activation-data-unavailable','activation-metadata-missing']){
  const c=collector(env,1);
  c.accept(event(activity({status:'unconfirmed',reason,activation:{attempted:false},pointsKnown:false})));
  const result=safeReport({accountId:1,date:env.RUN_DATE,status:'completed',visualSearch:c.state.visualSearch},1,env.RUN_DATE);
  assert.equal(result.visualSearch.attempted,false);
  assert.match(visual.line(result.visualSearch),/Chưa chạy.*kích hoạt/);
  assert.doesNotMatch(visual.line(result.visualSearch),/Đã thử|hoàn thành/);
 }
});
test('missing activation does not erase real attempt or verified completion',()=>{
 const missing=activity({status:'unconfirmed',reason:'activation-data-unavailable'});
 const c=collector(env,1);
 c.accept(event(null,'DESKTOP',{title:'VISUAL-SEARCH',message:'Starting daily Visual Search'}));
 c.accept(event(missing));
 assert.match(visual.line(c.state.visualSearch),/Đã thử/);
 c.accept(event(activity())); c.accept(event(missing));
 assert.equal(c.state.visualSearch.status,'complete');
});
test('an activation attempt alone is not a visual search',()=>{
 const c=collector(env,1);
 c.accept(event(activity({status:'unconfirmed',reason:'activation-data-unavailable',activation:{attempted:true}})));
 assert.match(visual.line(c.state.visualSearch),/kích hoạt/);
 assert.doesNotMatch(visual.line(c.state.visualSearch),/Đã thử|Chưa chạy/);
});
