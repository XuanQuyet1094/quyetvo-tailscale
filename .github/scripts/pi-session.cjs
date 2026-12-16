'use strict';
const {execFileSync} = require('node:child_process');
const {isIP} = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

function splitReport(message, limit = 3800) {
  if (!message || limit < 50) throw new Error('Invalid message');
  const parts = [];
  let part = '';
  for (const line of message.split('\n')) {
    if (line.length > limit - 30) throw new Error('Report line too long');
    if (part && part.length + line.length + 1 > limit - 30) {
      parts.push(part);
      part = '';
    }
    part += (part ? '\n' : '') + line;
  }
  if (part) parts.push(part);
  return parts.map((p, i) => parts.length === 1 ? p : `Phần ${i + 1}/${parts.length}\n${p}`);
}

const resultFile = path.join(process.env.RUNNER_TEMP || '/tmp', 'pi-session-result.json');
function command(args, timeout = 15000) {
  return execFileSync(args[0], args.slice(1), {encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe']});
}
const READINESS_ATTEMPTS = 3;
const READINESS_DELAY_MS = 5000;
function probeError(stage, kind) {
  const error = new Error('Pi network check failed at ' + stage + (kind ? ' [' + kind + ']' : '') + '; connection details withheld.');
  error.probeStage = stage;
  if (kind === 'NETWORK_TIMEOUT' || kind === 'PROCESS_TIMEOUT') error.code = 'NETWORK_TIMEOUT';
  return error;
}
// Never forward the child process error, stderr, command, or response body.
function curlFailure(error) {
  if (error?.code === 'ETIMEDOUT') return 'PROCESS_TIMEOUT';
  switch (error?.status) {
    case 6: return 'DNS_ERROR';
    case 7: return 'CONNECT_ERROR';
    case 22: return 'HTTP_ERROR';
    case 28: return 'NETWORK_TIMEOUT';
    case 35: case 60: return 'TLS_ERROR';
    default: return 'UNKNOWN_NETWORK_ERROR';
  }
}
function runProbe(run, stage, args, timeout) {
  try { return run(args, timeout); } catch (error) {
    const kind = args[0] === 'curl' ? curlFailure(error) :
      error?.code === 'ETIMEDOUT' ? 'PROCESS_TIMEOUT' : undefined;
    throw probeError(stage, kind);
  }
}
function jsonProbe(run, stage, args) {
  const text = runProbe(run, stage, args);
  try { return JSON.parse(text); } catch { throw probeError(stage); }
}
function targetAddress(env) {
  const ip = env.TS_PI_IP;
  const octets = (ip || '').split('.').map(Number);
  if (isIP(ip) !== 4 || octets[0] !== 100 || octets[1] < 64 || octets[1] > 127) throw probeError('pi-address-configuration');
  return ip;
}
async function waitForReadiness(probe, {sleep, warn, retrySession}, label) {
  for (let attempt = 1; attempt <= READINESS_ATTEMPTS; attempt++) {
    try { return probe(); } catch (error) {
      // An actual timeout belongs to the single session retry, not the readiness loop.
      if (retrySession && error.code === 'NETWORK_TIMEOUT') throw error;
      const stage = error.probeStage || 'readiness';
      if (attempt === READINESS_ATTEMPTS)
        throw new Error('Pi ' + label + ' failed after ' + attempt + ' attempts (stage: ' + stage + '); connection details withheld.');
      warn('Pi ' + label + ' attempt ' + attempt + '/' + READINESS_ATTEMPTS + ' failed at ' + stage + '; retrying in 5 seconds.');
      await sleep(READINESS_DELAY_MS);
    }
  }
}
async function probeSession(keepExitNode, options = {}) {
  const env = options.env || process.env;
  const run = options.run || command;
  const warn = options.warn || console.warn;
  const info = options.info || console.log;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const ip = targetAddress(env);
  let original;
  if (keepExitNode) {
    const baseline = runProbe(run, 'runner-baseline-https', ['curl', '-4', '--fail', '--silent', '--show-error', '--max-time', '20', 'https://www.cloudflare.com/cdn-cgi/trace'], 25000);
    original = /^ip=(.+)$/m.exec(baseline)?.[1];
    if (isIP(original) !== 4) throw probeError('runner-baseline-ipv4');
  }
  const peer = await waitForReadiness(() => {
    const status = jsonProbe(run, 'tailnet-status', ['tailscale', 'status', '--json']);
    if (status.BackendState !== 'Running') throw probeError('tailnet-running');
    const candidate = Object.values(status.Peer || {}).find(p => (p.TailscaleIPs || []).includes(ip));
    if (!candidate?.Online) throw probeError('pi-peer-online');
    if (!candidate.ExitNodeOption) throw probeError('pi-exit-node-approved');
    if (!candidate.ID) throw probeError('pi-peer-identity');
    runProbe(run, 'pi-peer-ping', ['tailscale', 'ping', '--c=2', '--timeout=5s', '--until-direct=false', ip]);
    return candidate;
  }, {sleep, warn, retrySession: keepExitNode}, 'readiness');
  let failure;
  try {
    const setArgs = ['sudo', 'tailscale', 'set'];
    if (keepExitNode) setArgs.push('--accept-routes=false');
    runProbe(run, 'exit-node-selection', [...setArgs, '--exit-node=' + ip, '--exit-node-allow-lan-access=false']);
    await waitForReadiness(() => {
      const active = jsonProbe(run, 'exit-node-status', ['tailscale', 'status', '--json']).ExitNodeStatus;
      if (!active?.Online || active.ID !== peer.ID) throw probeError('selected-exit-node-identity');
      const routes = jsonProbe(run, 'internet-route', ['ip', '-j', 'route', 'get', '1.1.1.1']);
      if (!Array.isArray(routes) || !routes.some(r => r.dev === 'tailscale0')) throw probeError('internet-route-tailscale0');
    }, {sleep, warn, retrySession: keepExitNode}, 'route readiness');
    if (keepExitNode) {
      const trace = runProbe(run, 'pi-egress-https', ['curl', '-4', '--fail', '--silent', '--show-error', '--max-time', '25', 'https://www.cloudflare.com/cdn-cgi/trace'], 30000);
      const egress = /^ip=(.+)$/m.exec(trace)?.[1];
      if (isIP(egress) !== 4) throw probeError('pi-egress-ipv4');
      if (egress === original) throw probeError('pi-egress-ipv4-change');
      if (!/^loc=VN$/m.test(trace)) throw probeError('pi-egress-country-vn');
      for (const [stage, url] of [['rewards-https', 'https://rewards.bing.com/'], ['bing-https', 'https://www.bing.com/']])
        runProbe(run, stage, ['curl', '-4', '--fail', '--silent', '--show-error', '--location', '--connect-timeout', '15', '--max-time', '45', url, '--output', '/dev/null'], 50000);
    } else {
      runProbe(run, 'public-https', ['curl', '-4', '--fail', '--silent', '--show-error', '--connect-timeout', '8', '--max-time', '20', 'https://example.com/', '--output', '/dev/null'], 25000);
      try {
        (options.writeResult || (result => fs.writeFileSync(resultFile, JSON.stringify(result), {mode: 0o600})))({ok: true, checkedAt: new Date().toISOString()});
      } catch { throw probeError('local-result-save'); }
    }
  } catch (error) {
    failure = error;
  } finally {
    if (!keepExitNode || failure) {
      try { runProbe(run, 'runner-route-restore', ['sudo', 'tailscale', 'set', '--exit-node=']); }
      catch (error) {
        if (failure) warn(failure.message);
        // Never take a fresh baseline on a route that may still use the Pi.
        failure = error;
      }
    }
  }
  if (failure) throw failure;
  info(keepExitNode ? 'Pi egress verified: tailnet route, changed IPv4, Vietnam location and Rewards HTTPS; IP withheld' : 'Pi session: route, exit node and HTTPS PASS');
}
async function check(options) { return probeSession(false, options); }
// The worker reserves its daily attempt only after this check succeeds.
async function enter(options = {}) {
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const now = options.now || (() => performance.now());
  const run = options.run || command;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const deadline = now() + 120000;
    const boundedRun = (args, timeout = 15000) => {
      // Cleanup must still run if the attempt has exhausted its time budget.
      if (args.includes('--exit-node=')) return run(args, timeout);
      const remaining = Math.floor(deadline - now());
      if (remaining <= 0) throw Object.assign(new Error('Probe deadline'), {code: 'ETIMEDOUT'});
      return run(args, Math.min(timeout, remaining));
    };
    try {
      return await probeSession(true, {...options, run: boundedRun});
    } catch (error) {
      if (error.code !== 'NETWORK_TIMEOUT' || error.probeStage === 'runner-route-restore') throw error;
      if (attempt === 2) {
        if (!error.message.includes('NETWORK_TIMEOUT')) error.message = 'NETWORK_TIMEOUT: ' + error.message;
        throw error;
      }
      (options.warn || console.warn)('Pi network timeout at ' + error.probeStage + '. Retrying once in 15 seconds.');
      await sleep(15000);
    }
  }
}
function leave() {
  runProbe(command, 'runner-route-restore', ['sudo', 'tailscale', 'set', '--exit-node=']);
}
async function report() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token && !chat) { console.log('Telegram is not configured; report skipped'); return; }
  if (!token || !chat) throw new Error('Incomplete Telegram configuration');
  const {MORNING, RETRY, RECONCILE, RECONCILE_BACKUP} = require('./rewards-schedule.cjs');
  const schedule = {[MORNING]: 'sáng', [RETRY]: 'trưa', [RECONCILE]: 'tối', [RECONCILE_BACKUP]: 'tối'};
  const session = schedule[process.env.EVENT_SCHEDULE] || 'thủ công';
  let result;
  try { result = JSON.parse(fs.readFileSync(resultFile, 'utf8')); } catch { result = {ok: false}; }
  const ok = result.ok && process.env.CHECK_STATUS === 'success';
  const day = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
  const message = `Pi network · Phiên ${session} · ${day}\n${ok ? '✅ Exit node, route và HTTPS: đạt' : '⚠️ Kiểm tra mạng chưa đạt hoặc chưa chạy'}\n${process.env.RUN_URL || ''}`;
  for (const part of splitReport(message)) {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({chat_id: chat, text: part}), signal: AbortSignal.timeout(12000)});
    if (!response.ok || !(await response.json()).ok) throw new Error('Telegram delivery failed');
  }
  console.log('One session report delivered as text');
}
if (require.main === module) {
  const task = process.argv[2];
  Promise.resolve().then(() => task === 'check' ? check() : task === 'enter' ? enter() : task === 'leave' ? leave() : task === 'report' ? report() : Promise.reject(new Error('Unknown task')))
    .catch(e => {console.error(e.message); process.exitCode = 1;});
}
module.exports = {splitReport, check, enter};
