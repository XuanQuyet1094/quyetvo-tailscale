'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const create = require('./rewards-diagnostics.cjs');
for (const [event, outcome] of Object.entries({wait_timeout:'TOTP_WAIT_TIMEOUT',
  provider_error:'PROVIDER_ERROR_PANEL', browser_error:'BROWSER_ERROR', next_step:'NEXT_STEP',
  unconfirmed_alert:'UNCONFIRMED_ALERT',submit_timeout:'TOTP_SUBMIT_TIMEOUT',unknown_error:'UNKNOWN_ERROR'})) {
  test('private trace: ' + event, () => {
    const d = {errors:[]};
    const diagnose = create(d);
    const emit = (event,elapsedMs) => diagnose('VERIFY_TIMELINE ' + JSON.stringify({
      event,elapsedMs,field:'absent',screen:'unrecognized',sampleAgeMs:100,body:'private-test-token'}));
    emit('click_start',1);
    emit('main_navigation',500);
    emit(event,30001);
    const safe = create.safeVerification({...d.verification,body:'private-test-token'});
    assert.equal(safe.outcome,outcome);
    assert.equal(safe.firstNavigationMs,500);
    assert.equal(safe.screen,event==='wait_timeout'?'UNKNOWN_AUTH_PAGE':undefined);
    assert.doesNotMatch(JSON.stringify([safe,d]),/private-test-token/);
    assert.deepEqual(d.errors,[]);
  });
}
test('invalid, stale and arbitrary observations never become trusted fields', () => {
  const d = {errors:[]};
  const parse = create(d);
  parse('VERIFY_TIMELINE {');
  parse('VERIFY_TIMELINE {"event":"click_start","elapsedMs":0}');
  parse('VERIFY_TIMELINE {"event":"wait_timeout","elapsedMs":30000,"field":"hidden","sampleAgeMs":9000,"screen":"unrecognized"}');
  assert.equal(d.verification.field,'unknown');
  assert.equal(d.verification.screen,undefined);
  assert.equal(create.safeVerification({outcome:'private-test-token'}),null);
});
