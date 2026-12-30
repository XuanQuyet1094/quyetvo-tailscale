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
  return dashboardFailure(entry, text, date, slot, false);
}

function dashboardFailure(entry, text, date, slot, dualFetch) {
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
  const resolvedWait = (e, index) => dualFetch && e.level === 'warn' && e.title === 'LOGIN' &&
    e.message === 'Unknown state at login.live.com/ppsecure/post.srf, waiting' &&
    events.slice(index + 1, end).some(x => x.platform === e.platform &&
      x.title === 'LOGIN' && x.message === 'Successfully logged in');
  if (events.some((e, index) => ['warn','error'].includes(e.level) && !resolvedWait(e, index) &&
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
        latest.set(match[1], match[3] || (/error=In-page fetch failed for .*Failed to fetch/.test(e.message) ? 'fetch' : 'other'));
    }
    if (dualFetch) {
      return latest.get('/earn') === 'fetch' && latest.get('/dashboard') === 'fetch';
    }
    // A partial outage is sufficient only with successful login on that platform,
    // an explicit 503 and the exact terminal bootstrap failure; missing DOM alone is not.
    return [...latest.values()].includes('503');
  });
}
// Only for the next daily slot; the persisted attempts remain immutable.
async function reviewWait(state, ctx, mode, readLog) {
  const e = state[mode], d = e?.diagnostic;
  const valid = x => /^\d+$/.test(x?.runId || '') && /^\d+$/.test(x?.runAttempt || '');
  if (state.schema !== 1 || state.date !== ctx.date || state.accountId !== ctx.slot ||
      state[ctx.mode] || !valid(e) || e.status !== 'failed' || e.errorCode !== 'AUTH_REQUIRED' ||
      d?.stage !== 'LOGIN' || d.loginState !== '2FA_TOTP' ||
      !Array.isArray(d.errors) || d.errors.length !== 1 || d.errors[0] !== 'TOTP_NOT_ADVANCED') return false;
  const log = await readLog(e);
  const conflict = /TOTP_(?:PROVIDER_REJECTED|REJECTED|UNCONFIRMED_ALERT|SECRET_INVALID|UNKNOWN_ERROR|SUBMIT_FAILED|SUBMIT_TIMEOUT)|ACCOUNT_LOCKED|BOT_WARNING|serviceAbuse|Fraud_UserWarning|invalid password|Microsoft login error|RECOVERY_EMAIL_REQUIRED/i;
  if (!log || conflict.test(log)) return false;
  const events = readEvents(e, log, ctx.date, ctx.slot);
  const reason = 'TOTP challenge did not advance after submitting the code';
  const end = events.findLastIndex(x => x.data?.kind === 'account');
  const errors = events.slice(0,end).filter(x => x.title === 'LOGIN-TOTP' && x.level === 'error');
  if (end < 0 || events[end].data.status !== 'failed' || !events[end].data.reason?.includes(reason) ||
      errors.length !== 1 || !errors[0].message?.includes(reason) ||
      events.some(x => x.level === 'error' && !x.message?.includes(reason))) return false;
  const label = /TOTP_(?:WAIT_TIMEOUT|BROWSER_ERROR)\b/;
  if (label.test(errors[0].message) && label.test(events[end].data.reason)) return true;
  // The old generic message alone cannot distinguish a refusal from a timeout.
  const proof = state.test;
  if (!valid(proof) || proof.runId === e.runId || proof.status !== 'completed' || proof.errorCode ||
      proof.diagnostic?.loginState !== 'LOGGED_IN' || proof.diagnostic.errors?.length ||
      !(Date.parse(proof.startedAt) > Date.parse(e.finishedAt))) return false;
  const later = await readLog(proof);
  if (!later || conflict.test(later)) return false;
  const verified = readEvents(proof, later, ctx.date, ctx.slot);
  const last = verified.findLastIndex(x => x.data?.kind === 'account');
  return last > 0 && verified[last].data.status === 'completed' &&
    verified.slice(0,last).some(x => x.title === 'LOGIN' && x.message === 'Successfully logged in' &&
      Date.parse(x.ts) >= Date.parse(proof.startedAt) && Date.parse(x.ts) <= Date.parse(verified[last].ts));
}
async function selectionView(state, ctx, readLog) {
  if (!['retry','reconcile'].includes(ctx.mode)) return state;
  let view = state;
  for (const mode of ['morning','retry','reconcile']) {
    const entry = state[mode];
    if ((mode === 'morning' || (mode === 'retry' && ctx.mode === 'reconcile')) &&
        await reviewWait(state, ctx, mode, readLog)) {
      view = {...view, [mode]: {...entry, errorCode:'LOGIN_TRANSIENT_ERROR', retryable:true,
        diagnostic:{...entry.diagnostic, errors:['LOGIN_TRANSIENT_ERROR']}}};
      continue;
    }
    if (entry?.status !== 'failed' || !['AUTH_REQUIRED','DASHBOARD_UNAVAILABLE'].includes(entry.errorCode) ||
        (!entry.diagnostic?.errors?.includes('TIMEOUT') && entry.diagnostic?.loginState !== 'LOGGED_IN') ||
        !/^\d+$/.test(entry.runId || '') || !/^\d+$/.test(entry.runAttempt || '')) continue;
    const log = await readLog(entry);
    const code = confirmedFormTimeout(entry, log, ctx.date, ctx.slot) ? 'LOGIN_TRANSIENT_ERROR' :
      confirmedDashboard503(entry, log, ctx.date, ctx.slot) ? 'HTTP_503' :
      dashboardFailure(entry, log, ctx.date, ctx.slot, true) ? 'LOGIN_TRANSIENT_ERROR' : null;
    if (code) view = {...view, [mode]: {...entry, errorCode:code, retryable:true}};
  }
  return view;
}
module.exports = {confirmedFormTimeout, confirmedDashboard503, selectionView};

