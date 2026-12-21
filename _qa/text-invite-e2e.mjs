import { chromium, devices } from 'playwright';
// HuntLinq text-an-invite test: solo map with no sign-in, start a group, text the invite, a second phone joins from the link against the local Firebase emulators. Never touches production:
// it copies this checkout to a temporary folder and points the copy at 127.0.0.1 before serving it.
// Prerequisites: Node 22+, `npm i playwright` and Google Chrome, Java, and the emulators running:
//   npx firebase-tools emulators:start --only auth,database --project demo-huntlink
// (with a firebase.json that loads database.rules.json; see _qa/README.md). Takes about 2 minutes. Set HUNTLINQ_SHOTS=/some/folder to keep screenshots.
import { createServer } from 'node:http';
import { readFile, cp, mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const root=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const work=await mkdtemp(path.join(tmpdir(),'huntlink-groups-'));
for(const file of ['index.html','offline.html','privacy.html','offline.js','public-land.js','map-nav.css','location-guide.js','waypoints.js','assistant.js','wind.js','help.html','offline-states.json','sw.js','manifest.webmanifest','icon-192.png','icon-512.png','icon-maskable-512.png','vendor']) await cp(path.join(root,file),path.join(work,file),{recursive:true});
let page=await readFile(work+'/index.html','utf8');
const swap=(a,b)=>{if(!page.includes(a))throw Error('patch failed: '+a);page=page.replace(a,b);};
swap("import { getAuth, signInAnonymously, signOut }","import { getAuth, signInAnonymously, signOut, connectAuthEmulator }");
swap("import { getDatabase, ref,","import { getDatabase, connectDatabaseEmulator, ref,");
swap("const auth=getAuth(app), db=getDatabase(app);","const auth=getAuth(app), db=getDatabase(app);connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});connectDatabaseEmulator(db,'127.0.0.1',9000);");
swap("databaseURL:'https://huntlink-9c932-default-rtdb.firebaseio.com'","databaseURL:'http://127.0.0.1:9000?ns=demo-huntlink-default-rtdb'");
swap("projectId:'huntlink-9c932'","projectId:'demo-huntlink'");
await writeFile(work+'/index.html',page);
const types={'.js':'application/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.png':'image/png','.webmanifest':'application/manifest+json'};
const server=createServer(async(req,res)=>{try{const file=decodeURIComponent(new globalThis.URL(req.url,'http://x').pathname);const data=await readFile(work+(file.endsWith('/')?file+'index.html':file));res.writeHead(200,{'Content-Type':types[path.extname(file)||'.html']||'application/octet-stream'});res.end(data);}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const APP='http://127.0.0.1:'+server.address().port+'/', PW='synthetic-e2e-pass', shots=work+'/';
const DB='http://127.0.0.1:9000/', NS='?ns=demo-huntlink-default-rtdb';
const admin=(method,path,body)=>fetch(DB+path+'.json'+NS,{method,headers:{Authorization:'Bearer owner'},body:body&&JSON.stringify(body)}).then(r=>r.json());
const emulatorRules=await admin('GET','.settings/rules');
const expectedRules=JSON.parse(await readFile(path.join(root,'database.rules.json'),'utf8'));
const {deepStrictEqual}=await import('node:assert/strict');
deepStrictEqual(emulatorRules,expectedRules,'Emulator must enforce the checkout rules before QA');
const log=(...a)=>console.log(new Date().toISOString().slice(11,19),...a);
let fails=0; const ok=(c,m)=>{log(c?'PASS':'FAIL',m);if(!c)fails++;};
const browser=await chromium.launch({channel:'chrome'}); const phone=devices['Pixel 7'];
async function user(label, geo, {perms=['geolocation'],init,block,url,solo}={}){
  const ctx=await browser.newContext({...phone, geolocation:geo, permissions:perms});
  await ctx.route(/basemap\.nationalmap\.gov|services\.arcgis\.com/, r=>r.fulfill({status:204}));
  await ctx.route(u=>/(^|\.)(firebaseio\.com|googleapis\.com|firebaseapp\.com)$/.test(u.hostname), r=>{log(label,'BLOCKED PRODUCTION REQUEST',r.request().url());fails++;r.abort();});
  await ctx.route(/gstatic\.com|unpkg\.com/, r=>{log(label,'UNEXPECTED CDN REQUEST',r.request().url());r.abort();});
  if(block)await ctx.route(block,r=>r.abort());
  if(init)await ctx.addInitScript(init);
  const page=await ctx.newPage(); page.on('pageerror',e=>{log(label,'PAGEERROR:',e.message);fails++;});
  page.on('dialog',d=>d.accept(d.type()==='prompt'?'Truck':undefined));
  const requests=[]; ctx.on('request',r=>requests.push(r.url()));
  await page.goto(url||APP); if(!solo)await page.waitForFunction(()=>window.huntlinkReady,null,{timeout:20000}); return {ctx,page,label,requests};
}
const shotDir=process.env.HUNTLINQ_SHOTS||work;
await mkdir(shotDir,{recursive:true});
const shot=(u,name)=>u.page.screenshot({path:path.join(shotDir,name+'.png')});
const txt=(u,sel)=>u.page.locator(sel).innerText();
const visible=(u,sel)=>u.page.locator(sel).isVisible();
const waitMap=u=>u.page.waitForSelector('#app:not([hidden])',{timeout:15000});
const db=p=>admin('GET',p);
await admin('PUT','',{config:{groupPassword:PW}});
if(process.argv.includes('--permissions')){
 const {checkSharingPrompt}=await import('./sharing-prompt.mjs');
 await checkSharingPrompt({APP,browser,db,ok,shot});
 await browser.close();server.close();process.exit(fails?1:0);
}
const openGroupPanel=async u=>{if(await u.page.locator('#groupPanel').isHidden())await u.page.click('#groupTool');await u.page.waitForSelector('#groupPanel:not([hidden])');};
const openHunters=async u=>{if(await u.page.locator('#friends').isHidden())await u.page.click('#huntersTool');};
const closeTools=async u=>{for(const t of ['#groupTool','#huntersTool'])if((await u.page.locator(t).getAttribute('aria-expanded'))==='true')await u.page.click(t);};

const authCalls=u=>u.requests.filter(x=>/127\.0\.0\.1:9099/.test(x)).length, dbCalls=u=>u.requests.filter(x=>/127\.0\.0\.1:9000/.test(x)).length;
const stubShare={init:()=>{window.shares=[];navigator.share=async d=>{window.shares.push(d);};}};

// 1. Opening the site lands on the map. No sign-in, no Firebase.
const A=await user('tj',{latitude:45.0,longitude:-115.0,accuracy:8},{solo:true,...stubShare});
await A.page.waitForURL(/offline\.html$/,{timeout:15000});
await A.page.waitForFunction(()=>document.getElementById('status')?.textContent.includes('stay on this phone'),null,{timeout:15000});
ok(await visible(A,'#map') && await visible(A,'#groupBar') && (await txt(A,'#startGroupLink'))==='Start a group' && (await txt(A,'#joinGroupLink'))==='Join a group','opening the site lands on the map with Start a group and Join a group under it');
ok(await visible(A,'#locate') && await visible(A,'#waypointTool') && await visible(A,'#layersTool') && await visible(A,'#moreTool'),'solo map has My location, Waypoints, Topo/Satellite and More');
ok(await A.page.isHidden('#locAsk') && await A.page.isHidden('#stopGps'),'no automatic GPS on arrival');
await A.page.click('#locate');
await A.page.waitForFunction(()=>document.getElementById('gps').textContent.includes('Your blue dot'),null,{timeout:15000});
ok(true,'private GPS appears after My location');
await shot(A,'01-solo-map');
await A.page.click('#waypointTool');
await A.page.click('#markGps'); await A.page.waitForFunction(()=>document.getElementById('pointList').options.length>1,null,{timeout:10000});
ok((await A.page.evaluate(()=>[...document.getElementById('pointList').options].map(o=>o.text))).includes('Truck'),'a waypoint can be saved on the solo map with no download and no group');
await A.page.click('#waypointTool');
await A.page.click('#layersTool');
ok((await A.page.evaluate(()=>localStorage.getItem('huntlinkBase')))==='satellite','Topo/Satellite works and is remembered');
await A.page.reload(); await A.page.waitForFunction(()=>document.getElementById('layersTool').textContent.trim()==='Show topo',null,{timeout:15000});
ok(true,'the solo map reopens on the view used last');
await A.page.waitForTimeout(1500);
ok(authCalls(A)===0 && dbCalls(A)===0,'solo map made no Firebase sign-in or database requests ('+authCalls(A)+' auth, '+dbCalls(A)+' database)');
// Opening the group page itself with nothing remembered also goes to the map, still without Firebase.
const A2=await user('tj-root',{latitude:45.0,longitude:-115.0,accuracy:8},{solo:true,perms:[]});
await A2.page.waitForURL(/offline\.html$/,{timeout:15000}); await A2.page.waitForTimeout(1500);
ok(authCalls(A2)===0 && dbCalls(A2)===0,'a brand new phone opening the site makes no sign-in or database requests');
await A2.ctx.close();

// 2. Start a group: name only, then one big Invite friends button.
await A.page.setViewportSize({width:375,height:667});
await A.page.click('#startGroupLink');
await A.page.waitForSelector('#create:not([hidden])',{timeout:15000});
ok(await visible(A,'#create') && !(await A.page.locator('#groupNameInput').count()) && (await A.page.locator('#createName').inputValue())==='','Start a group asks for a name only (nothing remembered yet)');
await shot(A,'02-start-group');
await A.page.fill('#createName','TJ'); await A.page.click('#createGo');
await A.page.waitForSelector('#shareInvite:enabled',{timeout:20000});
ok(authCalls(A)>0,'signing in happens only now, when the group is made');
ok(!(await visible(A,'#groupPass')) && !(await A.page.locator('#copyPass').count()),'the password is not on show: Invite friends is the main action');
await waitMap(A);
await A.page.waitForSelector('#hostLater');
await shot(A,'host-ready');
ok(await visible(A,'#map')&&await visible(A,'#groupPanel'),'map and Invite friends appear together');
await A.page.click('#passBox summary');
await A.page.waitForSelector('#qr svg');
await A.page.locator('#qr svg').scrollIntoViewIfNeeded();
await shot(A,'host-extras');
await A.page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>window.copied=t}}));
await A.page.click('#copyLink');
ok(await A.page.evaluate(()=>window.copied===document.querySelector('#inviteLink').value),'copy invite link');
await A.page.click('#copyCode');
ok(await A.page.evaluate(()=>window.copied===document.querySelector('#inviteCode').textContent&&window.copied.length===7),'copy valid short code');
const pass=(await txt(A,'#groupPass')).trim();
ok(/^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/.test(pass),'Other ways to invite shows the password for reading aloud');
ok((await A.page.evaluate(()=>{const e=document.getElementById('groupPass');return parseFloat(getComputedStyle(e).fontSize)>=18&&e.scrollWidth<=e.clientWidth+1;})),'the password is large and fits on screen');
await A.page.click('#passBox summary');
await A.page.evaluate(()=>{window.oldShare=navigator.share;navigator.share=async()=>{throw new DOMException('Cancel','AbortError')}});
await A.page.click('#shareInvite');
ok((await txt(A,'#inviteStatus')).includes('canceled'),'canceling share is recoverable');
await A.page.evaluate(()=>navigator.share=window.oldShare);
await A.page.click('#shareInvite');
const shared=await A.page.evaluate(()=>window.shares);
const link=shared[0].text.split('\n').at(-1);
ok(shared.length===1 && shared[0].text.startsWith("TJ invited you to hunt together") && link===APP+'#join='+pass,'personalized invite contains the correct group link');
await testPastedInvite();
async function testPastedInvite(){
 const guest=await user('friend',{latitude:45,longitude:-115,accuracy:8},{solo:true,perms:[]});
 const page=guest.page;
 for(const width of [375,430]){
  await page.setViewportSize({width,height:width===375?667:850});
  await page.waitForSelector('#locate');
  const join=await page.locator('#joinGroupLink').boundingBox(), start=await page.locator('#startGroupLink').boundingBox();
  ok(join.width===start.width&&join.y<start.y&&join.height>=44&&start.y+start.height<=page.viewportSize().height,'Join first and both buttons fit at '+width);
  await shot(guest,'landing-'+width);
 }
 await page.click('#joinGroupLink');
 await page.fill('#codeInput','https://huntlinq.com/');
 await page.click('#codeGo');
 await page.getByText(/That’s the HuntLinq homepage/).waitFor();
 await shot(guest,'recovery');
 await page.fill('#codeInput',shared[0].text);
 await page.click('#codeGo');
 await page.waitForSelector('#joinGo:enabled',{timeout:15000});
 ok((await txt(guest,'#joinTitle')).includes("TJ's group"),'full message pasted after homepage error');
 await page.fill('#joinName','Jamie');
 await page.click('#joinGo');await waitMap(guest);
 await A.page.waitForSelector('#memberNotice:not([hidden])');
 ok((await txt(A,'#memberNotice')).includes('Jamie joined')&&(await txt(A,'#partyHint')).includes('Jamie'),'member notice and sharing explanation');
 await shot(A,'host-joined');
 await A.page.click('#hostLater');
 ok(await A.page.isHidden('#groupPanel')&&await A.page.locator('#share').getAttribute('aria-pressed')==='false','organizer Maybe later keeps sharing off');
 await A.page.waitForSelector('#partyMapHint',{timeout:10000});
 ok((await txt(A,'#partyMapHint')).includes('Jamie'),'map explains the missing friend marker');
 await A.page.setViewportSize({width:430,height:900});
 await A.page.reload();await waitMap(A);
 await A.page.click('#groupLabel');await A.page.waitForSelector('#shareInvite:enabled');
 await A.page.waitForFunction(()=>document.querySelector('#memberList').textContent.includes('Jamie'));
 ok(await A.page.isHidden('#memberNotice'),'reload does not announce existing members');
 await A.page.click('#shareInvite');
 ok(await A.page.evaluate(l=>shares[0].text.endsWith(l),link),'same link after reopening from group name');
 await page.click('#joinedClose');
 ok(await page.isHidden('#joinedCard')&&await page.locator('#share').getAttribute('aria-pressed')==='false','Maybe later keeps sharing off');
 const [group]=Object.values(await db('groups'));
 ok(!group.locations,'joining and choosing Maybe later writes no location');
 await guest.ctx.close();
 const byCode=await user('code',{latitude:45,longitude:-115,accuracy:8},{url:APP+'#code',perms:[]});
 await byCode.page.fill('#codeInput',group.info.code.toLowerCase());
 await byCode.page.click('#codeGo');
 await byCode.page.waitForSelector('#joinGo:enabled',{timeout:15000});
 ok((await txt(byCode,'#joinTitle')).includes("TJ's group"),'six-character code opens the right group');
 await byCode.ctx.close();
}
// Fallbacks. A phone without the share sheet opens a text message; a computer copies the link.
async function fallback(label,agent,check){
 const F=await user(label,{latitude:45,longitude:-115,accuracy:8},{url:APP+'#create',perms:['geolocation','clipboard-read','clipboard-write'],init:new Function(`delete navigator.share;Object.defineProperty(navigator,'userAgent',{get:()=>${JSON.stringify(agent)}});`)});
 await F.page.fill('#createName','Fran'); await F.page.click('#createGo'); await F.page.waitForSelector('#shareInvite:enabled',{timeout:20000});
 const cdp=await F.ctx.newCDPSession(F.page); const navs=[]; await cdp.send('Page.enable'); cdp.on('Page.frameRequestedNavigation',e=>navs.push(e.url));
 const key=(await F.page.locator('#groupPass').textContent()).trim();
 await F.page.click('#shareInvite'); await F.page.waitForTimeout(800);
 await check(F,key,navs);
 if(label==='copy-computer'){
  await F.page.click('#hostShare');
  await F.page.waitForSelector('#share[aria-pressed="true"]');
  ok(await F.page.isHidden('#groupPanel'),'explicit organizer Start sharing opens the full map');
 }
 await F.ctx.close();
}
await fallback('sms-phone','Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 Mobile Safari/537.36',async(F,key,navs)=>{
 const sms=navs.find(u=>u.startsWith('sms:'));
 ok(!!sms && decodeURIComponent(sms).includes("Fran invited you to hunt together") && decodeURIComponent(sms).endsWith(APP+'#join='+key),'with no share sheet, a phone opens a text message with the invite');
});
await fallback('copy-computer','Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',async(F,key)=>{
 const copied=await F.page.evaluate(()=>navigator.clipboard.readText());
 ok(copied.endsWith(APP+'#join='+key) && (await txt(F,'#inviteStatus')).includes('copied'),'on a computer, the link is copied');
});

