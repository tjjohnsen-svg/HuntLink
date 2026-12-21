// Solo map (offline.html) GPS checks in headless Chrome: a refused location shows phone-specific steps, a timeout keeps the dot,
// and coming back to the page (after iPhone froze it) restarts the watch only if the hunter still wanted their location.
// Run from a folder prepared by _qa/run.py (it holds the tile fixture).
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
const root=process.cwd();
const server=createServer(async(req,res)=>{
 try{
  const file=new URL(req.url,'http://localhost').pathname.split('/').slice(2).join('/')||'offline.html';
  if(req.url.startsWith('/tiles/')){res.writeHead(200,{'Content-Type':'image/png'});res.end(await readFile(root+'/tile'));return;}
  let data=await readFile(root+'/'+file);
  const type=file.endsWith('.js')?'application/javascript':file.endsWith('.html')?'text/html':file.endsWith('.css')?'text/css':'application/json';
  if(file==='offline.js')data=data.toString().replace('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile','/tiles');
  res.writeHead(200,{'Content-Type':type});res.end(data);
 }catch{res.writeHead(404);res.end();}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port+'/HuntLink/';
const chrome=spawn('google-chrome',['--headless=new','--disable-background-networking','--disable-gpu','--remote-debugging-port=0','--user-data-dir='+root+'/chrome-gps','about:blank']);
let log='';
const wsurl=await new Promise(resolve=>chrome.stderr.on('data',d=>{log+=d;const m=log.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(m)resolve(m[1]);}));
const socket=new WebSocket(wsurl);await once(socket,'open');
let id=0,waits=new Map(),sid,tab;
socket.onmessage=e=>{const v=JSON.parse(e.data);if(waits.has(v.id)){const [yes,no]=waits.get(v.id);waits.delete(v.id);v.error?no(Error(v.error.message)):yes(v.result);}};
function call(method,params={},sessionId=sid){return new Promise((yes,no)=>{waits.set(++id,[yes,no]);socket.send(JSON.stringify({id,method,params,sessionId:sessionId||undefined}));});}
async function js(expression){const r=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||expression);return r.result.value;}
let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const mock=`(()=>{const g={watches:[],next:1};
 navigator.geolocation.watchPosition=(ok,err)=>{const w={id:g.next++,ok,err,cleared:false};g.watches.push(w);return w.id;};
 navigator.geolocation.clearWatch=id=>{const w=g.watches.find(w=>w.id===id);if(w)w.cleared=true;};
 navigator.geolocation.getCurrentPosition=()=>{};
 window.__gps=g;
 window.__live=()=>g.watches.filter(w=>!w.cleared);
 window.__fix=(lat=43.6,lng=-116.2)=>{const w=window.__live().at(-1);w&&w.ok({timestamp:Date.now(),coords:{latitude:lat,longitude:lng,accuracy:8}});};
 window.__err=(code)=>{const w=window.__live().at(-1);w&&w.err({code,message:'test'});};
 window.__hide=(hidden)=>{Object.defineProperty(document,'hidden',{configurable:true,value:hidden});document.dispatchEvent(new Event('visibilitychange'));};
})();`;
try{
 tab=(await call('Target.createTarget',{url:'about:blank'},null)).targetId;
 sid=(await call('Target.attachToTarget',{targetId:tab,flatten:true},null)).sessionId;
 await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
 await call('Page.enable');await call('Page.addScriptToEvaluateOnNewDocument',{source:mock});
 await call('Page.navigate',{url:base+'offline.html'});
 for(let i=0;i<100;i++){if(await js("!!document.getElementById('locate') && !!window.__gps && !document.getElementById('locate').hidden"))break;await new Promise(r=>setTimeout(r,100));}
 const gpsText=()=>js("document.querySelector('#gps .noteText').textContent");
 const live=()=>js("window.__live().length");
 await js("locate.click();true");await js("if(!locAsk.hidden)locAskYes.click();true");
 ok(await live()===1,'My location starts one watch');
 await js("__fix()");
 ok((await gpsText()).includes('Your blue dot'),'fix shows the dot: '+await gpsText());
 // Timeout after a fix: keep the dot and the watch.
 await js("__err(3)");
 ok(await live()===1 && (await gpsText()).includes('Your blue dot') && (await gpsText()).includes('Weak GPS'),'timeout after a fix keeps the dot and the watch: '+await gpsText());
 // iPhone froze the page: pagehide stops the watch; coming back restarts it.
 await js("dispatchEvent(new PageTransitionEvent('pagehide'));true");
 ok(await live()===0,'page hidden stops the watch');
 await js("__hide(true);__hide(false);dispatchEvent(new PageTransitionEvent('pageshow'));true");
 ok(await live()===1,'coming back restarts the watch');
 await js("__fix()");
 ok((await gpsText()).includes('Your blue dot'),'new fix after return shows the dot again');
 // Stop GPS: coming back does not restart it.
 await js("stopGps.click();dispatchEvent(new PageTransitionEvent('pagehide'));__hide(true);__hide(false);dispatchEvent(new PageTransitionEvent('pageshow'));true");
 ok(await live()===0 && (await gpsText())==='GPS off.','after Stop GPS, coming back leaves GPS off');
 // Refused location on an iPhone.
 await call('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'});
 await js("locate.click();true");await js("if(!locAsk.hidden)locAskYes.click();__err(1);findLocation.click();true");
 const denied=await js("locationGuide.innerText");
 ok(await live()===0 && denied.includes('Safari')&&denied.includes('Website Settings')&&denied.includes('Show my location'),'iPhone refusal gives private Safari steps');
 await js("dispatchEvent(new PageTransitionEvent('pageshow'));true");
 ok(await live()===0,'after a refusal, coming back does not restart GPS by itself');
} finally {socket.close();const stopped=once(chrome,'exit');chrome.kill();await stopped;server.closeAllConnections();server.close();}
console.log(fails?'FAILURES '+fails:'ALL PASS');
process.exit(fails?1:0);
