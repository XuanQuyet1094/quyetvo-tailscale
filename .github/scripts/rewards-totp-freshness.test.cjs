'use strict';

const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {patch,helper}=require('./rewards-totp-freshness.cjs');
test('TOTP boundary waits use the next period and never generate or log a code',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'totp-fresh-'));
 try{
 const p=path.join(dir,'TotpFreshness.ts');fs.writeFileSync(p,helper);
 const {waitForFreshTotp}=require(p);
 for(const remaining of [1000,4000,4999,5000,15000,30000]){
 let clock=30000-remaining,calls=[];
 await waitForFreshTotp(async ms=>{calls.push(ms);clock+=ms;},()=>clock);
 assert.deepEqual(calls,remaining<5000?[remaining+100]:[]);
 assert.ok(30000-clock%30000>=5000);
 }
 let calls=0;
 await assert.rejects(waitForFreshTotp(async()=>{calls++;},()=>29999),/freshness window/);
 assert.equal(calls,1);
 await assert.rejects(waitForFreshTotp(async()=>{throw Error('aborted');},()=>29999),/aborted/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('patch is idempotent and fails closed on an unknown implementation',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'totp-patch-'));
 try{
 const dir=path.join(root,'src/browser/auth/methods');fs.mkdirSync(dir,{recursive:true});
 const p=path.join(dir,'Totp2FALogin.ts');
 fs.writeFileSync(p,'                const code = this.generateTotpCode(totpSecret)\n');
 patch(root);const once=fs.readFileSync(p,'utf8');patch(root);assert.equal(fs.readFileSync(p,'utf8'),once);
 assert.equal((once.match(/await waitForFreshTotp/g)||[]).length,1);
 fs.writeFileSync(p,'changed implementation');assert.throws(()=>patch(root),/Unsupported/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('invalid TOTP setup keys fail before any boundary wait, at every clock phase',async(t)=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'totp-order-'));
 try{
 const dir=path.join(root,'src/browser/auth/methods');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,'Totp2FALogin.ts');
 fs.writeFileSync(file,'                const code = this.generateTotpCode(totpSecret)\n');
 patch(root);
 const body=fs.readFileSync(file,'utf8').split('\n').filter(line=>!line.startsWith('import ')).join('\n');
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
 const run=new AsyncFunction('totpSecret','waitForFreshTotp',body+'\nreturn code;');
 const helperFile=path.join(dir,'TotpFreshness.ts'),{waitForFreshTotp}=require(helperFile);
 for(const now of [0,25001,29999]){
 t.mock.method(Date,'now',()=>now);
 await assert.rejects(run.call({generateTotpCode(){assert.fail('invalid key reached generator');}},'123456',waitForFreshTotp),/Base32 setup key/);
 t.mock.restoreAll();
 }
 let clock=29999,waits=[];
 t.mock.method(Date,'now',()=>clock);
 const code=await run.call({bot:{utils:{wait:async ms=>{waits.push(ms);clock+=ms;}}},generateTotpCode(){assert.ok(clock%30000<25000);return 'test-code';}},'JBSWY3DPEHPK3PXP',waitForFreshTotp);
 assert.equal(code,'test-code');assert.deepEqual(waits,[101]);
 const legacy="import { waitForFreshTotp } from './TotpFreshness'\n                await waitForFreshTotp(ms => this.bot.utils.wait(ms))\n                const code = this.generateTotpCode(totpSecret)\n";
 fs.writeFileSync(file,legacy);patch(root);const migrated=fs.readFileSync(file,'utf8');patch(root);assert.equal(fs.readFileSync(file,'utf8'),migrated);
 assert.equal((migrated.match(/await waitForFreshTotp/g)||[]).length,1);
 }finally{t.mock.restoreAll();fs.rmSync(root,{recursive:true,force:true});}
});
