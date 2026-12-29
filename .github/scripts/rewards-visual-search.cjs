'use strict';
// Bounded, allowlisted reporting only. This field never authorizes or reopens a claim.
const statuses=['not_run','unknown','complete','incomplete','unavailable','failed','disabled'];
const reasons=['not-observed','attempted','day-verified','already-complete','snapshot-open','registration-unconfirmed','not-available','activity-failed','not-started','disabled','activation-missing','activation-uncertain'];
const metric=x=>Number.isSafeInteger(x)&&x>=0&&x<=100000?x:null;
function normalize(value) {
  return {status:statuses.includes(value?.status)?value.status:'unknown',
    attempted:value?.attempted===true,points:metric(value?.points),
    reason:reasons.includes(value?.reason)?value.reason:'not-observed'};
}
function initial(){return {status:'not_run',attempted:false,points:null,reason:'not-observed'};}
function activity(previous,data,platform) {
  const old=normalize(previous);
  if(data?.activity!=='visual-search'||String(platform).toLowerCase()!=='desktop')return old;
  const complete=data.status==='confirmed'&&data.reason==='day-registration-verified'||
    data.status==='skipped'&&data.reason==='already-complete';
  const points=data.pointsKnown===true?metric(data.pointsGained):null;
  if(complete) return {status:'complete',attempted:old.attempted||data.status==='confirmed',
    points:points===null?(old.status==='complete'?old.points:null):Math.max(old.status==='complete'?old.points||0:0,points),
    reason:data.status==='skipped'?'already-complete':'day-verified'};
  if(old.status==='complete')return old;
  if(data.status==='failed')return {status:'failed',attempted:true,points:null,reason:'activity-failed'};
  if(data.status==='unavailable')return {status:'unavailable',attempted:old.attempted,points:null,reason:'not-available'};
  // These outcomes occur before the daily search. Preserve any earlier attempt.
  if(data.status==='unconfirmed' && !old.attempted &&
    ['activation-data-unavailable','activation-metadata-missing'].includes(data.reason)){
    const uncertain=data.activation?.attempted===true || old.reason==='activation-uncertain';
    return {status:'unknown',attempted:false,points:null,
      reason:uncertain?'activation-uncertain':'activation-missing'};
  }
  if(data.status==='unconfirmed')return {status:'unknown',attempted:old.attempted||data.reason!=='earn-pass-incomplete',
    points:null,reason:data.reason==='earn-pass-incomplete'?'not-started':'registration-unconfirmed'};
  return old;
}
function snapshot(previous,streak,ts) {
  const old=normalize(previous);
  if(!/^visual.?search$/i.test(String(streak?.partner||''))||
    !Number.isFinite(Date.parse(ts))||!Number.isFinite(Date.parse(streak.resetAt))||Date.parse(streak.resetAt)<=Date.parse(ts))return old;
  if(streak.completedToday===true)return {...old,status:'complete',reason:'day-verified'};
  if(old.status==='complete'||old.attempted||['failed','unavailable'].includes(old.status))return old;
  if(streak.isEnabled===true&&streak.completedToday===false)return {...old,status:'incomplete',reason:'snapshot-open'};
  return old;
}
function start(previous) {
  const old=normalize(previous);
  return old.status==='complete'?old:{...old,status:'unknown',attempted:true,reason:'attempted'};
}
function line(value) {
  const v=normalize(value);
  const prefix='🔥 <b>Visual Search:</b> ';
  if(v.status==='unknown' && !v.attempted){
    if(v.reason==='activation-missing')return prefix+'⏸️ Chưa chạy — thiếu dữ liệu kích hoạt';
    if(v.reason==='activation-uncertain')return prefix+'❔ Chưa xác minh được việc kích hoạt';
  }
  const labels={not_run:'⏸️ Chưa ghi nhận thực thi',unknown:v.attempted?'⚠️ Đã thử · Chưa xác minh hoàn thành':'❔ Chưa có dữ liệu xác minh riêng',
    complete:'✅ Đã xác minh hoàn thành',incomplete:'⚠️ Chưa hoàn thành',unavailable:'➖ Không khả dụng',
    failed:'❌ Thực thi gặp lỗi',disabled:'⏸️ Không được yêu cầu trong chế độ này'};
  return prefix+labels[v.status]+
    (v.status==='complete'&&v.points!==null?' · +'+v.points+' điểm xác minh trong lượt':'');
}
module.exports={normalize,initial,activity,snapshot,start,line};
