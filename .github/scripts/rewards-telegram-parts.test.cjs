'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const state=require('./rewards-state.cjs');
const {deliverRoute}=require('./rewards-operations.cjs');
const {splitReport}=require('./rewards-telegram-parts.cjs');
test('HTML report is split at line boundaries into two bounded messages',()=>{
 const text=Array.from({length:60},(_,i)=>'<b>Tài khoản '+i+'</b> '+ 'nội dung '.repeat(8)).join('\n');
 const parts=splitReport(text);
 assert.equal(parts.length,2);
 assert.ok(parts.every(p=>p.length<4096));
 assert.equal(parts.map(p=>p.slice(p.indexOf('\n')+1)).join('\n'),text);
 assert.deepEqual(splitReport('short'),['short']);
 assert.throws(()=>splitReport('<b>'+'x'.repeat(5000)+'</b>'),/line exceeds/);
});
test('retry resumes part two without resending accepted part one',async(t)=>{
 t.mock.method(state,'api',async(route,options={})=>{
  const key=route.split('?')[0];
  if(options.method==='PUT'){
   const body=JSON.parse(options.body),old=files.get(key);
   assert.equal(body.sha,old?.sha);
   const saved={sha:String(++revision),content:body.content};files.set(key,saved);
   return {content:{sha:saved.sha}};
  }
  return files.get(key)||null;
 });
 const text=Array.from({length:60},()=>'<b>status</b> '+ 'value '.repeat(12)).join('\n');
 const oldChat=process.env.TELEGRAM_CHAT_ID;process.env.TELEGRAM_CHAT_ID='fixture';
 t.after(()=>{if(oldChat===undefined)delete process.env.TELEGRAM_CHAT_ID;else process.env.TELEGRAM_CHAT_ID=oldChat;});
 const route='/contents/notifications/2026-11-30/run-1-attempt-1/summary.json';
 let revision=1;
 const files=new Map([[route,{sha:'1',content:Buffer.from(JSON.stringify({schema:1,text,status:'pending',attempts:0,destination:createHash('sha256').update('fixture').digest('hex')})).toString('base64')}]]);
 let reject=true;const received=[];
 const send=async part=>{
  if(part.includes('Phần 2/')&&reject){reject=false;const e=Error('fixture');e.definitelyNotDelivered=true;throw e;}
  received.push(part);
 };
 await assert.rejects(deliverRoute(route,send));
 assert.equal(received.length,1);
 assert.equal(await deliverRoute(route,send),'sent');
 assert.equal(received.length,2);
 assert.equal(await deliverRoute(route,send),'sent');
 assert.equal(received.length,2);
});
