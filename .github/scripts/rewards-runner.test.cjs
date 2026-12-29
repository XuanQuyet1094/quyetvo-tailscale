'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const api = require('./rewards-runner.cjs');
const fixture = {schema: 1, accountId: '2', date: '2026-09-25', status: 'completed',
  startedAt: '2026-09-25T00:00:00Z', finishedAt: '2026-09-25T00:30:00Z',
  initialBalance: 1000, finalBalance: 1159, pointsEarned: 159, searchQuota: 'unknown', errorCode: null};

test('unknown points stay unknown and another account cannot overwrite the result', () => {
  assert.equal(api.number(null), null);
  assert.equal(api.number(''), null);
  assert.equal(api.cleanResult(fixture, 1), null);
  assert.equal(api.cleanResult({...fixture, pointsEarned: null}, 2).pointsEarned, null);
});
test('v5 partial reports cannot turn legacy 57/87 receipts into completed search quotas',()=>{
 const r={accountId:1,date:'2026-11-02',status:'completed',nativeStatus:'partial',pointsEarned:144,
   tasks:{mobileSearch:'unknown',desktopSearch:'unknown'},dailySearch:{mobile:{points:57,verified:true},desktop:{points:87,verified:true}}};
 const message=api.accountMessage(r,'fixture@example.invalid','https://example.invalid');
 assert.ok(!message.includes('Đủ mức báo cáo'));assert.ok(message.includes('Còn hạng mục chưa hoàn tất/xác minh'));
});

test('only selected credentials enter the bot; browser and HTTP use the exit node', () => {
  const env = api.childEnvironment({ACCOUNT_EMAIL: 'test@example.invalid', ACCOUNT_PASSWORD: 'synthetic',
    ACCOUNT_1_EMAIL: 'other@example.invalid', TELEGRAM_BOT_TOKEN: 'synthetic',
    PRIVATE_REPO_TOKEN: 'synthetic', AZDIGI_SSH_KEY: 'synthetic', RUNNER_TEMP: '/tmp'}, 2);
  assert.equal(env.ACCOUNT_1_EMAIL, undefined);
  assert.equal(env.ACCOUNT_2_EMAIL, 'test@example.invalid');
  assert.equal(env.REWARDS_ACCOUNT_IDS, '2');
  assert.equal(env.ACCOUNT_2_PROXY_HTTP, 'false');
  assert.equal(env.ACCOUNT_2_PROXY_URL, undefined);
  for (const key of ['ACCOUNT_EMAIL', 'ACCOUNT_PASSWORD', 'TELEGRAM_BOT_TOKEN', 'PRIVATE_REPO_TOKEN', 'AZDIGI_SSH_KEY']) assert.equal(env[key], undefined);
});

