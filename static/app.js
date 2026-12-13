'use strict';
const $=id=>document.getElementById(id);
const KEY='wifi-check-v1';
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
function render(){
 const out=$('results');out.replaceChildren();$('finding').textContent='';
 $('export').disabled=$('clear').disabled=!records.length;
 const max=Math.max(1,...records.map(r=>Number.isFinite(r.mbps)?r.mbps:0));
 if(!records.length){out.append(tag('p','还没有记录。先在路由器旁测一次。'));return;}
 const last=records.at(-1), earlier=records.slice(0,-1).reverse();
 const hasUsableThroughput=r=>Number.isFinite(r.mbps)&&r.downloadSamples>=MIN_DOWNLOAD_SAMPLES;
 const before=earlier.find(r=>r.room===last.room&&r.stage==='调整前'&&hasUsableThroughput(r));
 const near=earlier.find(r=>r.room==='路由器旁'&&r.stage===last.stage&&hasUsableThroughput(r));
 const base=last.stage==='调整后'&&before?before:near;
 if(base&&hasUsableThroughput(last)){
  const delta=Math.round((last.mbps-base.mbps)*10)/10;
  $('finding').textContent=last.room+' 对比 '+base.room+'（'+base.stage+'）：局域网吞吐 '+(delta>0?'+':'')+delta+' Mbps。请在同一设备、相同条件下重复测量。';
 }
 for(const r of [...records].reverse()){
  const card=tag('div','');card.className='card';card.append(tag('h3',r.room+' · '+r.stage));
  const grid=tag('div','');grid.className='grid';const m=[
   ['本地请求 p50 / p90',value(r.p50,'ms')+' / '+value(r.p90,'ms')],
   ['本地请求失败',r.loss+' / '+r.attempts],
   ['本地下载中位数',value(r.mbps,'Mbps')],
   ['本地下载成功',Number.isInteger(r.downloadSamples)?r.downloadSamples+' / '+r.downloadAttempts:'旧记录未统计'],
   ['电脑到外网（HTTPS）',r.internet?(value(r.wan.Google,'ms')+' / '+value(r.wan.Cloudflare,'ms')):'未测']];
  for(const [label,v] of m){const cell=tag('div',label);cell.append(tag('strong',v));if(label==='本地下载中位数'&&Number.isFinite(r.mbps)){const t=tag('div','');t.className='track';const b=tag('span','');b.style.width=Math.max(0,Math.min(100,r.mbps/max*100))+'%';t.append(b);cell.append(t);}grid.append(cell);}
  card.append(grid,tag('small',new Date(r.at).toLocaleString()));out.append(card);
 }
}
$('run').addEventListener('click',async()=>{
 const room=$('room').value.trim(), stage=$('stage').value, internet=$('internet').checked;
 if(!room){$('status').textContent='先填测量位置。';return;}
 for(const id of ['room','stage','run','internet','clear','export'])$(id).disabled=true;
 const started=performance.now(), ping=[], downloads=[];
 let attempts=0, downloadAttempts=0, interrupted=document.hidden;
 const hide=()=>{if(document.hidden)interrupted=true;};
 document.addEventListener('visibilitychange',hide);
 const bar=$('progress');bar.hidden=false;bar.value=0;
 $('status').textContent='正在测局域网，请留在这个页面…';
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
  if(interrupted||document.hidden){$('status').textContent='切到后台，已丢弃这次结果，请重测。';return;}
  const mbps=downloads.length>=MIN_DOWNLOAD_SAMPLES?median(downloads):null;
  records.push({room,stage,at:Date.now(),p50:pct(ping,.5),p90:pct(ping,.9),attempts,loss:attempts-ping.length,mbps,
                downloadAttempts,downloadSamples:downloads.length,internet,wan});
  records=records.slice(-80);save();
  $('status').textContent=(ping.length?'测量完成。':'本地请求均未成功。请检查电脑是否在线。')+
   (mbps===null?' 下载成功少于 3 次，未估算吞吐。':'')+
   (storageOK?'':' 浏览器未能保存，建议立即导出。');
 }finally{
  clearInterval(timer);bar.hidden=true;document.removeEventListener('visibilitychange',hide);
  for(const id of ['room','stage','run','internet'])$(id).disabled=false;
  render();
 }
});
$('clear').onclick=()=>{if(confirm('清空当前浏览器的测量记录？')){records=[];save();render();}};
$('export').onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,records},null,2)],{type:'application/json'}));const a=tag('a','');a.href=url;a.download='wifi-check-results.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);};
fetch('/api/config').then(r=>r.json()).then(c=>{if(c.phoneUrl){$('pairing').hidden=false;$('phone').href=c.phoneUrl;$('phone').textContent=c.phoneUrl;$('qr').src='/qr.svg';}}).catch(()=>{});
render();
