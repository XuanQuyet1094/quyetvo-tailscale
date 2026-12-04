'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const state = require('./rewards-state.cjs');
const ops = require('./rewards-operations.cjs');
test('delivery ledger prevents duplicate sends and retries only confirmed rejection', async () => {
  const previous={...process.env}, api=state.api, requirePrivate=state.requirePrivateReports;
  const files=new Map();let revision=0,sends=0;
  try {
    Object.assign(process.env,{REWARDS_STATE_TOKEN:'synthetic',TELEGRAM_CHAT_ID:'synthetic-chat',RUN_DATE:'2026-10-06',GITHUB_RUN_ID:'12',GITHUB_RUN_ATTEMPT:'1'});
    state.requirePrivateReports=async()=>{};
    state.api=async(route,options={})=>{
      const key=route.split('?')[0];
      if(options.method==='PUT') {
        const body=JSON.parse(options.body),old=files.get(key);
        if(old && old.sha!==body.sha) throw new Error('SHA conflict');
        const file={sha:String(++revision),content:body.content};files.set(key,file);return {content:{sha:file.sha}};
      }
      return files.get(key)||null;
    };
    await ops.enqueue('account-1','private report');
    const send=async()=>{sends++;};
    assert.equal(await ops.deliver('account-1',send),'sent');
    await ops.enqueue('account-1','different report');
    await ops.deliver('account-1',send);assert.equal(sends,1);
    await ops.enqueue('account-2','second');
    await assert.rejects(ops.deliver('account-2',async()=>{sends++;throw Object.assign(new Error('rejected'),{definitelyNotDelivered:true});}),/retry is available/);
    assert.equal(await ops.deliver('account-2',send),'sent');
    assert.equal(sends,3);
    await ops.enqueue('account-3','third');
    await assert.rejects(ops.deliver('account-3',async()=>{sends++;throw new Error('timeout');}),/uncertain/);
    assert.equal(await ops.deliver('account-3',send),'uncertain');assert.equal(sends,4);
    await ops.enqueue('account-4','fourth');
    await Promise.allSettled([ops.deliver('account-4',send),ops.deliver('account-4',send)]);
    assert.equal(sends,5);
    process.env.TELEGRAM_CHAT_ID='another-chat';
    await assert.rejects(ops.deliver('account-1',send),/Invalid saved notification/);
  } finally {
    state.api=api;state.requirePrivateReports=requirePrivate;
    for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];Object.assign(process.env,previous);
  }
});
test('retention touches log folders only and respects Vietnam midnight',()=>{
  const entry=p=>({path:p,type:'blob'});
  const tree={tree:['logs/2026-10-03/a.log','logs/2026-10-04/a.log','diagnostics/2026-10-02/a.log',
    'setup-logs/2026-10-01/a.log','state/2026-10-01/account-1.json','reports/2026-10-01/a.log',
    'notifications/2026-10-01/a.json','logs/not-a-date/a.log'].map(entry)};
  assert.deepEqual(ops.expiredLogPaths(tree,new Date('2026-10-05T17:00:00Z')),
    ['logs/2026-10-03/a.log','diagnostics/2026-10-02/a.log','setup-logs/2026-10-01/a.log']);
  assert.throws(()=>ops.expiredLogPaths({...tree,truncated:true}),/Incomplete/);
});
test('cleanup uses a non-forced update and preserves concurrent private state',async()=>{
  const api=state.api,requirePrivate=state.requirePrivateReports,calls=[];
  try {
    state.requirePrivateReports=async()=>{};
    state.api=async(route,options={})=>{
      calls.push({route,options});
      if(route.includes('/ref/heads/'))return {object:{sha:'old'}};
      if(route==='/git/commits/old')return {tree:{sha:'tree'}};
      if(route.includes('recursive'))return {tree:[{type:'blob',path:'logs/2000-01-01/test.log'}]};
      if(route==='/git/trees')return {sha:'new-tree'};
      if(route==='/git/commits')return {sha:'new-commit'};
      if(options.method==='PATCH')throw new Error('Concurrent branch update');
    };
    await assert.rejects(ops.cleanup(),/Concurrent/);
    const body=JSON.parse(calls.find(c=>c.options.method==='PATCH').options.body);
    assert.equal(body.force,false);
    assert.deepEqual(JSON.parse(calls.find(c=>c.route==='/git/commits').options.body).parents,['old']);
  } finally {state.api=api;state.requirePrivateReports=requirePrivate;}
});
test('build captures and redacts failures without printing child output',async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'quiet-build-'));
  const log=console.log,error=console.error,publicLines=[];
  console.log=(...args)=>publicLines.push(args.join(' '));console.error=(...args)=>publicLines.push(args.join(' '));
  try {
    const env={...process.env,RUNNER_TEMP:tmp,BOT_DIR:tmp,ACCOUNT_SLOT:'1',PRIVATE_REPO_TOKEN:'synthetic-sensitive-token'};
    await assert.rejects(ops.quietBuild(env,[['Build',process.execPath,['-e',"console.log('synthetic-sensitive-token');process.exitCode=1"]]]),/Private setup failed/);
    assert.ok(!publicLines.join('\n').includes('synthetic-sensitive-token'));
    const captured=fs.readFileSync(path.join(tmp,'rewards-private/setup-account-1.log'),'utf8');
    assert.ok(captured.includes('[REDACTED]'));assert.ok(!captured.includes('synthetic-sensitive-token'));
  } finally {console.log=log;console.error=error;fs.rmSync(tmp,{recursive:true,force:true});}
});
test('preflight verifies private write/read credentials and Telegram without sending messages',async()=>{
  const prev={...process.env},api=state.api,requirePrivate=state.requirePrivateReports,fetch=global.fetch,calls=[];
  try {
    Object.assign(process.env,{ACCOUNT_EMAIL:'synthetic@example.test',ACCOUNT_PASSWORD:'synthetic',REWARDS_PRIVATE_REPO:'example/private',REWARDS_STATE_TOKEN:'synthetic',PRIVATE_REPO_TOKEN:'synthetic',TELEGRAM_BOT_TOKEN:'synthetic',TELEGRAM_CHAT_ID:'synthetic',TS_PI_IP:'100.79.188.22',TS_OIDC_CLIENT_ID:'synthetic',TS_OIDC_AUDIENCE:'synthetic',REWARDS_SOURCE_REPO:'example/source',RUN_DATE:'2026-10-06',GITHUB_RUN_ID:'1',GITHUB_RUN_ATTEMPT:'1'});
    state.requirePrivateReports=async()=>{};
    state.api=async(route,options={})=>{calls.push(options.method || 'GET');return route === '' ? {private:true} : {content:{sha:'probe'}};};
    global.fetch=async(url)=>{calls.push(url);return {ok:true,json:async()=>url.includes('api.github.com')?{private:true}:{ok:true}};};
    await ops.preflight();assert.ok(calls.includes('PUT'));assert.ok(calls.includes('DELETE'));
    assert.ok(!calls.some(c=>c.includes('sendMessage')));assert.ok(calls.some(c=>c.endsWith('/getChat')));
    delete process.env.ACCOUNT_PASSWORD;delete process.env.ACCOUNT_TOTP_SECRET;
    await assert.rejects(ops.preflight(),/ACCOUNT_AUTH_MISSING/);
    process.env.ACCOUNT_PASSWORD='synthetic';
    state.api=async()=>{throw new Error('Write access denied');};
    await assert.rejects(ops.preflight(),/private state repository read: UNKNOWN_ERROR/);
  } finally {state.api=api;state.requirePrivateReports=requirePrivate;global.fetch=fetch;for(const key of Object.keys(process.env))if(!(key in prev))delete process.env[key];Object.assign(process.env,prev);}
});
async function withPreflight(callback) {
  const previous={...process.env},api=state.api,log=console.log,warn=console.warn,error=console.error;
  const calls=[],lines=[],waits=[];
  try {
    Object.assign(process.env,{ACCOUNT_EMAIL:'synthetic@example.test',ACCOUNT_PASSWORD:'synthetic',
      REWARDS_PRIVATE_REPO:'example/private',REWARDS_SOURCE_REPO:'example/source',
      REWARDS_STATE_TOKEN:'sensitive-state-token',PRIVATE_REPO_TOKEN:'sensitive-source-token',
      TELEGRAM_BOT_TOKEN:'sensitive-bot-token',TELEGRAM_CHAT_ID:'sensitive-chat-id',
      TS_PI_IP:'100.79.188.22',TS_OIDC_CLIENT_ID:'synthetic',TS_OIDC_AUDIENCE:'synthetic',
      RUN_DATE:'2026-12-05',GITHUB_RUN_ID:'1',GITHUB_RUN_ATTEMPT:'1'});
    delete process.env.ACCOUNT_TOTP_SECRET;
    console.log=console.warn=console.error=(...args)=>lines.push(args.join(' '));
    const response=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body});
    const stateApi=async(route,options={})=>{
      calls.push({route,method:options.method||'GET'});
      return route === '' ? {private:true} : {content:{sha:'probe'}};
    };
    state.api=stateApi;
    const okFetch=async(url,options)=>{
      calls.push({url,method:options.method,body:options.body});
      return response(url.includes('api.github.com')?{private:true}:{ok:true});
    };
    await callback({calls,lines,waits,response,stateApi,okFetch,sleep:async ms=>waits.push(ms)});
    assert.ok(!lines.join('\n').includes('sensitive-'),'public diagnostics must not expose synthetic credentials');
    assert.ok(!lines.join('\n').includes('api.telegram.org/bot'),'public diagnostics must not expose Telegram URLs');
  } finally {
    state.api=api;console.log=log;console.warn=warn;console.error=error;
    for(const key of Object.keys(process.env))if(!(key in previous))delete process.env[key];
    Object.assign(process.env,previous);
  }
}
test('Telegram getMe authorization failure names the method and stops without retry or getChat',async()=>{
  await withPreflight(async({calls,lines,waits,response,okFetch,sleep})=>{
    const fetchFn=async(url,options)=>{
      if(url.endsWith('/getMe')){calls.push({url});return response({ok:false,description:'sensitive-bot-token'},401);}
      return okFetch(url,options);
    };
    await assert.rejects(ops.preflight({fetchFn,sleep}),/Telegram getMe: HTTP_401/);
    assert.equal(calls.filter(c=>c.url?.endsWith('/getMe')).length,1);
    assert.equal(calls.filter(c=>c.url?.endsWith('/getChat')).length,0);
    assert.equal(waits.length,0);assert.match(lines.join('\n'),/Telegram getMe: HTTP_401/);
  });
});
test('Telegram getChat rejected request is distinct from valid bot authentication',async()=>{
  await withPreflight(async({calls,waits,response,okFetch,sleep})=>{
    const fetchFn=async(url,options)=>{
      if(url.endsWith('/getChat')){calls.push({url});return response({ok:false,error_code:400,description:'sensitive-chat-id'},200);}
      return okFetch(url,options);
    };
    await assert.rejects(ops.preflight({fetchFn,sleep}),/Telegram getChat: HTTP_400/);
    assert.equal(calls.filter(c=>c.url?.endsWith('/getMe')).length,1);
    assert.equal(calls.filter(c=>c.url?.endsWith('/getChat')).length,1);
    assert.equal(waits.length,0);
  });
});
test('read-only Telegram checks recover transient failures with bounded retries',async()=>{
  await withPreflight(async({calls,lines,waits,response,okFetch,sleep})=>{
    let attempts=0;
    const fetchFn=async(url,options)=>{
      if(url.endsWith('/getChat')){
        attempts++;
        if(attempts===1)throw Object.assign(new Error('sensitive-bot-token in upstream URL'),{name:'TimeoutError'});
        if(attempts===2)return response({},503);
      }
      return okFetch(url,options);
    };
    await ops.preflight({fetchFn,sleep});
    assert.equal(attempts,3);assert.deepEqual(waits,[1500,3000]);
    assert.match(lines.join('\n'),/Telegram getChat: TIMEOUT/);assert.match(lines.join('\n'),/Telegram getChat: HTTP_503/);
    assert.ok(!calls.some(c=>c.url?.includes('sendMessage')));
  });
});
test('persistent Telegram timeouts stop after three attempts without exposing upstream errors',async()=>{
  await withPreflight(async({waits,okFetch,sleep})=>{
    let attempts=0;
    const fetchFn=async(url,options)=>{
      if(url.endsWith('/getMe')){attempts++;throw new TypeError('https://api.telegram.org/botsensitive-bot-token/getMe');}
      return okFetch(url,options);
    };
    await assert.rejects(ops.preflight({fetchFn,sleep}),error=>{
      assert.match(error.message,/Telegram getMe: NETWORK_ERROR/);
      assert.ok(!error.message.includes('sensitive-'));return true;
    });
    assert.equal(attempts,3);assert.equal(waits.length,2);
  });
});
test('Telegram rate limits respect retry_after and fail when waiting exceeds the bounded check budget',async()=>{
  for(const retryAfter of [4,60]){
    await withPreflight(async({waits,response,okFetch,sleep})=>{
      let attempts=0;
      const fetchFn=async(url,options)=>{
        if(url.endsWith('/getMe')&&++attempts===1)return response({ok:false,error_code:429,parameters:{retry_after:retryAfter},description:'sensitive-bot-token'},429);
        return okFetch(url,options);
      };
      if(retryAfter===4){await ops.preflight({fetchFn,sleep});assert.deepEqual(waits,[4000]);assert.equal(attempts,2);}
      else {await assert.rejects(ops.preflight({fetchFn,sleep}),/Telegram getMe: HTTP_429/);assert.equal(waits.length,0);assert.equal(attempts,1);}
    });
  }
});
test('private state repository and branch access are diagnosed separately from write permission',async()=>{
  for(const [failedRoute,expected] of [['','private state repository read'],['/branches/rewards-state','private state branch read'],['PUT','private state write'],['DELETE','private state probe cleanup']]){
    await withPreflight(async({calls,waits,stateApi,okFetch,sleep})=>{
      state.api=async(route,options={})=>{
        if(route===failedRoute||options.method===failedRoute){calls.push({failed:true});throw new Error('State API status 403');}
        return stateApi(route,options);
      };
      await assert.rejects(ops.preflight({fetchFn:okFetch,sleep}),new RegExp(expected+': HTTP_403'));
      assert.equal(calls.filter(c=>c.failed).length,1);assert.equal(waits.length,0);
    });
  }
});
test('preflight never retries an uncertain state write and rejects public state repositories',async()=>{
  await withPreflight(async({calls,waits,stateApi,okFetch,sleep})=>{
    state.api=async(route,options={})=>{
      if(options.method==='PUT'){calls.push({failed:true});throw Object.assign(new Error('sensitive-state-token'),{name:'TimeoutError'});}
      return stateApi(route,options);
    };
    await assert.rejects(ops.preflight({fetchFn:okFetch,sleep}),/private state write: TIMEOUT/);
    assert.equal(calls.filter(c=>c.failed).length,1);assert.equal(waits.length,0);
    state.api=async()=>({private:false});
    await assert.rejects(ops.preflight({fetchFn:okFetch,sleep}),/STATE_NOT_PRIVATE/);
  });
});
