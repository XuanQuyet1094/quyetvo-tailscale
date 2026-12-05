'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, createHash} = require('node:crypto');
const {spawn} = require('node:child_process');
const state = require('./rewards-state.cjs');
const decode = file => JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
const privateBranch = 'rewards-state';
const destination = () => createHash('sha256').update(String(process.env.TELEGRAM_CHAT_ID)).digest('hex');
function notificationRoute(key) {
  if (!/^(account-[1-6]|summary)$/.test(key)) throw new Error('Invalid notification key');
  const ctx = state.reportContext();
  return `/contents/notifications/${ctx.date}/run-${ctx.runId}-attempt-${ctx.attempt}/${key}.json`;
}
async function write(route, value, sha) {
  const result = await state.api(route, {method:'PUT',body:JSON.stringify({branch:privateBranch,sha,
    message:'Update private notification delivery', content:Buffer.from(JSON.stringify(value)).toString('base64')})});
  return result.content.sha;
}
async function enqueue(key, text) {
  if (typeof text !== 'string' || !text.length || text.length > (key === 'summary' ? 65536 : 4096)) throw new Error('Invalid notification');
  await state.requirePrivateReports();
  const route = notificationRoute(key);
  const old = await state.api(`${route}?ref=${privateBranch}`,{},true);
  if (!old) await write(route,{schema:1,text,status:'pending',attempts:0,destination:destination()});
}
async function deliverRoute(route, send) {
  const file = await state.api(`${route}?ref=${privateBranch}`,{},true);
  if (!file) return 'missing';
  const record = decode(file);
  if (record.schema !== 1 || record.destination !== destination() || typeof record.text !== 'string') throw new Error('Invalid saved notification');
  if (['sending','uncertain'].includes(record.status)) {
    console.warn('::warning::Saved notification has an uncertain outcome; verify Telegram before sending manually.');
    return record.status;
  }
  if (!['pending','failed','partial'].includes(record.status) || record.attempts >= 3) return record.status;
  // A SHA conflict prevents concurrent senders from acquiring the same notification.
  const parts=require('./rewards-telegram-parts.cjs').splitReport(record.text);
  const reserved = {...record,status:'sending',attempts:record.attempts+1,startedAt:new Date().toISOString()};
  const sha = await write(route,reserved,file.sha);
  try {
    if(parts.length===1) await send(parts[0]);
    else for(let index=0;index<parts.length;index++){
      const childRoute=route.replace(/\.json$/,'.part-'+(index+1)+'.json');
      const old=await state.api(childRoute+'?ref='+privateBranch,{},true);
      if(!old)await write(childRoute,{schema:1,text:parts[index],status:'pending',attempts:0,destination:record.destination});
      const status=await deliverRoute(childRoute,send);
      if(index+1<parts.length) await new Promise(resolve=>setTimeout(resolve,1100));
      if(status!=='sent')throw new Error('Saved report part remains undelivered; no duplicate send allowed');
    }
  } catch (error) {
    const status = parts.length>1 ? 'partial' : error?.definitelyNotDelivered === true ? 'failed' : 'uncertain';
    await write(route,{...reserved,status,finishedAt:new Date().toISOString()},sha);
    throw new Error(status === 'failed' ? 'Notification rejected; report-only retry is available' : 'Notification outcome uncertain; check Telegram before retrying');
  }
  // If this write fails after delivery, the reservation stays 'sending'; do not send twice.
  await write(route,{...reserved,status:'sent',finishedAt:new Date().toISOString()},sha);
  return 'sent';
}
async function deliver(key, send) {
  await state.requirePrivateReports();
  return deliverRoute(notificationRoute(key),send);
}
function required(name, env = process.env) {
  if (!String(env[name] || '').trim()) throw preflightError('MISSING_CONFIGURATION');
}
const preflightCodes = new Set(['MISSING_CONFIGURATION','ACCOUNT_AUTH_MISSING','TOTP_INVALID',
  'SAME_REPOSITORY','SOURCE_REPOSITORY_INVALID','STATE_NOT_PRIVATE','SOURCE_NOT_PRIVATE',
  'TIMEOUT','NETWORK_ERROR','INVALID_RESPONSE','API_REJECTED','UNKNOWN_ERROR']);
