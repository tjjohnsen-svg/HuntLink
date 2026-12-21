import { chromium, devices } from 'playwright';
// HuntLinq P0 first-run test (create a group with a password, join, demo) with simulated phones against the local Firebase emulators. Never touches production:
// it copies this checkout to a temporary folder and points the copy at 127.0.0.1 before serving it.
// Prerequisites: Node 22+, `npm i playwright` and Google Chrome, Java, and the emulators running:
//   npx firebase-tools emulators:start --only auth,database --project demo-huntlink
// (with a firebase.json that loads database.rules.json; see _qa/README.md). Takes about 2 minutes. Set HUNTLINQ_SHOTS=/some/folder to keep screenshots.
import { createServer } from 'node:http';
import { readFile, cp, mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const root=path.resolve(path.dirname(new URL(import.meta.url).pathname),'..');
const work=await mkdtemp(path.join(tmpdir(),'huntlink-p0-'));
for(const file of ['index.html','offline.html','privacy.html','offline.js','public-land.js','map-nav.css','location-guide.js','waypoints.js','assistant.js','wind.js','help.html','offline-states.json','sw.js','manifest.webmanifest','icon-192.png','icon-512.png','icon-maskable-512.png','vendor']) await cp(path.join(root,file),path.join(work,file),{recursive:true}).catch(e=>{if(e.code!=='ENOENT')throw e;});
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
const browser=await chromium.launch({channel:'chrome'});
const {defaultBrowserType,...iphone}=devices['iPhone 13'];
async function user(label, geo, {perms=['geolocation','clipboard-read','clipboard-write'],init,block,url,device=devices['Pixel 7']}={}){
  const ctx=await browser.newContext({...device, geolocation:geo, permissions:perms});
  await ctx.route(/basemap\.nationalmap\.gov|services\.arcgis\.com/, r=>r.fulfill({status:204}));
  await ctx.route(u=>/(^|\.)(firebaseio\.com|googleapis\.com|firebaseapp\.com)$/.test(u.hostname), r=>{log(label,'BLOCKED PRODUCTION REQUEST',r.request().url());fails++;r.abort();});
  await ctx.route(/gstatic\.com|unpkg\.com/, r=>{log(label,'UNEXPECTED CDN REQUEST',r.request().url());r.abort();});
  if(block)await ctx.route(block,r=>r.abort());
  if(init)await ctx.addInitScript(init);
  const page=await ctx.newPage(); page.on('pageerror',e=>{log(label,'PAGEERROR:',e.message);fails++;});
  page.on('dialog',d=>d.accept());
  await page.goto(url||APP+'#start'); await page.waitForFunction(()=>window.huntlinkReady,null,{timeout:20000}); return {ctx,page,label};
}
const shotDir=process.env.HUNTLINQ_SHOTS||work;
await mkdir(shotDir,{recursive:true});
const shot=(u,name)=>u.page.screenshot({path:path.join(shotDir,name+'.png')});
const txt=(u,sel)=>u.page.locator(sel).innerText();
const visible=(u,sel)=>u.page.locator(sel).isVisible();
const waitMap=u=>u.page.waitForSelector('#app:not([hidden])',{timeout:15000});
const db=p=>admin('GET',p);
await admin('PUT','',{config:{groupPassword:PW}});
const openGroupPanel=async u=>{if(await u.page.locator('#groupPanel').isHidden())await u.page.click('#groupTool');await u.page.waitForSelector('#groupPanel:not([hidden])');};
const openHunters=async u=>{if(await u.page.locator('#friends').isHidden())await u.page.click('#huntersTool');};
const closeTools=async u=>{for(const t of ['#groupTool','#huntersTool'])if((await u.page.locator(t).getAttribute('aria-expanded'))==='true')await u.page.click(t);};
// Hunt Assistant: type a question, return the sheet text, close it again.
const askHunt=async(u,q)=>{await closeTools(u);if(await u.page.locator('#askSheet').isHidden()){await u.page.click('#moreTool');if(await u.page.isHidden('#askTool'))await u.page.click('#moreTools summary');await u.page.click('#askTool');}await u.page.fill('#askSheet input',q);await u.page.press('#askSheet input','Enter');await u.page.waitForTimeout(500);return u.page.evaluate(()=>document.getElementById('askSheet').innerText);};
const closeHunt=async u=>{if(await u.page.locator('#askSheet').isVisible())await u.page.click('#askSheet .ask-heading button:last-child');};


const before=JSON.stringify(await db(''));
// 1. First visit: one line on how groups work, Create, Join, Demo.
const A=await user('leader',{latitude:45.0,longitude:-115.0,accuracy:8});
ok((await txt(A,'#howGroups')).includes('invite link, code or group password'),'Start explains how groups work in one line');
ok((await txt(A,'#startGroup'))==='Start a group' && (await txt(A,'#joinWithCode'))==='Join a group' && (await txt(A,'#startDemo'))==='See a demo','Start offers Start a group, Join a group and See a demo');
await shot(A,'01-start');

// 2. Demo: map with a made-up party, without a password, writing nothing.
await A.page.click('#startDemo'); await waitMap(A);
await A.page.waitForFunction(()=>document.querySelectorAll('.hunter-dot').length===3,null,{timeout:5000});
ok(await visible(A,'#demoBar'),'demo opens the map with a clear Demo banner');
await openHunters(A);if(await A.page.isHidden('#whoSeesText'))await A.page.click('#whoSees summary');
ok((await txt(A,'#friends')).includes('Sam (demo)') && (await txt(A,'#whoSeesText')).includes('Nobody can see you'),'demo lists made-up hunters and says nobody can see you');
await shot(A,'02-demo-map');
await closeTools(A); await A.page.click('#share');
ok((await txt(A,'#status')).includes('Demo · sharing off'),'Start sharing in the demo explains it is off');
await A.page.waitForTimeout(6000);
ok(JSON.stringify(await db(''))===before,'the demo wrote nothing to the database');
ok(!(await A.page.evaluate(()=>localStorage.getItem('huntlinkLastKnown'))),'the demo saves no hunter spots on the phone');
const demoAns=await askHunt(A,'Where is everyone?');
ok(/Sam \(demo\)/.test(demoAns)&&/(yd|mi)/.test(demoAns),'Hunt Assistant in the demo answers with the made-up hunters');
await closeHunt(A);
await A.page.click('#exitDemo'); await A.page.waitForURL(/offline\.html/,{timeout:10000});
ok(true,'Exit demo returns to the map');

// 3. Create a group: the password stays under Other ways to invite.
await A.page.click('#startGroupLink'); await A.page.waitForSelector('#create:not([hidden])');
await A.page.fill('#createName','Leader');
await A.page.click('#createGo'); await A.page.waitForSelector('#shareInvite:enabled',{timeout:15000});
const password=(await A.page.locator('#groupPass').textContent()).trim();
ok(/^[A-Z0-9]{5}(-[A-Z0-9]{5}){3}$/.test(password),'a group password is generated: 20 letters and numbers in 4 groups');
ok((await txt(A,'#groupPanel')).includes('Invite friends')&&!(await visible(A,'#groupPass'))&&(await txt(A,'#passBox')).includes('Other ways to invite'),'the map offers Invite friends, with the password folded away as the read-aloud fallback');
await shot(A,'03-group-password');
await A.page.click('#hostLater'); await waitMap(A);
await openGroupPanel(A);await A.page.click('#passBox summary');
ok((await txt(A,'#groupPass')).replace(/\s/g,'')===password,'the Group panel shows the password again for inviting later');
const alone=await askHunt(A,'Where is everyone?');
ok(/Only you are in Leader.s group/.test(alone),'Hunt Assistant with nobody else in the group says so instead of staying silent');
await shot(A,'15-assistant-alone-in-group');
await closeHunt(A);
const inv=await db('invites/'+password);
ok(inv?.name==="Leader's group",'the password opens this group (stored as its invite key, no new database paths)');

// 4. Second phone (iPhone size): wrong password, then the right one.
const B=await user('member',{latitude:45.003,longitude:-115.002,accuracy:6},{device:iphone});
await B.page.click('#joinWithCode');
await B.page.fill('#codeInput','AAAAA-BBBBB-CCCCC-DDDDD'); await B.page.click('#codeGo');
await B.page.waitForFunction(()=>document.getElementById('codeError').textContent.includes('Wrong password'),null,{timeout:10000});
ok(!(await txt(B,'#codeError')).includes('database rules'),'a wrong group password says the password is wrong, nothing about rules');
await shot(B,'04-wrong-password');
await B.page.fill('#codeInput',password.toLowerCase().replace(/-/g,' ')); await B.page.click('#codeGo');
await B.page.waitForFunction(()=>!document.getElementById('joinGo').disabled,null,{timeout:10000});
ok((await txt(B,'#joinTitle')).includes("Leader's group"),'typing the password (any case, spaces) opens the join preview');
await B.page.fill('#joinName','Member'); await B.page.click('#joinGo'); await waitMap(B);
ok((await txt(B,'#groupLabel'))==="Leader's group",'second phone joins the group with the password');

// 5. Both share and see each other.
await closeTools(A); await A.page.click('#share'); await closeTools(B); await B.page.click('#share');
await A.page.waitForFunction(()=>document.querySelector('.hunter-dot')?.textContent==='ME',null,{timeout:30000}).catch(()=>{});
await B.page.waitForFunction(()=>document.querySelector('.hunter-dot')?.textContent==='LE',null,{timeout:30000}).catch(()=>{});
await openHunters(A);if(await A.page.isHidden('#whoSeesText'))await A.page.click('#whoSees summary'); await openHunters(B);
ok((await txt(A,'#friends')).includes('Member'),'leader sees the member on the map');
ok((await txt(B,'#friends')).includes('Leader'),'member sees the leader on the map');
await shot(A,'05-leader-sees-member'); await shot(B,'06-member-sees-leader');
const groupAns=await askHunt(A,'Where is everyone?');
ok(/Member/.test(groupAns)&&/(yd|mi)/.test(groupAns),'Hunt Assistant in a group gives distance and direction to the member');
await shot(A,'16-assistant-in-group');
await closeHunt(A);

// 6. Network trouble is reported separately from a wrong password.
const C=await user('offline',{latitude:45,longitude:-115,accuracy:6},{block:/127\.0\.0\.1:9099/});
await C.page.click('#joinWithCode'); await C.page.fill('#codeInput',password); await C.page.click('#codeGo');
await C.page.waitForFunction(()=>document.getElementById('codeError').textContent.length>20&&!document.getElementById('codeError').textContent.includes('Checking'),null,{timeout:30000});
const cErr=await txt(C,'#codeError');
ok(!cErr.includes('Wrong password')&&!cErr.includes('rules'),'when the sign-in server is unreachable, the message is not "wrong password": '+cErr);
await shot(C,'07-system-error');

// 7. Original password group: wrong password says so.
const D=await user('legacy',{latitude:45,longitude:-115,accuracy:6});
await D.page.click('#useLegacy'); await D.page.waitForFunction(()=>!document.getElementById('enter').disabled,null,{timeout:20000});
await D.page.fill('#name','Legacy'); await D.page.fill('#password','not-the-password'); await D.page.click('#enter');
await D.page.waitForFunction(()=>document.getElementById('error').textContent.includes('Wrong password'),null,{timeout:10000}).catch(()=>{});
ok((await txt(D,'#error')).startsWith('Wrong password') && !(await txt(D,'#error')).includes('rules'),'original group: wrong password says "Wrong password": '+(await txt(D,'#error')));
await shot(D,'08-legacy-wrong-password');

// 9. Fewest taps: a group name is optional.
const E=await user('quick',{latitude:45.01,longitude:-115.01,accuracy:8});
await E.page.click('#startGroup'); await E.page.fill('#createName','Quinn'); await E.page.click('#createGo');
await E.page.waitForSelector('#shareInvite:enabled',{timeout:15000});
ok((await txt(E,'#groupLabel'))==="Quinn's group",'with only your name typed, the group is called "Quinn\'s group"');
log('FAILURES',fails,'· screenshots in',shotDir);
await browser.close(); server.close(); process.exit(fails?1:0);
