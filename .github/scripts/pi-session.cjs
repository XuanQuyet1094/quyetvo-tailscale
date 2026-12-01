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
function check() {
  const ip = process.env.TS_PI_IP;
  const octets = (ip || '').split('.').map(Number);
  if (isIP(ip) !== 4 || octets[0] !== 100 || octets[1] < 64 || octets[1] > 127) throw new Error('Invalid Pi tailnet address');
  const status = JSON.parse(command(['tailscale', 'status', '--json']));
  const peer = Object.values(status.Peer || {}).find(p => (p.TailscaleIPs || []).includes(ip));
  if (status.BackendState !== 'Running' || !peer?.Online || !peer.ExitNodeOption) throw new Error('Pi unavailable or exit node not approved');
  command(['tailscale', 'ping', '--c=2', '--timeout=5s', '--until-direct=false', ip]);
  command(['sudo', 'tailscale', 'set', '--exit-node=' + ip, '--exit-node-allow-lan-access=false']);
  try {
    const active = JSON.parse(command(['tailscale', 'status', '--json'])).ExitNodeStatus;
    if (!active?.Online || active.ID !== peer.ID) throw new Error('Pi exit node selection failed');
    const routes = JSON.parse(command(['ip', '-j', 'route', 'get', '1.1.1.1']));
    if (!routes.some(r => r.dev === 'tailscale0')) throw new Error('Internet route does not use tailscale0');
    command(['curl', '-4', '--fail', '--silent', '--show-error', '--connect-timeout', '8', '--max-time', '20', 'https://example.com/', '--output', '/dev/null'], 25000);
    fs.writeFileSync(resultFile, JSON.stringify({ok: true, checkedAt: new Date().toISOString()}), {mode: 0o600});
    console.log('Pi session: route, exit node and HTTPS PASS');
  } finally {
    command(['sudo', 'tailscale', 'set', '--exit-node=']);
  }
}
async function report() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chat = process.env.TELEGRAM_CHAT_ID;
  if (!token && !chat) { console.log('Telegram is not configured; report skipped'); return; }
  if (!token || !chat) throw new Error('Incomplete Telegram configuration');
  const schedule = {'17 18 * * *': 'sáng', '37 4 * * *': 'trưa', '17 8 * * *': 'tối'};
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
  Promise.resolve().then(() => task === 'check' ? check() : task === 'report' ? report() : Promise.reject(new Error('Unknown task')))
    .catch(e => {console.error(e.message); process.exitCode = 1;});
}
module.exports = {splitReport};
