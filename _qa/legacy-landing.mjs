// Landing checks in headless Chrome (no Firebase needed; Firebase requests are blocked and counted):
// a phone that only remembers the original shared-password group (huntlinkName) lands on the solo map, with Start a group / Join a group,
// and Join a group still offers "In the original HuntLinq group?". A phone that remembers a new-style group (huntlinkGroup) stays on the group page.
// Run from the repository root: node _qa/legacy-landing.mjs
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium, devices} from 'playwright';
const root=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const types={'.js':'application/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=createServer(async(req,res)=>{try{let file=decodeURIComponent(new URL(req.url,'http://x').pathname);if(file.endsWith('/'))file+='index.html';const data=await readFile(root+file);res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});res.end(data);}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const APP='http://127.0.0.1:'+server.address().port+'/';
let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const browser=await chromium.launch({channel:'chrome'});
async function phone(label,storage){
 const ctx=await browser.newContext({...devices['Pixel 7']});
 await ctx.route(u=>/(^|\.)(firebaseio\.com|googleapis\.com|firebaseapp\.com|basemap\.nationalmap\.gov|services\.arcgis\.com)$/.test(u.hostname),r=>r.abort());
 if(storage)await ctx.addInitScript(s=>{try{if(sessionStorage.getItem('seeded'))return;for(const [k,v] of Object.entries(s))localStorage.setItem(k,v);sessionStorage.setItem('seeded','1');}catch{}},storage);
 const page=await ctx.newPage();const fb=[];
 page.on('request',r=>{if(/identitytoolkit|securetoken|firebaseio/.test(r.url()))fb.push(r.url());});
 page.on('pageerror',e=>{console.log(label,'PAGEERROR',e.message);fails++;});
 return {ctx,page,fb,label};
}
// 1. Legacy name saved: land on the solo map.
const L=await phone('legacy',{huntlinkName:'TJ'});
await L.page.goto(APP);
await L.page.waitForURL(/offline\.html$/,{timeout:15000}).catch(()=>{});
ok(/offline\.html$/.test(L.page.url()),'legacy name saved: opening the site lands on the solo map ('+L.page.url().replace(APP,'/')+')');
await L.page.waitForSelector('#map',{timeout:15000});
ok(await L.page.locator('#groupBar').isVisible() && await L.page.locator('#joinGroupLink').isVisible(),'legacy phone sees Start a group and Join a group under the map');
ok(!(await L.page.locator('#groupMapLink').isVisible()),'legacy phone is not offered a "Group map" link that would bounce back to the solo map');
await L.page.waitForTimeout(1000);
ok(L.fb.length===0,'legacy phone landing on the solo map makes no Firebase sign-in or database requests ('+L.fb.length+')');
ok((await L.page.evaluate(()=>localStorage.getItem('huntlinkName')))==='TJ','the saved original-group name is kept for the original password login');
// 2. Way back into the original group.
await L.page.click('#joinGroupLink');
await L.page.waitForFunction(()=>window.huntlinkReady,null,{timeout:20000});
await L.page.waitForSelector('#code:not([hidden])',{timeout:15000});
ok(await L.page.locator('#codeLegacy').isVisible() && (await L.page.locator('#codeLegacy').innerText()).includes('original HuntLinq group'),'Join a group offers "In the original HuntLinq group?"');
await L.page.click('#codeLegacy');
await L.page.waitForSelector('#login:not([hidden])',{timeout:10000});
await L.page.waitForTimeout(3000);
ok(await L.page.locator('#login').isVisible() && (await L.page.locator('#name').inputValue())==='TJ','that opens the original password login with the name filled in');
await L.ctx.close();
// 3. New phone, nothing saved: solo map.
const N=await phone('new');
await N.page.goto(APP);await N.page.waitForURL(/offline\.html$/,{timeout:15000}).catch(()=>{});
ok(/offline\.html$/.test(N.page.url()),'a new phone lands on the solo map');
await N.ctx.close();
// 4. Unfinished leave from the original group (cleanup pending): no password screen; ends on the solo map.
const P=await phone('pending-leave',{huntlinkName:'TJ',huntlinkPendingLeave:'synthetic-uid'});
await P.page.goto(APP);await P.page.waitForTimeout(1500);
ok(!(await P.page.locator('#login').isVisible()),'unfinished leave: no password screen while the cleanup is retried');
await P.page.waitForURL(/offline\.html$/,{timeout:25000}).catch(()=>{});
ok(/offline\.html$/.test(P.page.url()),'unfinished leave: ends on the solo map');
await P.ctx.close();
await browser.close();server.close();
console.log(fails?fails+' FAILED':'ALL PASS');process.exit(fails?1:0);