// 3. A second phone taps the link and joins with one tap after typing a name.
const B=await user('hayden',{latitude:45.003,longitude:-115.0,accuracy:6},{url:link});
await B.page.waitForFunction(()=>!document.getElementById('joinGo').disabled,null,{timeout:20000});
ok((await txt(B,'#joinTitle'))==="Join TJ's group?",'the link opens straight on joining: '+await txt(B,'#joinTitle'));
ok(!(await visible(B,'#start')) && !(await visible(B,'#code')),'no Start screen, no password to type');
await B.page.fill('#joinName','Hayden');
ok((await txt(B,'#joinGo'))==='Join as Hayden','the button says who you will be');
await shot(B,'04-join-from-link');
await B.page.click('#joinGo'); await waitMap(B);
ok(!(await B.page.evaluate(()=>location.hash)) && !(await B.page.evaluate(()=>history.length>0 && location.href.includes('join='))),'the key is cleared from the address bar after joining');
ok((await B.page.evaluate(()=>localStorage.getItem('huntlinkMyName')))==='Hayden','name remembered for next time');
await waitMap(A);
await openGroupPanel(A);
await A.page.waitForFunction(()=>document.getElementById('memberList').textContent.includes('Hayden'),null,{timeout:15000});
ok(true,'TJ sees Hayden in the group');
await shot(A,'host-roster');await closeTools(A);
// 4. Both share and see each other.
await shot(B,'welcome');
ok(await visible(B,'#joinedCard') && (await txt(B,'#joinedTitle')).includes("TJ's group"),'private welcome names the right group');
await A.page.click('#share'); await B.page.click('#joinedShare');
await A.page.waitForFunction(()=>document.getElementById('friends').textContent.includes('Hayden'),null,{timeout:25000});
await B.page.waitForFunction(()=>document.getElementById('friends').textContent.includes('TJ'),null,{timeout:25000});
await A.page.waitForFunction(()=>document.querySelectorAll('.hunter-dot').length>=1&&/Hayden.*(Live|Last known|GPS fix)/.test(document.getElementById('friends').textContent),null,{timeout:25000});
await B.page.waitForFunction(()=>document.querySelectorAll('.hunter-dot').length>=1&&/TJ.*(Live|Last known|GPS fix)/.test(document.getElementById('friends').textContent),null,{timeout:25000});
ok(true,'both phones show each other on the map: '+(await A.page.locator('#friends').innerText()).replace(/\s+/g,' ')+' | '+(await B.page.locator('#friends').innerText()).replace(/\s+/g,' '));
await openHunters(A); await shot(A,'05-both-on-map');
// Leaving the group goes back to the map with no group.
await A.page.click('#moreTool'); await A.page.click('#logout');
await A.page.waitForURL(/offline\.html$/,{timeout:15000});
await A.page.waitForSelector('#soloNote:not([hidden])',{timeout:10000});
ok((await txt(A,'#soloNote')).includes('You left TJ') && await visible(A,'#groupBar'),'leaving a group returns to the map, with Start a group again');

