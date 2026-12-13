'use strict';
const $=id=>document.getElementById(id);
const KEY='wifi-check-v1';
const localDateTime=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'});
const DOWNLOAD_BYTES=512*1024, MIN_DOWNLOAD_SAMPLES=3;
let records=[];
try { const data=JSON.parse(localStorage.getItem(KEY)||'[]'); if(Array.isArray(data)) records=data.filter(x=>x&&typeof x.room==='string'&&typeof x.stage==='string'&&Number.isFinite(x.at)&&Number.isFinite(x.loss)&&x.wan&&typeof x.wan==='object').slice(-80); } catch {}
let storageOK=true;
function save(){try{localStorage.setItem(KEY,JSON.stringify(records));}catch{storageOK=false;}}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function pct(xs,p){if(!xs.length)return null;const a=[...xs].sort((a,b)=>a-b);return a[Math.max(0,Math.ceil(p*a.length)-1)];}
function median(xs){
 if(!xs.length)return null;
 const a=[...xs].sort((x,y)=>x-y), mid=Math.floor(a.length/2);
 return a.length%2?a[mid]:(a[mid-1]+a[mid])/2;
}
async function request(path,expectedStatus,body=false){
 const stop=new AbortController(), timer=setTimeout(()=>stop.abort(),3200), begin=performance.now();
 try{
  const res=await fetch(path,{signal:stop.signal,cache:'no-store'});
  if(res.status!==expectedStatus) throw Error(res.status);
  if(body&&res.headers.get('content-type')?.split(';')[0]!=='application/octet-stream') throw Error('unexpected response type');
  const bytes=body?(await res.arrayBuffer()).byteLength:0;
  return {ms:Math.max(performance.now()-begin,0.1),bytes};
 } finally {clearTimeout(timer);}
}
async function wanTest(){
 const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),3900);
 try{
  const res=await fetch('/api/internet',{method:'POST',headers:{'X-Wifi-Check':'1'},signal:stop.signal,cache:'no-store'});
  if(!res.ok)return {};
  return await res.json();
 } catch{return {};} finally{clearTimeout(timer);}
}
function tag(n,txt){const el=document.createElement(n);el.textContent=txt;return el;}
function value(n,unit){return Number.isFinite(n)?Number(n.toFixed(1))+' '+unit:'—';}
function state(tone,message){
 $('run-state').dataset.tone=tone;
 $('status').textContent=message;
}
function hasUsableThroughput(r){
 return Number.isFinite(r.mbps)&&r.downloadSamples>=MIN_DOWNLOAD_SAMPLES;
}
function resultState(r){
 if(!Number.isInteger(r.downloadSamples))return ['neutral','旧记录'];
 if(r.attempts>0&&r.attempts===r.loss&&!hasUsableThroughput(r))return ['error','无法估算'];
 if(!hasUsableThroughput(r))return ['warn','下载样本不足'];
 if(r.attempts===r.loss)return ['warn','延迟数据缺失'];
 return ['ok','已测量'];
}
function render(){
 const out=$('results'), finding=$('finding');
 out.replaceChildren();finding.textContent='';finding.hidden=true;
 $('result-count').textContent=records.length+' 条记录';
 $('export').disabled=$('clear').disabled=!records.length;
 if(!records.length){
  const empty=tag('p','还没有记录。先测「路由器旁 / 调整前」，再去经常卡顿的房间。');
  empty.className='empty';out.append(empty);return;
 }
 const last=records.at(-1), earlier=records.slice(0,-1).reverse();
 const before=earlier.find(r=>r.room===last.room&&r.stage==='调整前'&&hasUsableThroughput(r));
 const near=earlier.find(r=>last.room!=='路由器旁'&&r.room==='路由器旁'&&r.stage===last.stage&&hasUsableThroughput(r));
 const base=last.stage==='调整后'&&before?before:near;
 finding.hidden=false;
 if(base&&hasUsableThroughput(last)){
  const delta=Math.round((last.mbps-base.mbps)*10)/10;
  const relation=last.room===base.room?'同位置复测':'同阶段位置对比';
  finding.textContent=relation+'：'+last.room+'（'+last.stage+'）对比 '+base.room+'（'+base.stage+'），本地下载 '+(delta>0?'+':'')+delta+' Mbps。';
 } else if(!hasUsableThroughput(last)){
  finding.textContent='最新记录缺少足量有效下载，暂不进行吞吐对比。';
 } else {
  finding.textContent=last.room==='路由器旁'?'已建立参考；下一次到经常卡顿的房间，选择同一阶段。'
   :'已测得本地吞吐。补测相同阶段的「路由器旁」，或按原条件在这个位置复测。';
 }
 for(const [i,r] of [...records].reverse().entries()){
  const card=tag('article','');card.className='card';
  const title=tag('h3',r.room+' · '+r.stage);
  const heading=tag('div','');heading.className='card-head';
  const [tone,label]=resultState(r);
  const badge=tag('span',i===0?'最新 · '+label:label);badge.className='chip';badge.dataset.tone=tone;
  heading.append(title,badge);
  const when=new Date(r.at), validDate=Number.isFinite(when.getTime());
  const stamp=tag('time',validDate?localDateTime.format(when):'时间未知');
  if(validDate)stamp.dateTime=when.toISOString();
  const grid=tag('dl','');grid.className='grid';
  const throughput=Number.isFinite(r.mbps)&&(hasUsableThroughput(r)||!Number.isInteger(r.downloadSamples))
   ?value(r.mbps,'Mbps'):'未估算';
  const metrics=[
   ['本地延迟 p50 / p90',value(r.p50,'ms')+' / '+value(r.p90,'ms')],
   ['本地请求失败',r.loss+' / '+r.attempts],
   ['本地下载中位数',throughput],
   ['本地下载成功',Number.isInteger(r.downloadSamples)?r.downloadSamples+' / '+r.downloadAttempts:'旧记录未统计'],
   [r.internet?'外网 HTTPS · Google / Cloudflare':'外网 HTTPS',r.internet?(value(r.wan.Google,'ms')+' / '+value(r.wan.Cloudflare,'ms')):'未测']];
  for(const [k,v] of metrics){const cell=tag('div','');cell.append(tag('dt',k),tag('dd',v));grid.append(cell);}
  card.append(heading,stamp,grid);out.append(card);
 }
}
$('measure-form').addEventListener('submit',async (event)=>{
 event.preventDefault();
 if($('run').disabled)return;
 const room=$('room').value.trim(), stage=$('stage').value, internet=$('internet').checked;
 if(!room){state('warn','先填测量位置。');$('room').focus();return;}
 for(const id of ['room','stage','run','internet','clear','export'])$(id).disabled=true;
 $('run').textContent='测量中…';
 const started=performance.now(), ping=[], downloads=[];
 let attempts=0, downloadAttempts=0, interrupted=document.hidden;
 const hide=()=>{if(document.hidden)interrupted=true;};
 document.addEventListener('visibilitychange',hide);
 const bar=$('progress');bar.hidden=false;bar.value=0;
 state('neutral','正在测局域网，请留在这个页面…');
 const timer=setInterval(()=>bar.value=Math.min(20,(performance.now()-started)/1000),180);
 const remote=internet?wanTest():Promise.resolve({});
 try{
  // Discard the first request (connection warm-up); keep these as HTTP application timings.
  try{await request('/api/ping',204);}catch{}
  while(performance.now()-started<19800&&!interrupted){
   const elapsed=performance.now()-started;attempts++;
   try{ping.push((await request('/api/ping',204)).ms);}catch{}
   if(elapsed<15600&&!interrupted){
    downloadAttempts++;
    try{
     const d=await request('/api/download',200,true);
     if(d.bytes===DOWNLOAD_BYTES)downloads.push(d.bytes*8/d.ms/1000);
    }catch{}
   }
   await sleep(650);
  }
  const wan=await remote;
  if(interrupted||document.hidden){state('warn','切到后台，已丢弃这次结果，请重测。');return;}
  const mbps=downloads.length>=MIN_DOWNLOAD_SAMPLES?median(downloads):null;
  records.push({room,stage,at:Date.now(),p50:pct(ping,.5),p90:pct(ping,.9),attempts,loss:attempts-ping.length,mbps,
                downloadAttempts,downloadSamples:downloads.length,internet,wan});
  records=records.slice(-80);save();
  state(mbps===null||!ping.length||!storageOK?'warn':'ok',
   (ping.length?'本地测量已完成。':'本地延迟请求均未成功。请检查电脑是否在线。')+
   (mbps===null?' 下载成功少于 3 次，未估算吞吐。':'')+
   (storageOK?'':' 浏览器未能保存，建议立即导出。'));
 }catch{
  state('error','本次测量未能保存。可重新测量。');
 }finally{
  clearInterval(timer);bar.hidden=true;document.removeEventListener('visibilitychange',hide);
  for(const id of ['room','stage','run','internet'])$(id).disabled=false;
  $('run').textContent='开始测量';
  render();
 }
});
$('clear').onclick=()=>{if(confirm('清空当前浏览器的测量记录？')){records=[];save();render();}};
$('export').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,records},null,2)],{type:'application/json'}));const a=tag('a','');a.href=url;a.download='wifi-check-results.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);};
function connection(tone,label,help){
 $('readiness').dataset.tone=tone;
 $('readiness').textContent=label;
 $('connection-help').textContent=help;
}
$('qr').addEventListener('error',()=>{$('qr').hidden=true;$('qr-error').hidden=false;});
const configStop=new AbortController(),configTimer=setTimeout(()=>configStop.abort(),3000);
fetch('/api/config',{cache:'no-store',signal:configStop.signal}).then(r=>{
 if(!r.ok)throw Error(r.status);
 return r.json();
}).then(c=>{
 if(c.phoneUrl){
  $('pairing').hidden=false;$('phone').href=c.phoneUrl;$('phone').textContent=c.phoneUrl;$('qr').src='/qr.svg';
  connection('ok','局域网模式','先确认测试设备与电脑在同一网络。');
 }else{
  connection('neutral','本机试用','这次只能测到本机。需要手机测量时，请在可信家庭网络用局域网模式启动。');
 }
 state('neutral','选好位置后开始。');
}).catch(()=>{
 connection('warn','未确认本地连接','无法读取连接方式。可先刷新本页，或检查测试电脑是否在运行。');
 state('warn','如果直接测量，结果可能缺少样本。');
}).finally(()=>{
 clearTimeout(configTimer);$('run').disabled=false;
});
render();
