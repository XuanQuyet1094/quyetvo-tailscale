'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {patch}=require('./rewards-totp-freshness.cjs');
test('patched TOTP validates invalid keys before waiting at every rollover boundary',async(t)=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'totp-order-regression-'));
 try{
 const dir=path.join(root,'src/browser/auth/methods');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,'Totp2FALogin.ts');
 fs.writeFileSync(file,'                const code = this.generateTotpCode(totpSecret)\n');
 patch(root);
 const body=fs.readFileSync(file,'utf8').split('\n').filter(l=>!l.startsWith('import ')).join('\n');
 const run=new (Object.getPrototypeOf(async()=>{}).constructor)('totpSecret','waitForFreshTotp',body+'\nreturn code;');
 const {waitForFreshTotp}=require(path.join(dir,'TotpFreshness.ts'));
 const validate=secret=>{const normalized=secret.replace(/\s+/g,'').toUpperCase();if(!/^[A-Z2-7]+=*$/.test(normalized)||/^\d{6}$/.test(normalized))throw Error('TOTP secret must be a Base32 setup key');return 'synthetic-code';};
 for(const remaining of [1000,4000,5000,15000]){
 let clock=30000-remaining,waits=[];
 t.mock.method(Date,'now',()=>clock);
 for(const invalid of ['123456','!invalid!']){
 await assert.rejects(run.call({generateTotpCode:validate},invalid,waitForFreshTotp),/Base32 setup key/);
 }
 const result=await run.call({generateTotpCode:validate,bot:{utils:{wait:async ms=>{waits.push(ms);clock+=ms;}}}},'JBSWY3DPEHPK3PXP',waitForFreshTotp);
 assert.equal(result,'synthetic-code');
 assert.deepEqual(waits,remaining<5000?[remaining+100]:[]);
 t.mock.restoreAll();
 }
 }finally{t.mock.restoreAll();fs.rmSync(root,{recursive:true,force:true});}
});
