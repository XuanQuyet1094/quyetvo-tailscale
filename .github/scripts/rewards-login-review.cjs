'use strict';
// Read-only selection correction for the initial v5 adapter. Never delete/reopen claims.
function confirmedFormTimeout(entry, text, date, slot) {
  if (entry?.status !== 'failed' || entry.errorCode !== 'AUTH_REQUIRED' ||
      !/^\d+$/.test(entry.runId || '') || !/^\d+$/.test(entry.runAttempt || '') ||
      !entry.diagnostic?.errors?.includes('TIMEOUT') ||
      entry.diagnostic.errors.some(x => !['TIMEOUT','UNCLASSIFIED_ERROR'].includes(x))) return false;
  const events = readEvents(entry, text, date, slot);
  const end = events.findLast(e => e.data?.kind === 'account');
  if (end?.data?.status !== 'failed' || end.data.reason !== 'Login failed or aborted at state: EMAIL_INPUT') return false;
  if (events.some(e => e.level === 'error' && /Microsoft login error|TOTP|OTP|authenticator|ACCOUNT_LOCKED|serviceAbuse/i.test(e.message || ''))) return false;
  return events.some(e => e.level === 'error' && e.title === 'LOGIN-ENTER-EMAIL' &&
    /Timeout \d+ms exceeded/.test(e.message || '') && /locator\.(?:fill|waitFor)|detached from the DOM/.test(e.message || ''));
}
function readEvents(entry, text, date, slot) {
  return String(text).split('\n').flatMap(line => {
    const marker = '__REWARDS_EVENT__ ', at = line.indexOf(marker);
    if (at < 0 || line.length > 262144) return [];
    try {
      const e = JSON.parse(line.slice(at + marker.length));
      return e.version === 2 && e.runId === `${date}:${slot}:${entry.runId}` &&
        Number.isFinite(Date.parse(e.ts)) && new Date(Date.parse(e.ts) + 7*3600000).toISOString().slice(0,10) === date ? [e] : [];
    } catch { return []; }
  });
}
function confirmedDashboard503(entry, text, date, slot) {
  const errors = entry?.diagnostic?.errors;
  if (entry?.status !== 'failed' || !['AUTH_REQUIRED','DASHBOARD_UNAVAILABLE'].includes(entry.errorCode) ||
      !/^\d+$/.test(entry.runId || '') || !/^\d+$/.test(entry.runAttempt || '') ||
      entry.diagnostic?.loginState !== 'LOGGED_IN' ||
      !Array.isArray(errors) || errors.some(x => x !== 'UNCLASSIFIED_ERROR')) return false;
  const events = readEvents(entry, text, date, slot);
  const end = events.findLastIndex(e => e.data?.kind === 'account');
  if (events[end]?.data?.status !== 'failed' ||
      events[end].data.reason !== 'Failed to acquire rewards context: Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting') return false;
  // Reject conflicting proof even when a service reports it as a warning.
  if (events.some(e => ['warn','error'].includes(e.level) &&
      /Microsoft login error|TOTP|OTP|authenticator|ACCOUNT_LOCKED|AUTH_REQUIRED|AUTH_METHOD_UNAVAILABLE|RECOVERY_EMAIL_REQUIRED|recovery email|serviceAbuse|Fraud_UserWarning|invalid password|(?:status(?:=| code | )|HTTP[_ ])40[13]|Could not verify Bing session|Unknown state at login\.|navigated away from the target origin/i.test(e.message || ''))) return false;
  return ['MOBILE','DESKTOP'].some(platform => {
    const same = events.slice(0, end).filter(e => e.platform === platform);
    const terminal = same.findLastIndex(e => e.level === 'error' && e.title === 'BOOTSTRAP' &&
      e.message === 'Failed acquiring context | error=Rewards dashboard did not render (no section#dailyset) - likely a login/redirect issue, aborting');
    if (terminal < 0) return false;
    const login = same.slice(0, terminal).findLastIndex(e => e.title === 'LOGIN' && e.message === 'Successfully logged in');
    if (login < 0) return false;
    const latest = new Map();
    const loginAt = Date.parse(same[login].ts);
    for (const e of same.slice(login + 1, terminal)) {
      const match = /^Failed to fetch (\/earn|\/dashboard) HTML \| (status=(\d+)|error=)/.exec(e.message || '');
      if (e.title === 'BOOTSTRAP' && match && Date.parse(e.ts) >= loginAt &&
          Date.parse(e.ts) <= Date.parse(same[terminal].ts) && Date.parse(same[terminal].ts) <= Date.parse(events[end].ts))
        latest.set(match[1], match[3]);
    }
    // A partial outage is sufficient only with successful login on that platform,
    // an explicit 503 and the exact terminal bootstrap failure; missing DOM alone is not.
    return [...latest.values()].includes('503');
  });
}
async function selectionView(state, ctx, readLog) {
  if (!['retry','reconcile'].includes(ctx.mode)) return state;
  let view = state;
  for (const mode of ['morning','retry','reconcile']) {
    const entry = state[mode];
    if (entry?.status !== 'failed' || !['AUTH_REQUIRED','DASHBOARD_UNAVAILABLE'].includes(entry.errorCode) ||
        (!entry.diagnostic?.errors?.includes('TIMEOUT') && entry.diagnostic?.loginState !== 'LOGGED_IN') ||
        !/^\d+$/.test(entry.runId || '') || !/^\d+$/.test(entry.runAttempt || '')) continue;
    const log = await readLog(entry);
    const code = confirmedFormTimeout(entry, log, ctx.date, ctx.slot) ? 'LOGIN_TRANSIENT_ERROR' :
      confirmedDashboard503(entry, log, ctx.date, ctx.slot) ? 'HTTP_503' : null;
    if (code) view = {...view, [mode]: {...entry, errorCode:code, retryable:true}};
  }
  return view;
}
module.exports = {confirmedFormTimeout, confirmedDashboard503, selectionView};