// 5. A phone that already knows its name: one tap.
const C=await user('casey',{latitude:45.006,longitude:-115.0,accuracy:6},{url:APP+'#start',init:()=>{try{localStorage.setItem('huntlinkMyName','Casey');}catch{}}});
await C.page.goto(link); await C.page.waitForFunction(()=>!document.getElementById('joinGo').disabled,null,{timeout:20000});
ok((await txt(C,'#joinGo'))==='Join as Casey' && (await C.page.locator('#joinName').inputValue())==='Casey','a remembered name is filled in: one tap says Join as Casey');
await C.page.click('#joinGo'); await waitMap(C);
ok(true,'Casey is on the group map after one tap');

// 6. A bad or old link: plain message, then type the password (any case, spaces instead of dashes).
const D=await user('dana',{latitude:45.01,longitude:-115.0,accuracy:6},{url:APP+'#join=ZZZZZ-ZZZZZ-ZZZZZ-ZZZZZ'});
await D.page.waitForFunction(()=>document.getElementById('joinTitle').textContent.includes('no longer works'),null,{timeout:20000});
ok(await visible(D,'#joinTypeInstead') && (await txt(D,'#joinError')).includes('text it again'),'a bad link says so in plain words and offers Type the password instead');
await shot(D,'06-bad-link');
await D.page.click('#joinTypeInstead'); await D.page.waitForSelector('#code:not([hidden])');
await D.page.fill('#codeInput',pass.toLowerCase().replace(/-/g,'  ')); await D.page.click('#codeGo');
await D.page.waitForFunction(()=>!document.getElementById('joinGo').disabled,null,{timeout:20000});
ok((await txt(D,'#joinTitle')).includes("TJ's group"),'the password works in lower case with spaces');
await D.page.fill('#joinName','Dana'); await D.page.click('#joinGo'); await waitMap(D);
ok(true,'Dana joined by typing the password');
const E=await user('eli',{latitude:45.02,longitude:-115.0,accuracy:6},{url:APP+'#join=abc'});
await E.page.waitForSelector('#code:not([hidden])',{timeout:15000});
ok((await txt(E,'#codeError')).includes('cut off'),'a cut-off link goes to the password screen with a plain message');
ok(!(await E.page.evaluate(()=>location.hash)),'the broken key is cleared from the address bar');

log('FAILURES',fails);
await browser.close();server.close();process.exit(fails?1:0);
