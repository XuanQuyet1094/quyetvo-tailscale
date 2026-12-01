'use strict';
function splitReport(text,limit=3700){
 if(typeof text!=='string'||!text.length)throw new Error('Invalid report text');
 if(text.length<=4096)return [text];
 const chunks=[];let current='';
 for(const line of text.split('\n')){
  if(line.length>limit)throw new Error('Report line exceeds safe Telegram size');
  if(current.length && current.length+1+line.length>limit){chunks.push(current);current=line;}
  else current+=(current.length?'\n':'')+line;
 }
 if(current)chunks.push(current);
 return chunks.map((chunk,i)=>'🏆 MICROSOFT REWARDS · Phần '+(i+1)+'/'+chunks.length+'\n'+chunk);
}
module.exports={splitReport};
