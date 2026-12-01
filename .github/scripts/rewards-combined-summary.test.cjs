'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {combinedSummary}=require('./rewards-combined-summary.cjs');
const {summaryMessage,accountMessage,telegram}=require('./rewards-runner.cjs');
test('combined session report retains six account blocks, unknown results and escaped identity',()=>{
 const jobs={account_1:{outputs:{result:JSON.stringify({accountId:1,date:'2026-11-28',status:'completed',pointsEarned:80,initialBalance:0,finalBalance:80,tasks:{dailySet:'complete'}})}}};
 const text=combinedSummary(jobs,{RUN_MODE:'retry',RUN_DATE:'2026-11-28',ACCOUNT_1_EMAIL:'a<b@example.com'},summaryMessage,accountMessage);
 assert.ok(text.includes('a&lt;b@example.com'));
 assert.ok(text.includes('80'));
 assert.ok(text.includes('trưa'));
 for(let id=1;id<=6;id++)assert.ok(text.includes('Báo cáo tài khoản '+id+'/6'));
 assert.equal((text.match(/Không chạy hoặc chưa có kết quả của lượt này/g)||[]).length,5);
});
test('Telegram sends short messages once and refuses unsplit long input',async()=>{
 let calls=0;
 const fetchFn=async(url,options)=>{calls++;assert.ok(url.endsWith('/sendMessage'));return {ok:true,json:async()=>({ok:true})};};
 await telegram('short',{TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'fixture'},fetchFn);
 assert.equal(calls,1);
 await assert.rejects(telegram('x'.repeat(6000),{TELEGRAM_BOT_TOKEN:'fixture',TELEGRAM_CHAT_ID:'fixture'},fetchFn),/must be split/);
 assert.equal(calls,1);
});
