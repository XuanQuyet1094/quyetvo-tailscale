'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {patch,helper}=require('./rewards-bootstrap-retry.cjs');
test('bootstrap retries HTTP2 navigation once, never retries auth, earning, or persistent failures',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bootstrap-retry-'));
 try{
 const file=path.join(dir,'BootstrapRetry.ts');fs.writeFileSync(file,helper);
 const {bootstrapWithRetry}=require(file);
 const transient=new Error('page.goto: net::ERR_HTTP2_PROTOCOL_ERROR at https://rewards.bing.com/earn');
 let calls=0,waits=[];
 await bootstrapWithRetry(async()=>{if(++calls===1)throw transient;},async ms=>waits.push(ms),()=>{});
 assert.equal(calls,2);assert.deepEqual(waits,[1500]);
 for(const error of [new Error('AUTH_REQUIRED'),new Error('HTTP_403'),new Error('net::ERR_HTTP2_PROTOCOL_ERROR at https://other.example/earn')]){
 calls=0;await assert.rejects(bootstrapWithRetry(async()=>{calls++;throw error;},async()=>assert.fail('unexpected wait'),()=>{}),e=>e===error);assert.equal(calls,1);
 }
 calls=0;await assert.rejects(bootstrapWithRetry(async()=>{calls++;throw transient;},async()=>{},()=>{}),e=>e===transient);assert.equal(calls,2);
 let aborted=false;calls=0;
 await assert.rejects(bootstrapWithRetry(async()=>{calls++;throw transient;},async()=>{aborted=true;},()=>{if(aborted)throw Error('aborted');}),/aborted/);assert.equal(calls,1);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('bootstrap patch is narrow, idempotent, and rejects unfamiliar source',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'bootstrap-patch-'));
 try{
 const dir=path.join(root,'src/browser/auth');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,'LoginSession.ts');fs.writeFileSync(file,'            await this.bot.rewards.bootstrap(page)\n');
 patch(root);const once=fs.readFileSync(file,'utf8');patch(root);assert.equal(fs.readFileSync(file,'utf8'),once);
 fs.writeFileSync(file,'unfamiliar');assert.throws(()=>patch(root),/Unsupported/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
