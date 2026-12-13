'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {eligibleTest}=require('./rewards-state.cjs');
test('bounded TOTP timeout diagnostics preserve daily claims and fail closed',()=>{
 const state={morning:{status:'failed',errorCode:'AUTH_REQUIRED'},test:{status:'failed',errorCode:'AUTH_REQUIRED'}};
 const copy=JSON.stringify(state), log='TOTP_WAIT_TIMEOUT';
 assert.equal(eligibleTest(state,1,log),true);
 assert.equal(JSON.stringify(state),copy);
 assert.equal(eligibleTest({...state,test:{...state.test,history:[{}]}},1,log),true);
 assert.equal(eligibleTest({...state,test:{...state.test,history:[{},{}]}},1,log),false);
 for(const x of ['running','completed']) assert.equal(eligibleTest({...state,test:{...state.test,status:x}},1,log),false);
 assert.equal(eligibleTest({...state,retry:{status:'running'}},1,log),false);
 for(const slot of [2,3,4,5,6])assert.equal(eligibleTest(state,slot,log),false);
 for(const bad of ['', 'TOTP_PROVIDER_REJECTED','TOTP_UNCONFIRMED_ALERT','ACCOUNT_LOCKED','BOT_WARNING'])
 assert.equal(eligibleTest(state,1,bad?log+' '+bad:bad),false);
 assert.equal(eligibleTest({...state,test:{...state.test,errorCode:'ACCOUNT_LOCKED'}},1,log),false);
});