async function fakeBot(source, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewards-test-'));
  try {
    const code = await api.runAccount({command: process.execPath, args: ['-e', source], timeoutMs: 3000,
      killGraceMs: 20, ...options, env: {ACCOUNT_SLOT: '2', ACCOUNT_EMAIL: 'test@example.invalid',
        RUNNER_TEMP: dir, BOT_DIR: dir, ACCOUNT_PASSWORD: 'synthetic-password', ACCOUNT_TOTP_SECRET: 'JBSWY3DPEHPK3PXP', REPORT_PATH: path.join(dir, 'result.json'), ...(options.env || {})}});
    return {code, result: JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')), privateLog: fs.readFileSync(path.join(dir, 'rewards-private', 'account-2.log'), 'utf8')};
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
}
test('v5 child events reach private Telegram reporting without a legacy recovery marker', async t => {
 const date=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
 t.mock.method(Date,'now',()=>Date.parse(date+'T05:00:00Z'));
 const event={version:2,user:'test@example.invalid',ts:date+'T05:00:01Z',platform:'MAIN',title:'ACCOUNT-END',level:'info',message:'synthetic-password',
   data:{kind:'account',status:'partial',initialPoints:1000,currentBalance:1030,pointsKnown:true,durationSeconds:30,
    completion:{completed:[{activity:'daily-check-in',status:'confirmed',reason:'checkin-complete',platform:'mobile'}],incomplete:[]}}};
 const child=`const e=${JSON.stringify(event)};e.runId=process.env.REWARDS_RUN_ID;console.log('__REWARDS_EVENT__ '+JSON.stringify(e));`;
 const r=await fakeBot(child,{env:{RUN_DATE:date}});
 assert.equal(r.code,0);assert.equal(r.result.pointsEarned,30);assert.equal(r.result.tasks.appCheckIn,'complete');
 assert.equal(r.result.nativeStatus,'partial');
 assert.ok(api.accountMessage(r.result,'fixture@example.invalid','https://example.invalid').includes('Còn hạng mục chưa hoàn tất/xác minh'));
 assert.equal(r.result.tasks.mobileSearch,'unknown');assert.equal(r.result.searchQuota,'unknown');
 assert.ok(!r.privateLog.includes('synthetic-password'));assert.ok(!r.privateLog.includes('test@example.invalid'));
});
test('Keep earning trusts only this account and run, never credits clicks as balance or global completion', async t => {
  const date=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
  t.mock.method(Date,'now',()=>Date.parse(date+'T05:00:00Z'));
  const data={schema:1,runId:date+':2:88',date,accountId:2,earned:30,max:49,remaining:4,clicked:2,full:false};
  const event={version:2,user:'test@example.invalid',runId:data.runId,ts:date+'T05:00:01Z',platform:'MAIN',
    title:'ACCOUNT-END',level:'info',message:'ok',data:{kind:'account',status:'completed',pointsKnown:true,
    initialPoints:1000,currentBalance:1065,completion:{completed:[]}}};
  const execute=async entries=>fakeBot(`
    for(const entry of ${JSON.stringify(entries)}) console.log('KEEP_EARNING_EVIDENCE '+JSON.stringify(entry));
    console.log('__REWARDS_EVENT__ '+JSON.stringify(${JSON.stringify(event)}));`,
    {env:{RUN_DATE:date,GITHUB_RUN_ID:'88'}});
  const full={...data,earned:50,remaining:0,full:true,clicked:4};
  const partial=await execute([data,{...full,accountId:3},{...full,runId:'old'},{...full,date:'2020-01-01'}]);
  assert.equal(partial.result.tasks.keepEarning,'missing');
  assert.equal(partial.result.pointsEarned,65);
  assert.match(api.accountMessage(partial.result),/Keep earning:.*Còn thiếu · 30\/49 điểm · Còn 4 thẻ · Đã bấm 2/);
  const done=await execute([full]);
  assert.equal(done.result.tasks.keepEarning,'complete');
  assert.equal(done.result.tasks.dailySet,'unknown');
  assert.match(api.accountMessage(done.result),/Keep earning:.*Hoàn thành · 50\/49 điểm · Đã bấm 4/);
  assert.equal((await execute([{...full,remaining:1}])).result.tasks.keepEarning,'missing');
  assert.equal((await execute([{...full,full:false}])).result.tasks.keepEarning,'unknown');
});
test('successful child yields verified balance and Daily Set completion', async () => {
  const result = await fakeBot(`console.log('private: synthetic-password');
    console.log('DAILY_SET_VERIFICATION ' + JSON.stringify({state:'complete',total:3,completed:3,remaining:0}));
    console.log('RECOVERY_ACCOUNT_RESULT ' + JSON.stringify(${JSON.stringify(fixture)}));`);
  assert.equal(result.code, 0);
  assert.equal(result.result.pointsEarned, 159);
  assert.equal(result.result.diagnostic.dailySet.completed, 3);
  assert.ok(!JSON.stringify(result.result).includes('synthetic-password'));
  assert.ok(result.privateLog.includes('DAILY_SET_VERIFICATION'));
  assert.ok(result.privateLog.split('\n').length >= 3, 'captured records are newline-separated');
  assert.ok(!result.privateLog.includes('synthetic-password'));
  assert.ok(!result.privateLog.includes('JBSWY3DPEHPK3PXP'));
});
test('fresh final Daily Set verification overrides older v5 card completions', async t => {
 const date=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
 t.mock.method(Date,'now',()=>Date.parse(date+'T05:00:00Z'));
 const prefix={version:2,user:'test@example.invalid',ts:date+'T05:00:01Z',platform:'MAIN',title:'ACCOUNT-END',level:'info',message:'synthetic'};
 const completed=[1,2,3].map(n=>({activity:'daily-set',offerId:`Global_DailySet_${date.replaceAll('-','')}_Child${n}`,status:'confirmed',reason:'offer-complete'}));
 const data={kind:'account',status:'completed',initialPoints:1000,currentBalance:1030,pointsKnown:true,durationSeconds:30,completion:{completed}};
 const source=`const e=${JSON.stringify(prefix)};e.runId=process.env.REWARDS_RUN_ID;
 console.log('DAILY_TASK_VERIFICATION '+JSON.stringify({schema:1,date:${JSON.stringify(date)},accountId:2,tasks:{dailySet:'missing'}}));
 e.data=${JSON.stringify(data)};console.log('__REWARDS_EVENT__ '+JSON.stringify(e));`;
 const r=await fakeBot(source,{env:{RUN_DATE:date}});
 assert.equal(r.result.tasks.dailySet,'missing');assert.equal(r.result.completion.status,'incomplete');
});
test('exit zero with failed recovery result still fails', async () => {
  const result = await fakeBot(`console.log('RECOVERY_ACCOUNT_RESULT ' + JSON.stringify(${JSON.stringify({...fixture, status: 'failed', pointsEarned: null, errorCode: 'FLOW_FAILED'})}));`);
  assert.equal(result.code, 1);
  assert.equal(result.result.errorCode, 'FLOW_FAILED');
  assert.equal(result.result.pointsEarned, null);
});
test('a completed web flow retains rejected App authentication separately', async () => {
 const result=await fakeBot(`console.log('[ERROR] MOBILE [GET-APP-DASHBOARD-DATA] Error fetching dashboard data: Request failed with status code 401');console.log('RECOVERY_ACCOUNT_RESULT ' + JSON.stringify(${JSON.stringify(fixture)}));`);
 assert.equal(result.code,0);assert.equal(result.result.status,'completed');assert.equal(result.result.appCheckIn,'auth_rejected');
 assert.ok(api.accountMessage(result.result,'fixture@example.invalid','https://example.invalid').includes('Chưa thực hiện · API từ chối 401'));
});
test('a rejected check-in submission is reported as App authentication rejection', async () => {
 const r=await fakeBot(`console.log('[DAILY-CHECK-IN] Starting Daily Check-In');console.log('[ERROR] MOBILE [DAILY-CHECK-IN] Error during Daily Check-In | message=Request failed with status code 401');console.log('RECOVERY_ACCOUNT_RESULT ' + JSON.stringify(${JSON.stringify(fixture)}));`);
 assert.equal(r.result.appCheckIn,'auth_rejected');assert.equal(r.result.appCheckInVerified,undefined);
});
test('the App probe report requires two confirmed reads, not one successful response', async () => {
 const final=`console.log('RECOVERY_ACCOUNT_RESULT ' + JSON.stringify(${JSON.stringify(fixture)}));`;
 const single=await fakeBot(`console.log('[APP-AUTH-PROBE] Result | valid=true');${final}`,{env:{RUN_MODE:'app-auth-probe'}});
 assert.equal(single.code,1);assert.equal(single.result.appAuthVerified,false);assert.equal(single.result.errorCode,'APP_AUTH_PROBE_FAILED');
 const stable=await fakeBot(`console.log('[APP-AUTH-PROBE] Stable read confirmed | variant=fixture | successfulReads=2');${final}`,{env:{RUN_MODE:'app-auth-probe'}});
 assert.equal(stable.code,0);assert.equal(stable.result.appAuthVerified,true);assert.equal(stable.result.appCheckIn,'not_requested');
});
test('missing final result and timeout are not successful', async () => {
  const empty = await fakeBot('process.exit(0)');
  assert.equal(empty.code, 1);
  assert.equal(empty.result.errorCode, 'NO_FINAL_RESULT');
  const timeout = await fakeBot('setInterval(()=>{},1000)', {timeoutMs: 100});
  assert.equal(timeout.code, 1);
  assert.equal(timeout.result.errorCode, 'ACCOUNT_TIMEOUT');
});
test('Telegram report escapes account identity and does not claim all daily points complete', async () => {
  const text = api.accountMessage({...api.cleanResult(fixture, 2), diagnostic: {dailySet: null, errors: []}}, 'a&b@example.invalid', 'https://github.com/example/repo/actions/runs/1');
  assert.ok(text.includes('a&amp;b@example.invalid'));
  assert.ok(text.includes('<b>Daily Set:</b> Chưa xác minh'));
  assert.ok(text.includes('+159'));
  assert.ok(text.includes('<b>App check-in:</b> Chưa xác minh'));
  const rejected = api.accountMessage({...api.cleanResult(fixture,2),appCheckIn:'auth_rejected'},'fixture@example.invalid','https://example.invalid');
  assert.ok(rejected.includes('Chưa thực hiện · API từ chối 401'));
  let calls = 0;
  await api.telegram(text, {TELEGRAM_BOT_TOKEN: 'test', TELEGRAM_CHAT_ID: '1'}, async (_, init) => {
    calls++;
    assert.equal(JSON.parse(init.body).parse_mode, 'HTML');
    return {ok: true, json: async () => ({ok: true})};
  });
  assert.equal(calls, 1);
});
test('summary distinguishes missing balances from zero', () => {
  const jobs = {account_2: {outputs: {result: JSON.stringify(api.cleanResult(fixture, 2))}}};
  const text = api.summaryMessage(jobs, {RUN_URL: 'https://github.com/example/repo/actions/runs/1'});
  assert.ok(text.includes('+159 (1/6'));
  assert.ok(text.includes('Chưa đủ số liệu 6 tài khoản'));
});

test('private log redactor removes tokens, auth headers, email, codes, and URL parameters while retaining trace', () => {
  const safe = api.redactLog([
    'Microsoft login error: Unknown Error for user@example.com',
    'Authorization: Bearer top-secret-bearer',
    'Set-Cookie: session=session-cookie-secret',
    'OTP 123456',
    'https://example.invalid/callback?code=private-oauth&state=private-state',
    'TOTP secret is malformed'
  ].join('\n'), {ACCOUNT_PASSWORD:'top-secret-bearer', ACCOUNT_TOTP_SECRET:'private-cookie', ACCOUNT_RECOVERY_EMAIL:'session-cookie-secret'});
  for (const secret of ['user@example.com', 'top-secret-bearer', 'private-cookie', 'session-cookie-secret', '123456', 'private-oauth', 'private-state']) assert.ok(!safe.includes(secret));
  assert.ok(safe.includes('Microsoft login error: Unknown Error'));
  assert.ok(safe.includes('TOTP secret is malformed'));
  assert.ok(safe.includes('https://example.invalid/callback?[REDACTED]'));
});

test('per-task evidence is scoped to today and reading credit remains private and separate from total points', async t => {
 t.mock.method(Date,'now',()=>Date.parse('2026-10-07T18:17:00+07:00'));
 const date=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
 const event={date,tasks:{dailySet:'complete',appCheckIn:'missing',readToEarn:'complete',mobileSearch:'unknown',desktopSearch:'missing',token:'secret'}};
 const end={...fixture,date};
 const r=await fakeBot(`console.log('DAILY_TASK_VERIFICATION '+JSON.stringify(${JSON.stringify(event)}));
 console.log('DAILY_TASK_VERIFICATION '+JSON.stringify({date:'2000-01-01',tasks:{dailySet:'missing'}}));
 console.log('DAILY_READING_CREDIT '+JSON.stringify({date:${JSON.stringify(date)},points:30}));
 console.log('RECOVERY_ACCOUNT_RESULT '+JSON.stringify(${JSON.stringify(end)}));`,{env:{RUN_DATE:date}});
 assert.equal(r.result.tasks.dailySet,'complete');assert.equal(r.result.tasks.mobileSearch,'unknown');
 assert.equal(r.result.tasks.token,undefined);assert.equal(r.result.readingPoints,30);
 assert.equal(r.result.pointsEarned,159);
 const text=api.accountMessage(r.result,'fixture@example.invalid','https://example.invalid');
 assert.ok(text.includes('Read to Earn'));assert.ok(text.includes('Còn thiếu'));assert.ok(text.includes('Chưa xác minh'));
});
test('ambiguous reading errors never certify zero credit for a later repeat',async()=>{
 const r=await fakeBot(`console.log('[ERROR] MOBILE [READ-TO-EARN] Error during Read to Earn | message=timeout');
 console.log('RECOVERY_ACCOUNT_RESULT '+JSON.stringify(${JSON.stringify(fixture)}));`);
 assert.equal(r.result.readingPoints,null);
});
test('private timing and quota reports reject other dates and accounts, remove raw data, and retain the last confirmed quota',async t=>{
 const date='2026-10-10';t.mock.method(Date,'now',()=>Date.parse(date+'T12:00:00Z'));
 const diagnostic={checkedAt:date+'T12:00:00.000Z',reason:'boundary',api:{mobile:{entries:1,token:'PRIVATE-DATA'}},ui:{attempted:true,outcome:'parsed',labels:{mobile:1},ratios:[{earned:30,max:30,text:'PRIVATE-DATA'}],text:'PRIVATE-DATA'}};
 const events=[
  ['REWARDS_STAGE_TIMING ',{id:1,stage:'login',phase:'start'}],
  ['REWARDS_STAGE_TIMING ',{id:1,stage:'login',phase:'end',durationMs:2000,status:'ok'}],
  ['REWARDS_STAGE_TIMING ',{id:2,stage:'desktop_search',phase:'start',accountId:1}],
  ['REWARDS_STAGE_TIMING ',{id:2,stage:'desktop_search',phase:'end',durationMs:5000,status:'ok',accountId:1}],
  ['SEARCH_QUOTA_EVIDENCE ',{mobile:{earned:30,max:30,source:'api'},diagnostic}],
  ['SEARCH_QUOTA_EVIDENCE ',{mobile:{earned:0,max:30,source:'api'},date:'2000-01-01'}],
  ['SEARCH_QUOTA_EVIDENCE ',{mobile:null,desktop:null,diagnostic:{...diagnostic,reason:'final'}}]
 ].map(([marker,event])=>`console.log(${JSON.stringify(marker)}+JSON.stringify(${JSON.stringify({schema:1,date,accountId:2,...event})}));`).join('\n');
 const r=await fakeBot(events+`console.log('RECOVERY_ACCOUNT_RESULT '+JSON.stringify(${JSON.stringify({...fixture,date})}));`,{env:{RUN_DATE:date}});
 assert.deepEqual(r.result.timings,[{stage:'login',durationMs:2000,calls:1,failed:0,interrupted:false}]);
 assert.equal(r.result.searchEvidence.mobile.earned,30);assert.equal(r.result.tasks.mobileSearch,'complete');
 assert.equal(r.result.completion.status,'unverified');assert.equal(r.result.quotaDiagnostics.length,2);
 const safe=require('./rewards-state.cjs').safeReport(r.result,2,date);
 assert.deepEqual(safe.timings,r.result.timings);assert.deepEqual(safe.quotaDiagnostics,r.result.quotaDiagnostics);
 assert.ok(!JSON.stringify(safe).includes('PRIVATE-DATA'));
 assert.ok(!api.accountMessage(r.result,'fixture@example.invalid','https://example.invalid').includes('PRIVATE-DATA'));
});
