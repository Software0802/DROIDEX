// 隐藏浏览器截 Project 主界面效果图。数据全是编的。
import { createRequire } from 'node:module'; import fs from 'node:fs';
const W='/private/tmp/t78-w258-v2'; fs.mkdirSync(W+'/shots',{recursive:true});
const { chromium } = createRequire(W+'/tree/package.json')('playwright-core');
const base=process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1248';
const exe=base+'/'+fs.readdirSync(base,{recursive:true}).find((f)=>f.endsWith('/chrome-headless-shell'));
const NOW=new Date('2027-01-01T13:06:00+09:00').getTime(), min=60000, OPUS='claude-opus-5-6';
const project=(id,name,waiting,ago)=>({id,name,goal:name,cwd:'/shop',folder:'/projects/'+id,lead:{provider:'claude',modelId:OPUS,...(id==='shop'&&{appSessionId:'lead'})},tasks:[],waiting,createdAt:NOW-90*min,updatedAt:NOW-ago*min});
const projects=[project('shop','网店 2.0',[{id:'q',kind:'question',taskId:'T1',text:'退款期限',options:[],createdAt:NOW}],0),project('guide','印刷手册',[],46),project('data','商品数据整理',[],47)];
const lead={appSessionId:'lead',provider:'claude',providerSessionId:'p',sessionPurpose:'chat',interactionMode:'auto',role:'primary',title:'网店 2.0',goal:'',cwd:'/shop',workspaceKind:'folder',autonomy:'medium',phase:'completed',features:[],tokensIn:0,tokensOut:0,contextTokens:0,createdAt:NOW-90*min,updatedAt:NOW-90*min,modelId:OPUS,reasoningEffort:'high',projectTools:'lead-2'};
const statuses=[{provider:'claude',readiness:'ready',defaultModelId:OPUS,models:[{id:OPUS,displayName:'Claude Opus 5.6',isCustom:false,supportedReasoningEfforts:['low','medium','high']}]}];
const ZH={'New chat':'新聊天',Search:'搜索',More:'更多',Projects:'项目',Workspaces:'工作区','Message the lead':'给主聊留言',Auto:'自动',High:'高',high:'高'};
const browser=await chromium.launch({headless:true,executablePath:exe,args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
const ctx=await browser.newContext({viewport:{width:1168,height:850},deviceScaleFactor:2,colorScheme:'light',locale:'zh-CN',timezoneId:'Asia/Tokyo',reducedMotion:'reduce'});
const page=await ctx.newPage(); page.on('pageerror',(e)=>console.log('pageerror',e.message.slice(0,300)));
await page.clock.setFixedTime(NOW);
await page.addInitScript(()=>{
 localStorage.setItem('droid-theme',JSON.stringify({mode:'light',presetId:'pitch-black',bg:'#f6f6f6',fg:'#1f1f1f',surface:'#fcfcfc',border:'#e0e0e0',accent:'#1f1f1f'}));
 // “自定义侧栏”里已有的开关：这三行收进“更多”。
 localStorage.setItem('droid-sidebar-nav',JSON.stringify({order:['pull-requests','automations','library'],hidden:['pull-requests','automations','library']}));
 localStorage.setItem('droid-workspaces',JSON.stringify(['/shop','/guide']));window.__ago={guide:'46 分钟',data:'47 分钟'};});
let seq=0;
await page.routeWebSocket((u)=>u.searchParams.has('bridgeProtocol'),(ws)=>{
 const send=(event)=>{seq++;ws.send(JSON.stringify({type:'events.batch',generation:'mock',firstSeq:seq,lastSeq:seq,events:[{seq,event}]}));};
 ws.onMessage((m)=>{ if(typeof m!=='string')return; const q=JSON.parse(m);
  if(q.type==='connect'){send({type:'connection',status:'connected'});send({type:'provider.status',statuses});}
  if(q.type==='sessions.list')send({type:'sessions.list',sessions:[lead]});
  if(q.type==='projects.list')send({type:'projects.snapshot',projects});
  if(q.type==='session.loadHistory')send({type:'session.history',appSessionId:q.appSessionId,transcripts:[]});
 });
});
await page.goto('http://127.0.0.1:4120/');
await page.getByTestId('sidebar-project').filter({hasText:'网店'}).click({timeout:40000});
await page.getByTestId('project-view').waitFor(); await page.waitForTimeout(1200);
await page.mouse.move(700,3); await page.evaluate(()=>document.activeElement?.blur?.()); await page.waitForTimeout(400);
const out=await page.evaluate((zh)=>{
 const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT); let n; const rest=[];
 while((n=w.nextNode())){const t=n.data.trim(); if(zh[t])n.data=zh[t]; else if(/[A-Za-z]{3}/.test(t)&&n.parentElement.getClientRects().length&&!/SCRIPT|STYLE/.test(n.parentElement.tagName))rest.push(t.slice(0,40));}
 for(const e of document.querySelectorAll('[data-placeholder],[placeholder],[aria-placeholder]'))for(const a of ['data-placeholder','placeholder','aria-placeholder'])if(zh[e.getAttribute(a)])e.setAttribute(a,zh[e.getAttribute(a)]);
 const seen=(e)=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);if(r.width<4||r.height<4||r.top>=innerHeight||r.left>=innerWidth||s.visibility==='hidden')return false;for(let p=e;p;p=p.parentElement)if(getComputedStyle(p).opacity==='0')return false;return true;};
 const area=(e)=>e.closest('[data-area]')?.dataset.area??'sidebar'; const c={sidebar:{text:[],controls:[]},chat:{text:[],controls:[]},panel:{text:[],controls:[]}};
 const t=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
 while((n=t.nextNode()))if(n.data.trim()&&!/SCRIPT|STYLE/.test(n.parentElement.tagName)&&seen(n.parentElement))c[area(n.parentElement)].text.push(n.data.trim().slice(0,14));
 for(const e of document.querySelectorAll('button,a,[contenteditable=true],textarea,input'))if(seen(e))c[area(e)].controls.push((e.getAttribute('aria-label')||e.textContent).trim().slice(0,16));
 return {rest,c};},ZH);
await page.waitForTimeout(200); await page.screenshot({path:W+'/shots/main.png'});
console.log('未翻译',out.rest.join(' | ')); for(const [k,v] of Object.entries(out.c))console.log(k,'文字',v.text.length,'控件',v.controls.length,'\n ',v.text.join('｜'),'\n ',v.controls.join('｜'));
await browser.close();