function preflightError(code, retryAfterSeconds) {
  const error = Object.assign(new Error(code),{preflightCode:code});
  if (Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds > 0) error.retryAfterMs = retryAfterSeconds * 1000;
  return error;
}
function preflightCode(error) {
  const code = error?.preflightCode;
  if (preflightCodes.has(code) || /^HTTP_[1-5]\d\d$/.test(code || '')) return code;
  const status = /^State API status ([1-5]\d\d)$/.exec(error?.message || '');
  if (status) return 'HTTP_' + status[1];
  if (['TimeoutError','AbortError'].includes(error?.name) ||
      ['ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT'].includes(error?.cause?.code)) return 'TIMEOUT';
  if (error instanceof TypeError || ['ECONNRESET','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','UND_ERR_SOCKET'].includes(error?.cause?.code)) return 'NETWORK_ERROR';
  return 'UNKNOWN_ERROR';
}
function transientPreflight(code) {
  return ['TIMEOUT','NETWORK_ERROR','INVALID_RESPONSE','HTTP_408','HTTP_425','HTTP_429'].includes(code) || /^HTTP_5\d\d$/.test(code);
}
async function preflightRead(check, operation, sleep) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { return await operation(); }
    catch (error) {
      const code = preflightCode(error);
      const delay = Math.max(attempt * 1500,error?.retryAfterMs || 0);
      // Respect rate limits without leaving a runner waiting indefinitely.
      if (attempt === 3 || !transientPreflight(code) || delay > 10000) throw error;
      console.warn(`::warning::Preflight ${check}: ${code}; retrying read-only check (${attempt}/3).`);
      await sleep(delay);
    }
  }
}
async function preflightJson(response) {
  if (!response.ok) {
    let retryAfter;
    if (response.status === 429) {
      const header = response.headers?.get?.('retry-after');
      if (/^\d+$/.test(header || '')) retryAfter = Number(header);
      try {
        const body = await response.json();
        if (Number.isSafeInteger(body?.parameters?.retry_after)) retryAfter = Math.max(retryAfter || 0,body.parameters.retry_after);
      } catch { /* An error response body never enters diagnostics. */ }
    }
    throw preflightError(Number.isInteger(response.status) && response.status >= 100 && response.status < 600 ? 'HTTP_' + response.status : 'INVALID_RESPONSE',retryAfter);
  }
  try { return await response.json(); }
  catch (error) {
    if (['TIMEOUT','NETWORK_ERROR'].includes(preflightCode(error))) throw error;
    throw preflightError('INVALID_RESPONSE');
  }
}
async function preflight({fetchFn = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve,ms))} = {}) {
  let check = 'required configuration';
  try {
    for (const name of ['ACCOUNT_EMAIL','REWARDS_PRIVATE_REPO','REWARDS_STATE_TOKEN','PRIVATE_REPO_TOKEN',
      'TELEGRAM_BOT_TOKEN','TELEGRAM_CHAT_ID','TS_PI_IP','TS_OIDC_CLIENT_ID','TS_OIDC_AUDIENCE']) required(name);
    check = 'account authentication format';
    if (!process.env.ACCOUNT_PASSWORD && !process.env.ACCOUNT_TOTP_SECRET) throw preflightError('ACCOUNT_AUTH_MISSING');
    if (process.env.ACCOUNT_TOTP_SECRET && !/^[A-Z2-7]+=*$/.test(process.env.ACCOUNT_TOTP_SECRET.replace(/\s/g,'').toUpperCase())) throw preflightError('TOTP_INVALID');
    if (process.env.REWARDS_PRIVATE_REPO === process.env.REWARDS_SOURCE_REPO) throw preflightError('SAME_REPOSITORY');
    check = 'private state repository read';
    const repository = await preflightRead(check,() => state.api(''),sleep);
    if (repository?.private !== true) throw preflightError('STATE_NOT_PRIVATE');
    check = 'private state branch read';
    await preflightRead(check,() => state.api(`/branches/${privateBranch}`),sleep);
    const ctx = state.reportContext();
    const probe = `/contents/probes/preflight-${ctx.runId}-${ctx.attempt}-${randomUUID()}.json`;
    // Mutating probe requests are not retried blindly after an uncertain response.
    check = 'private state write';
    const written = await state.api(probe,{method:'PUT',body:JSON.stringify({branch:privateBranch,message:'Check private report write access',content:Buffer.from('{"probe":true}').toString('base64')})});
    check = 'private state probe cleanup';
    await state.api(probe,{method:'DELETE',body:JSON.stringify({branch:privateBranch,sha:written.content.sha,message:'Remove report preflight probe'})});
    console.log('Private state access verified: repository privacy, branch read, write and probe cleanup.');
    check = 'private source repository access';
    required('REWARDS_SOURCE_REPO');
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(process.env.REWARDS_SOURCE_REPO)) throw preflightError('SOURCE_REPOSITORY_INVALID');
    const source = await preflightRead(check,async() => preflightJson(await fetchFn(`https://api.github.com/repos/${process.env.REWARDS_SOURCE_REPO}`,{headers:{Authorization:`Bearer ${process.env.PRIVATE_REPO_TOKEN}`,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(20000)})),sleep);
    if (source?.private !== true) throw preflightError('SOURCE_NOT_PRIVATE');
    for (const method of ['getMe','getChat']) {
      check = `Telegram ${method}`;
      await preflightRead(check,async() => {
        const body = await preflightJson(await fetchFn(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`,{
          method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(method === 'getChat' ? {chat_id:process.env.TELEGRAM_CHAT_ID} : {}),signal:AbortSignal.timeout(20000)}));
        if (body?.ok !== true) throw preflightError(Number.isInteger(body?.error_code) && body.error_code >= 400 && body.error_code < 600 ? 'HTTP_' + body.error_code : 'API_REJECTED',body?.parameters?.retry_after);
      },sleep);
      console.log(`Preflight Telegram ${method} passed.`);
    }
    console.log('Preflight passed; private storage, source and Telegram access verified.');
  } catch (error) {
    const message = `Preflight failed during ${check}: ${preflightCode(error)}.`;
    // Only fixed stage names and allowlisted codes reach public logs or callers.
    console.error('::error::' + message);
    throw new Error(message);
  }
}
function expiredLogPaths(tree, now = new Date(), keepDays = 3) {
  if (tree.truncated) throw new Error('Incomplete private tree; cleanup refused');
  const vnToday = new Date(now.getTime()+7*3600000).toISOString().slice(0,10);
  const cutoff = new Date(Date.parse(vnToday+'T00:00:00Z')-(keepDays-1)*86400000).toISOString().slice(0,10);
  return tree.tree.filter(entry => {
    const match = /^(logs|diagnostics|setup-logs)\/(\d{4}-\d{2}-\d{2})\/.+\.log$/.exec(entry.path);
    return entry.type === 'blob' && match && match[2] < cutoff;
  }).map(entry=>entry.path);
}
async function cleanup() {
  await state.requirePrivateReports();
  const ref = await state.api(`/git/ref/heads/${privateBranch}`);
  const commit = await state.api(`/git/commits/${ref.object.sha}`);
  const tree = await state.api(`/git/trees/${commit.tree.sha}?recursive=1`);
  const expired = expiredLogPaths(tree);
  if (!expired.length) { console.log('Private log retention checked; no expired logs.'); return; }
  const updatedTree = await state.api('/git/trees',{method:'POST',body:JSON.stringify({base_tree:commit.tree.sha,
    tree:expired.map(p=>({path:p,mode:'100644',type:'blob',sha:null}))})});
  const updatedCommit = await state.api('/git/commits',{method:'POST',body:JSON.stringify({message:'Expire private logs after three Vietnam calendar days',tree:updatedTree.sha,parents:[ref.object.sha]})});
  await state.api(`/git/refs/heads/${privateBranch}`,{method:'PATCH',body:JSON.stringify({sha:updatedCommit.sha,force:false})});
  console.log(`Private retention completed: ${expired.length} expired log files removed from current branch.`);
}
async function resendPending(send) {
  await state.requirePrivateReports();
  const tree = await state.api(`/git/trees/${privateBranch}?recursive=1`);
  if (tree.truncated) throw new Error('Incomplete notification tree');
  const today = new Date(Date.now()+7*3600000).toISOString().slice(0,10);
  const cutoff = new Date(Date.parse(today+'T00:00:00Z')-2*86400000).toISOString().slice(0,10);
  let failed = false;
  for (const entry of tree.tree) {
    const match = /^notifications\/(\d{4}-\d{2}-\d{2})\/run-\d+-attempt-\d+\/(account-[1-6]|summary)\.json$/.exec(entry.path);
    if (entry.type !== 'blob' || !match || match[1] < cutoff || match[1] > today) continue;
    try { await deliverRoute('/contents/'+entry.path,send); }
    catch { failed = true; console.error('A private notification could not be delivered; bot was not run.'); }
  }
  if (failed) throw new Error('Report-only delivery needs attention');
  console.log('Report-only recovery completed; no earning tasks were launched.');
}
async function quietBuild(env = process.env, commands) {
  const id = Number(env.ACCOUNT_SLOT);
  if (![1,2,3,4,5,6].includes(id) || !env.RUNNER_TEMP || !env.BOT_DIR) throw new Error('Invalid build context');
  const folder = path.join(env.RUNNER_TEMP,'rewards-private');
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const file = path.join(folder,`setup-account-${id}.log`);
  fs.writeFileSync(file,'',{mode:0o600});
  const redact = require('./rewards-runner.cjs').redactLog;
  const packagePath=path.join(env.BOT_DIR,'package.json');
  const v5 = fs.existsSync(packagePath) && /^5\./.test(JSON.parse(fs.readFileSync(packagePath,'utf8')).version);
  if (v5 && !commands) {
    require('./rewards-totp-freshness.cjs').patch(env.BOT_DIR);
    require('./rewards-bootstrap-retry.cjs').patch(env.BOT_DIR);
  }
  let bytes = 0;
  for (const [label, command, args] of commands || [
    ['Dependencies','npm',['ci','--include=dev']],
    ['Browser','npx',['--no-install','patchright','install','--with-deps','chromium']],
    ['Build','npm',['run','build']],
    ...(v5 ? [['v5 compatibility tests','node',['--test','scripts/main/automationCompatibility.test.cjs']]] : [
      ...(['app-test','app-auth-probe'].includes(env.RUN_MODE) ? [['App verification tests','node',['--test','scripts/main/appAuth.test.cjs']]] : []),
      ...(env.RUN_MODE === 'diagnostic' ? [['Authentication tests','npm',['run','test:auth']]] : [])])
  ]) {
    const child = spawn(command,args,{cwd:env.BOT_DIR,env,stdio:['ignore','pipe','pipe']});
    for (const stream of [child.stdout,child.stderr]) {
      require('node:readline').createInterface({input:stream}).on('line',line=>{
        const safe = redact(line,env)+'\n';
        if (bytes + Buffer.byteLength(safe) <= 900*1024) {fs.appendFileSync(file,safe);bytes+=Buffer.byteLength(safe);}
      });
    }
    const code = await new Promise(resolve=>{child.once('error',()=>resolve(-1));child.once('close',resolve);});
    if (code !== 0) {console.error(`${label}: failed; detailed setup log remains private.`);throw new Error('Private setup failed');}
    console.log(`${label}: passed.`);
  }
  if (!commands && !fs.existsSync(path.join(env.BOT_DIR,'dist/index.js'))) throw new Error('Build output unavailable');
}
module.exports = {preflight,enqueue,deliver,deliverRoute,cleanup,expiredLogPaths,resendPending,quietBuild};
if (require.main === module) {
  const command = process.argv[2];
  const operation = {preflight,cleanup,build:quietBuild}[command];
  if (!operation) process.exitCode=1;
  else operation().catch(()=>{console.error('Automation operation failed; sensitive details suppressed.');process.exitCode=1;});
}

