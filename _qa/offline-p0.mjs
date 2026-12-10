import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import { chromium, devices } from 'playwright';
import {once} from 'node:events';
import {strict as assert} from 'node:assert';
const root=process.cwd(), image=await readFile('./tile');
const fixture={};
for(const state of ['ID','WA']) fixture[state]=JSON.parse(await readFile('./parcels-'+state+'.json','utf8'));
let outage=false,fail=false,served=0,missing=false,flaky=false,retried=0,failAfter=Infinity,requests=0;const flakySeen=new Set();

const server=createServer(async(req,res)=>{
 if(outage){req.socket.destroy();return;}
 if(req.url.startsWith('/parcels?')){
  const q=new URL(req.url,'http://localhost').searchParams;
  const rows=fixture[Number(q.get('geometry').split(',')[0])<-120?'WA':'ID'];
  const ids=(q.get('objectIds')||'').split(',').map(Number);
  const data=q.has('returnIdsOnly')?{objectIdFieldName:'OBJECTID',objectIds:rows.map(f=>f.properties.OBJECTID)}:
    {type:'FeatureCollection',features:missing?[]:rows.filter(f=>ids.includes(f.properties.OBJECTID))};
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(data));return;
 }
 if(req.url.startsWith('/tiles/')){requests++;if(flaky&&requests%10===0&&!flakySeen.has(req.url)){flakySeen.add(req.url);retried++;res.writeHead(503);res.end();return;}if(served>=failAfter){res.writeHead(503);res.end();return;}served++;res.writeHead(fail?503:200,{'Content-Type':'image/png'});res.end(image);return;}
 try{
 const file=new URL(req.url,'http://localhost').pathname.split('/').slice(2).join('/');
 const type=file.endsWith('.js')?'application/javascript':file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'application/json';
 let data=await readFile(root+'/'+file);
 if(file==='public-land.js')data=data.toString().replace(/https:\/\/services.arcgis.com[^']+query/, '/parcels');
 if(file==='sw.js')data=data.toString().replace('const TILE_CAP = 3000;','const TILE_CAP = 40;').replace('++added % 100','++added % 10');
 if(file==='offline.js')data=data.toString().replace('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile','/tiles').replace("const map = L.map","const map = window.testMap = L.map");
 res.writeHead(200,{'Content-Type':type});res.end(data);
 }catch{res.writeHead(404);res.end();}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port+'/HuntLink/';
// Real taps on a phone-sized screen (Pixel 7 emulation), not testMap.fire(): waypoints, parcels, offline + GPS.
// Run from a folder prepared by _qa/run.py's prepare() (it holds the tile and parcel fixtures). Set HUNTLINQ_SHOTS to keep screenshots.
const shots=process.env.HUNTLINQ_SHOTS||root;
let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const browser=await chromium.launch({channel:'chrome'});
const ctx=await browser.newContext({...devices['Pixel 7'],geolocation:{latitude:43.615,longitude:-116.202,accuracy:8},permissions:['geolocation']});
// Real USGS satellite tiles are used for the tile-cache check (public imagery at the synthetic test spot); topo is served locally.
await ctx.route(/services\.arcgis\.com/,r=>r.abort());
// Synthetic National Weather Service answers: US points get 7 mph from the WSW; anything else is outside the US (404).
let weatherCalls=[];
await ctx.route(/api\.weather\.gov/,r=>{
 const url=r.request().url();weatherCalls.push(url);
 const head={'access-control-allow-origin':'*','content-type':'application/geo+json'};
 if(url.includes('/points/43.6')||url.includes('/points/43.61'))return r.fulfill({status:200,headers:head,body:JSON.stringify({properties:{forecastHourly:'https://api.weather.gov/gridpoints/BOI/1,1/forecast/hourly'}})});
 if(url.includes('/forecast/hourly')){const t=Date.now();return r.fulfill({status:200,headers:head,body:JSON.stringify({properties:{periods:[{startTime:new Date(t-1800000).toISOString(),endTime:new Date(t+1800000).toISOString(),windSpeed:'7 mph',windDirection:'WSW'}]}})});}
 return r.fulfill({status:404,headers:head,body:'{"title":"Data Unavailable For Requested Point"}'});
});
const p=await ctx.newPage();p.on('pageerror',e=>{console.log('PAGEERROR',e.message);fails++;});
const names=[];p.on('dialog',d=>d.type()==='prompt'?d.accept(names.shift()??''):d.accept());
const js=f=>p.evaluate(f);
await p.goto(base+'offline.html');
await p.waitForFunction(()=>document.getElementById('status')?.textContent.includes('Maps you look at with signal stay on this phone'));
ok(await js(()=>document.getElementById('locAsk').hidden),'with location already allowed, the solo map does not ask again');
ok(await js(()=>layersTool.textContent.trim()==='Show satellite'),'the map button says which map a tap shows');
ok(await js(()=>!document.querySelector('.leaflet-overlay-pane path[stroke="#9b3900"]')&&document.getElementById('download').offsetParent===null),'the solo map opens plain: no download box or button until More');
await p.click('#moreTool');
await p.waitForFunction(()=>/Pan|Outlined|Estimated/.test(document.getElementById('status')?.textContent));
await p.click('#locate');await p.waitForFunction(()=>document.getElementById('gps').textContent.includes('Private')&&!document.getElementById('download').disabled);
await p.click('#download');await p.waitForFunction(()=>document.getElementById('status').textContent.includes('Idaho · Saved topo'),null,{timeout:60000});
await p.click('#moreTool');
ok(await js(()=>document.querySelectorAll('.leaflet-publicLand-pane path').length>0),'Idaho area saved with public-land parcels');
// Screen points: one on a parcel, one on plain topo, both inside the saved area and clear of other controls.
const findSpots=()=>js(()=>{
 const m=testMap.getContainer().getBoundingClientRect(), area=Object.values(testMap._layers).find(l=>l instanceof L.Rectangle), b=area.getBounds().pad(-0.1);
 const inside=(x,y)=>b.contains(testMap.containerPointToLatLng([x-m.left,y-m.top]));
 let parcel=null, topo=null;
 for(let y=m.top+40;y<m.bottom-40;y+=7)for(let x=m.left+40;x<m.right-20;x+=7){
  const el=document.elementFromPoint(x,y);
  if(!inside(x,y))continue;
  if(!el||!testMap.getContainer().contains(el)||el.closest('.leaflet-control,.leaflet-tooltip,.leaflet-marker-icon'))continue;
  if(el.closest('.leaflet-publicLand-pane')){if(!parcel)parcel={x,y};}
  else if(el.tagName==='IMG'||el.classList.contains('leaflet-container')||el.closest('.leaflet-tile-pane')){if(!topo&&!document.elementsFromPoint(x+12,y).concat(document.elementsFromPoint(x-12,y),document.elementsFromPoint(x,y+12),document.elementsFromPoint(x,y-12)).some(e=>e.closest('.leaflet-publicLand-pane')))topo={x,y};}
 }
 return {parcel,topo};
});
await p.waitForFunction(()=>!document.querySelector('.wind-badge').hidden,null,{timeout:5000}).catch(()=>{});await p.waitForTimeout(300);
let spots=await findSpots();
ok(spots.parcel&&spots.topo,'found a parcel and a plain topo spot on screen');
await p.screenshot({path:shots+'/09-offline-parcels.png'});

// Outside waypoint mode a tap on a parcel shows its details.
await p.touchscreen.tap(spots.parcel.x,spots.parcel.y);
await p.waitForSelector('.leaflet-popup-content',{timeout:3000}).catch(()=>{});
ok(await p.locator('.leaflet-popup-content').count()===1,'outside waypoint mode, tapping a parcel shows parcel details');
await js(()=>testMap.closePopup());
// Waypoint mode: tap on topo.
await p.click('#waypointTool');
names.push('Truck');await p.click('#pickPoint');spots=await findSpots();await p.touchscreen.tap(spots.topo.x,spots.topo.y);
await p.waitForFunction(()=>[...document.getElementById('pointList').options].some(o=>o.text==='Truck'),null,{timeout:5000}).catch(()=>{});
ok(await js(()=>[...pointList.options].some(o=>o.text==='Truck')),'Mark on map + tap on topo places a waypoint');
// Waypoint mode: tap on a parcel.
names.push('Parcel stand');await p.click('#pickPoint');spots=await findSpots();await p.touchscreen.tap(spots.parcel.x,spots.parcel.y);
await p.waitForFunction(()=>[...document.getElementById('pointList').options].some(o=>o.text==='Parcel stand'),null,{timeout:5000}).catch(()=>{});
ok(await js(()=>[...pointList.options].some(o=>o.text==='Parcel stand')),'Mark on map + tap on a public-land parcel places a waypoint');
ok(await p.locator('.leaflet-popup-content').count()===0,'the parcel popup did not swallow the waypoint tap');
await p.locator('#waypoints').scrollIntoViewIfNeeded();
await p.screenshot({path:shots+'/10-waypoint-on-parcel.png'});
// Rename and delete.
await p.selectOption('#pointList',{label:'Truck'});names.push('Truck gate');await p.click('#renamePoint');
await p.waitForFunction(()=>[...pointList.options].some(o=>o.text==='Truck gate'),null,{timeout:5000}).catch(()=>{});
ok(await js(()=>[...pointList.options].some(o=>o.text==='Truck gate')&&![...pointList.options].some(o=>o.text==='Truck')),'rename a waypoint');
await p.selectOption('#pointList',{label:'Truck gate'});await p.click('#deletePoint');
await p.waitForFunction(()=>![...pointList.options].some(o=>o.text==='Truck gate'),null,{timeout:5000}).catch(()=>{});
ok(await js(()=>![...pointList.options].some(o=>o.text==='Truck gate')),'delete a waypoint');
await p.reload();await p.waitForFunction(()=>document.getElementById('status')?.textContent.includes('Saved topo'),null,{timeout:20000});
await p.waitForFunction(()=>pointList.options.length>1,null,{timeout:10000}).catch(()=>{});const after=await js(()=>[...pointList.options].map(o=>o.text));console.log('after reload',after);ok(after.includes('Parcel stand')&&!after.includes('Truck gate')&&!after.includes('Truck'),'after a reload the device still has Parcel stand and not the deleted one');

// P1-8 wind: arrow + speed from the (mocked) NWS hourly forecast, only the rounded spot sent.
await p.click('#locate');await p.waitForFunction(()=>!document.querySelector('.wind-badge').hidden,null,{timeout:10000}).catch(()=>{});
ok(await js(()=>{const b=document.querySelector('.wind-badge');return !b.hidden&&b.textContent.includes('7 mph')&&b.querySelector('svg').style.transform.includes('427.5deg');}),'wind arrow and speed show on the map (7 mph from WSW, arrow points downwind)');
ok(weatherCalls.some(u=>u.includes('/points/43.62,-116.20'))&&!weatherCalls.some(u=>/\d\.\d{3}/.test(u.split('/points/')[1]||'')),'only the spot rounded to 2 decimals is sent to the weather service');
// P0-3 Hunt Assistant with no group: says so, offers help, answers wind; never silent.
await p.click('#moreTool');await p.click('#askTool');await p.waitForSelector('#askSheet:not([hidden])');
const ask=async q=>{await p.fill('#askSheet input',q);await p.press('#askSheet input','Enter');await p.waitForTimeout(400);return js(()=>document.querySelector('#askSheet').innerText);};
const first=await js(()=>document.querySelector('#askSheet').innerText);
ok(/Hunt Assistant/.test(first)&&/What can you do\?/.test(first),'assistant opens titled Hunt Assistant with a "What can you do?" choice');
const where=await ask('Where is everyone?');
ok(/group/i.test(where)&&where.length>40,'with no group, "Where is everyone?" explains it needs a group instead of staying silent');
await p.screenshot({path:shots+'/11-assistant-no-group.png'});
const windAns=await ask('What is the wind?');
ok(/7 mph from the WSW/.test(windAns),'assistant answers the wind question');
const help=await ask('what can you do');
ok(/no internet service or AI/.test(help),'assistant explains what it can do');
const odd=await ask('Will it snow tomorrow?');
ok(/can't answer that one/.test(odd),'unsupported question gets a clear answer');
await p.screenshot({path:shots+'/12-assistant-wind.png'});
await p.click('#askSheet .ask-heading button:last-child');
// P1-4 storage: persistence requested and shown; age warning near 90 days with a re-download offer.
ok(await js(()=>!storageNote.hidden&&/kept on this phone|home screen so the phone keeps/.test(storageNote.textContent)),'saved map shows storage status');
await js(()=>new Promise((res,rej)=>{const o=indexedDB.open('huntlink-topo:'+new URL('.',location.href).pathname,2);o.onsuccess=()=>{const db=o.result,tx=db.transaction('meta','readwrite'),m=tx.objectStore('meta');m.get('last').onsuccess=e=>{const id=e.target.result;m.get(id).onsuccess=g=>{const info=g.target.result;info.date=Date.now()-80*86400000;m.put(info,id);};};tx.oncomplete=()=>{db.close();res();};tx.onerror=rej;};o.onerror=rej;}));
await p.reload();await p.waitForFunction(()=>!document.getElementById('storageNote').hidden,null,{timeout:15000}).catch(()=>{});
ok(await js(()=>/reaches 90 days old in 10 days/.test(storageNote.textContent)&&!redownload.hidden),'an 80-day-old map warns 10 days ahead and offers to download again');
await p.locator('#storageNote').scrollIntoViewIfNeeded();await p.screenshot({path:shots+'/13-map-age-warning.png'});
await p.click('#redownload');
ok(await js(()=>/Same area selected/.test(document.getElementById('status').textContent)&&!download.hidden),'Download again selects the same area for a fresh download');
await p.click('#moreTool');await p.click('#saved');await p.waitForFunction(()=>document.getElementById('status').textContent.includes('Saved topo'));await p.click('#moreTool');
// P1-4 offline: no network at all, reload, saved map + GPS dot still work; wind hides.
await ctx.setOffline(true);
await p.reload();await p.waitForFunction(()=>document.getElementById('status')?.textContent.includes('Idaho · Saved topo'),null,{timeout:20000}).catch(()=>{});
await p.waitForFunction(()=>[...document.querySelectorAll('img.leaflet-tile')].some(i=>i.naturalWidth===256&&i.src.startsWith('blob:')),null,{timeout:10000}).catch(()=>{});
ok(await js(()=>document.getElementById('status').textContent.includes('Idaho · Saved topo')&&[...document.querySelectorAll('img.leaflet-tile')].some(i=>i.naturalWidth===256&&i.src.startsWith('blob:'))),'with the network off, the page reloads and shows the saved topo');
await p.click('#locate');await p.waitForFunction(()=>document.getElementById('gps').textContent.includes('Private'),null,{timeout:10000}).catch(()=>{});
ok(await js(()=>gps.textContent.includes('Private')&&document.querySelectorAll('.leaflet-overlay-pane path.leaflet-interactive, .leaflet-overlay-pane path').length>0&&document.querySelector('.wind-badge').hidden),'with the network off, the GPS dot shows and the wind arrow stays hidden');
ok(await js(()=>[...pointList.options].some(o=>o.text==='Parcel stand')),'waypoints still there offline');
await p.screenshot({path:shots+'/14-offline-no-network.png'});
await ctx.setOffline(false);
// Outside the US the weather service has no data: arrow stays hidden, no error.
await ctx.setGeolocation({latitude:51.05,longitude:-114.07,accuracy:8});
await p.click('#stopGps');await p.click('#locate');await p.waitForTimeout(1500);
ok(await js(()=>document.querySelector('.wind-badge').hidden),'outside the US the wind arrow is hidden');
// Solo map: Topo/Satellite remembered, and satellite pieces viewed with signal are kept by the service worker
// (its cap is patched down to 40 tiles here so trimming can be checked).
await p.click('#stopGps');
await p.click('#moreTool');await p.click('#choose');await p.click('#moreTool');
await p.click('#layersTool');
ok(await js(()=>layersTool.textContent.trim()==='Show topo'&&localStorage.getItem('huntlinkBase')==='satellite'),'one tap switches the solo map to satellite, remembered');
await p.reload();await p.waitForFunction(()=>document.getElementById('layersTool').textContent.trim()==='Show topo',null,{timeout:15000}).catch(()=>{});
ok(await js(()=>layersTool.textContent.trim()==='Show topo'),'after a reload the solo map opens on satellite again (last used)');
const satTiles=()=>js(()=>[...document.querySelectorAll('img.leaflet-tile')].filter(i=>i.src.includes('USGSImageryOnly')&&i.complete&&i.naturalWidth>0).length);
const cached=()=>js(async()=>{const name=(await caches.keys()).find(k=>k.startsWith('huntlinq-map-tiles:'));if(!name)return [];return (await (await caches.open(name)).keys()).map(r=>r.url);});
for(const [lat,lng,z] of [[43.60,-116.20,13],[43.62,-116.18,14],[43.58,-116.25,13],[43.615,-116.202,15]]){await p.evaluate(([a,b,c])=>testMap.setView([a,b],c,{animate:false}),[lat,lng,z]);await p.waitForTimeout(2500);}
ok(await satTiles()>0,'satellite tiles load online');
await p.waitForTimeout(2000);
const kept=await cached();
const lastView=await js(()=>[...document.querySelectorAll('img.leaflet-tile')].filter(i=>i.src.includes('USGSImageryOnly')).map(i=>i.src));
console.log('tiles kept',kept.length);
ok(kept.length>0&&kept.length<=50,'viewed tiles are kept, and trimmed to the cap ('+kept.length+' kept, cap 40 here)');
ok(lastView.filter(u=>kept.includes(u)).length>=Math.min(lastView.length,10),'the most recently viewed tiles are the ones kept');
await ctx.setOffline(true);
await p.reload();await p.waitForTimeout(4000);
ok(await satTiles()>0,'with no signal, the satellite area viewed earlier still shows');
await p.screenshot({path:shots+'/17-solo-satellite-no-signal.png'});
await ctx.setOffline(false);
// First open with location not yet allowed: one friendly ask instead of a far-out view.
{
 const c2=await browser.newContext({...devices['Pixel 7'],geolocation:{latitude:43.615,longitude:-116.202,accuracy:8}});
 await c2.route(/services\.arcgis\.com|api\.weather\.gov/,r=>r.abort());
 const q=await c2.newPage();q.on('pageerror',e=>{console.log('PAGEERROR',e.message);fails++;});
 await q.goto(base+'offline.html');
 await q.waitForFunction(()=>!document.getElementById('locAsk').hidden,null,{timeout:15000}).catch(()=>{});
 ok(await q.evaluate(()=>{const a=document.getElementById('locAsk');return !a.hidden&&a.textContent.includes('Show where you are on the map?')&&document.getElementById('locAskYes').offsetHeight>=44;}),'first open asks Show where you are on the map? with a big button');
 await q.click('#locAskNo');
 ok(await q.evaluate(()=>document.getElementById('locAsk').hidden),'Not now closes the ask');
 await q.reload();await q.waitForTimeout(1500);
 ok(await q.evaluate(()=>document.getElementById('locAsk').hidden),'after Not now it does not ask again on reopen');
 await q.evaluate(()=>localStorage.removeItem('huntlinqLocAsk'));await q.reload();
 await q.waitForFunction(()=>!document.getElementById('locAsk').hidden,null,{timeout:15000}).catch(()=>{});
 await c2.grantPermissions(['geolocation']);
 await q.click('#locAskYes');
 await q.waitForFunction(()=>document.getElementById('gps').textContent.includes('blue dot'),null,{timeout:15000}).catch(()=>{});
 ok(await q.evaluate(()=>document.getElementById('locAsk').hidden&&document.getElementById('gps').textContent.includes('Your blue dot is on the map')&&testMap.getZoom()>=12&&testMap.getBounds().contains([43.615,-116.202])),'Show my location zooms to the hunter and says so plainly');
 await c2.close();
}
console.log('FAILURES '+fails);
await browser.close();server.close();process.exit(fails?1:0);
