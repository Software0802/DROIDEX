// 左：README 的 hero.png，一个像素不改；右：我们的新图。都是 2 倍图，同高同比例。
import { createRequire } from 'node:module'; import fs from 'node:fs';
const W='/private/tmp/t78-w258-v2'; const { chromium } = createRequire(W+'/tree/package.json')('playwright-core');
const base=process.env.HOME+'/Library/Caches/ms-playwright/chromium_headless_shell-1248'; const exe=base+'/'+fs.readdirSync(base,{recursive:true}).find((f)=>f.endsWith('/chrome-headless-shell'));
const img=(p)=>'data:image/png;base64,'+fs.readFileSync(p).toString('base64');
const html=`<style>body{margin:0;padding:32px;background:#fff;color:#1f1f1f;font:15px/24px -apple-system,"PingFang SC";display:flex;gap:32px;width:max-content}h2{font-size:22px;line-height:30px;font-weight:600;margin:0 0 14px}h2 span{font-weight:400;color:#6b6b6b;font-size:15px;margin-left:10px}img{display:block;border-radius:12px}.n{box-shadow:0 0 0 1px #0002}</style>
<div><h2>pi-roam 原图<span>作者只发布了深色版</span></h2><img src="${img(W+'/src/pi-roam-projects/docs/images/hero.png')}" style="width:1122px"></div>
<div><h2>我们的新图</h2><img class="n" src="${img(W+'/shots/main.png')}" style="width:1168px"></div>`;
const b=await chromium.launch({headless:true,executablePath:exe}); const p=await b.newPage({viewport:{width:2386,height:960},deviceScaleFactor:2}); await p.setContent(html); await p.waitForTimeout(200); await p.screenshot({path:W+'/shots/compare.png',fullPage:true}); await b.close();
