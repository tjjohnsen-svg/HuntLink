import { createParcelLayer, downloadPublicLand, landLegend } from './public-land.js';
import { setupQuestions, cachedHunters, cachedPeople } from './assistant.js';
import { setupWaypoints } from './waypoints.js';
import { addWind } from './wind.js';
// The region outlines are generalized Census TIGERweb State_County polygons.
const $ = id => document.getElementById(id);
const noteText = id => { const el = $(id); return el.querySelector('.noteText') || el; };
const topo = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}';
const attribution = 'USGS The National Map';
// Open where you were last looking (this phone only); the first time, the northwest.
let start = [[46.4,-117.4], 6];
try { const v = JSON.parse(localStorage.getItem('huntlinkView')); if (Array.isArray(v) && v.slice(0,3).every(Number.isFinite) && v[2]>=5 && v[2]<=18) start = [[v[0],v[1]], v[2]]; } catch {}
const map = L.map('map', {minZoom: 5, maxZoom: 18}).setView(...start);
const onlineTiles = L.tileLayer(topo, {attribution, maxNativeZoom: 16, maxZoom: 18, crossOrigin: true});
const aerialOnline = L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}', {attribution:'USGS The National Map / USDA', maxNativeZoom: 16, maxZoom: 18, crossOrigin: true});
// Topo or satellite: one tap, remembered on this phone (shared with the group map). Topo on a first visit.
let base = 'topo';
try { if (localStorage.getItem('huntlinkBase')==='satellite') base='satellite'; } catch {}
const footprint = L.rectangle([[0,0],[0,0]], {color:'#9b3900',weight:3,fill:false,interactive:false});
L.control.scale({metric:false}).addTo(map);
const wind = addWind(map);
let db, states, area, plan, localTiles, controller, viewing = false, areas = [], pending = null;
const MAX_AREAS = 12, STALL = 45000;
let watch = null, generation = 0, marker, accuracyCircle, lastPosition;
// gpsWanted: this phone's owner asked for their location and hasn't turned it off, so it comes back when the page does.
let gpsWanted = false, gpsAccuracy = true, gpsSlowTimer = null, lastSoloResume = 0;
// One plain-English fix for "location is off", worded for the phone in hand.
function locationHelp(button='My location') {
  const ua = navigator.userAgent;
  const apple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (apple) return 'Location is off. On iPhone: Settings > Privacy & Security > Location Services, tap Safari Websites, choose While Using the App. Then tap '+button+' again.';
  if (/Android/.test(ua)) return 'Location is off. On Android: turn on Location, then in Chrome tap the icon left of the address > Permissions > Location > Allow. Then tap '+button+' again.';
  return 'Location is off. Allow location for this site in your browser settings, then tap '+button+' again.';
}

const parcels = createParcelLayer(map,L);
// Last known group spots, cached on this phone by the group map (cleared when you leave the group).
const groupLayer = L.layerGroup();
function showGroup() {
  groupLayer.eachLayer(layer=>layer.unbindTooltip()); groupLayer.clearLayers(); groupLayer.remove();
  questions.render();
  const hunters=cachedHunters();
  $('groupOption').hidden=!hunters.length;
  if (!hunters.length || !$('groupToggle').checked) return;
  groupLayer.addTo(map);
  for (const h of hunters) {
    const ageMin=Math.max(0,Math.round((Date.now()-h.time)/60000));
    const tip=document.createElement('span'); tip.textContent=h.name+' · last '+(ageMin<60?ageMin+'m':Math.floor(ageMin/60)+'h')+' ago';
    L.circleMarker([h.lat,h.lng],{radius:8,color:'#fff',weight:2,dashArray:'3 3',fillColor:'#a1887f',fillOpacity:.8}).addTo(groupLayer).bindTooltip(tip,{permanent:true,direction:'top'});
  }
}
const waypoints = setupWaypoints(map, $, () => viewing && area ? L.latLngBounds(area.bounds) : null);

let questionGPS=false;
const questions=setupQuestions({
  map,
  people:()=>$('groupToggle').checked?cachedPeople():[],
  ownFix:()=>{
    const age=Date.now()-lastPosition?.timestamp;
    if(!(age>=0 && age<30000)) return null;
    const {latitude:lat,longitude:lng,accuracy}=lastPosition.coords;
    return {lat,lng,accuracy};
  },
  waiting:()=>watch===null?'Tap My location for distance and direction.':'Waiting for a fresh fix from your phone.',
  findFix:()=>{if(watch===null){questionGPS=true;startGPS();}},
  releaseFix:()=>{if(questionGPS){gpsWanted=false;stopGPS();noteText('gps').textContent ='GPS off.';}},
  context:()=>{
    let inGroup=false; try{inGroup=!!localStorage.getItem('huntlinkGroup');}catch{}
    if(!inGroup&&!cachedHunters().length) return 'No active group on this phone, so I can only answer about your saved waypoints. Start or join a group (buttons under the map) to ask about hunters.';
    if(!$('groupToggle').checked) return 'Group spots are hidden. Turn on "Show group\'s last known spots" to ask about hunters.';
    return '';
  },
  wind:()=>window.huntlinqWindText||null
});

// Resizing the status panel keeps the chosen area and its download message.
new ResizeObserver(()=>{
  map.off('moveend',updatePlan);
  map.invalidateSize();
  map.on('moveend',updatePlan);
}).observe($('map'));
$('waypointTool').onclick=()=>{ $('waypoints').open=!$('waypoints').open; };
$('waypoints').addEventListener('toggle',()=>{
  $('waypointTool').setAttribute('aria-expanded',String($('waypoints').open));
  if ($('waypoints').open) $('waypoints').scrollIntoView({block:'nearest'});
});

function result(request) {
  return new Promise((resolve,reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function finished(tx) {
  return new Promise((resolve,reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || Error('Storage interrupted'));
  });
}
// Several saved areas. The original single-area pack keeps id 'area' and unprefixed tile keys,
// so existing downloads keep working. New areas prefix tile keys with their id.
const prefix = id => id==='area' ? '' : id+':';
const tileRange = id => id==='area' ? IDBKeyRange.bound('0','9\uffff') : IDBKeyRange.bound(id+':',id+':\uffff');
const tileKey = (id,t) => prefix(id)+t.z+'/'+t.y+'/'+t.x;
const label = a => a.state+' · '+new Date(a.date).toLocaleDateString()+' · '+(a.bytes/1048576).toFixed(1)+' MB';
async function readAreas() {
  const tx = db.transaction(['meta','tiles']);
  const meta = tx.objectStore('meta'), tiles = tx.objectStore('tiles');
  const [keys,values,last,stalled] = await Promise.all([result(meta.getAllKeys()),result(meta.getAll()),result(meta.get('last')),result(meta.get('pending'))]);
  const found = [];
  for (let i=0;i<keys.length;i++) {
    if (keys[i]==='last' || keys[i]==='pending') continue;
    const info = {...values[i], id:keys[i]};
    if (await result(tiles.count(tileRange(info.id))) === info.count) found.push(info);
  }
  areas = found.sort((a,b)=>b.date-a.date);
  pending = stalled || null;
  listAreas();
  return areas.find(a=>a.id===last) || areas[0] || null;
}
async function readArea() { return readAreas(); }
function listAreas() {
  const list = $('areaList');
  list.replaceChildren(...areas.map(a=>new Option(label(a),a.id,false,a.id===area?.id)));
  $('areaPick').hidden = areas.length<2;
}
function rememberLast(id) { const tx=db.transaction('meta','readwrite'); tx.objectStore('meta').put(id,'last'); return finished(tx); }
function insideRing(point, ring) {
  let inside = false;
  for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
    const [x,y] = ring[i], [x2,y2] = ring[j];
    if ((y>point.lat)!==(y2>point.lat) && point.lng < (x2-x)*(point.lat-y)/(y2-y)+x) inside = !inside;
  }
  return inside;
}
function stateAt(point) {
  return states.features.find(({geometry}) => {
    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
    return polygons.some(([outer,...holes]) => insideRing(point,outer) && !holes.some(ring => insideRing(point,ring)));
  })?.properties.NAME;
}
// Area sizes: about 3 miles (5 km, roughly 4 MB) or 6 miles (10 km, roughly 15 MB) across.
const SIZES = {small:{meters:5000,label:'3 miles'}, large:{meters:10000,label:'6 miles'}};
const areaSize = () => SIZES[$('areaSize').value] || SIZES.small;
function createPlan(center,state) {
  // A square measured at the selected latitude.
  const box = center.toBounds(areaSize().meters);
  const tiles = [];
  for (let z=12;z<=16;z++) {
    const first = map.project(box.getNorthWest(),z).divideBy(256).floor();
    const last = map.project(box.getSouthEast(),z).divideBy(256).floor();
    for (let x=first.x;x<=last.x;x++) for (let y=first.y;y<=last.y;y++) tiles.push({x,y,z});
  }
  return {state, bounds:[box.getSouthWest(),box.getNorthEast()], tiles};
}
function applyBase() {
  const sat = base==='satellite';
  if (viewing) {
    // Saved areas are topo; satellite shows on top where this phone has it (online or kept from earlier viewing).
    onlineTiles.remove();
    if (sat) aerialOnline.addTo(map).bringToFront(); else aerialOnline.remove();
  } else if (sat) { onlineTiles.remove(); aerialOnline.addTo(map); }
  else { aerialOnline.remove(); onlineTiles.addTo(map); }
  $('layersTool').querySelector('span').textContent = sat ? 'Show topo' : 'Show satellite';
  $('layersTool').setAttribute('aria-label','Switch to '+(sat?'topo':'satellite')+' map');
}
$('layersTool').onclick = () => {
  base = base==='satellite' ? 'topo' : 'satellite';
  try { localStorage.setItem('huntlinkBase',base); } catch {}
  applyBase();
};
// The download outline and its size estimate show only while More is open.
const planning = () => !$('morePanel').hidden;
$('moreTool').onclick = () => {
  const open = $('morePanel').hidden;
  $('morePanel').hidden = !open; $('moreTool').setAttribute('aria-expanded',String(open));
  if (!viewing) updatePlan();
};
$('askTool').addEventListener('click',()=>{ if (!$('morePanel').hidden) $('moreTool').click(); });
function updatePlan() {
  if (viewing || controller || !states) return;
  const center = map.getCenter(), state = stateAt(center);
  plan = state && map.getZoom() >= 12 ? createPlan(center,state) : null;
  $('download').disabled = !plan;
  if (!planning()) {
    footprint.remove();
    noteText('status').textContent = 'Maps you look at with signal stay on this phone, so you can use them without signal.';
    return;
  }
  if (!plan) {
    footprint.remove();
    noteText('status').textContent = navigator.onLine ? 'Pan to an area in Idaho, Washington, Montana or Oregon and zoom in to select it.' : 'Connect to the internet to select and download a topo area.';
    return;
  }
  footprint.setBounds(plan.bounds).addTo(map);
  const estimate = Math.ceil(plan.tiles.length*35/1024);
  const same = pending && samePlan(pending,plan);
  noteText('status').textContent = state+' · Outlined area is about '+areaSize().label+' across. Estimated '+estimate+' MB. '
    +(same?'An interrupted download of this area will resume.':areas.length?'Saved as a new area ('+areas.length+' already on this device).':'');
}
function controls() {
  $('download').hidden = viewing || !!controller;
  $('cancel').hidden = !controller;
  $('saved').hidden = viewing || !areas.length || !!controller;
  $('resume').hidden = viewing || !pending || !!controller;
  $('choose').hidden = !viewing;
  $('delete').hidden = !viewing;
  $('locate').hidden = !!controller;
  $('stopGps').hidden = watch===null;
  $('progress').hidden = !controller;
  $('landOption').hidden = !!controller || (viewing && !area?.publicLand?.length);
  $('sizeOption').hidden = viewing || !!controller;
  $('landNote').hidden = !viewing;
}
function stopGPS() {
  wind.hide();
  generation++;
  waypoints.setFix(null);
  if (watch!==null) navigator.geolocation.clearWatch(watch);
  watch=null; marker?.remove(); accuracyCircle?.remove(); marker=null; accuracyCircle=null;
  lastPosition=null; questionGPS=false; questions.render(); $('stopGps').hidden=true;
  clearTimeout(gpsSlowTimer);
}
function displayPosition(position, center) {
  const point=L.latLng(position.coords.latitude,position.coords.longitude);
  const radius=position.coords.accuracy;
  const covered=!viewing || L.latLngBounds(area.bounds).contains(point);
  if (!marker) {
    accuracyCircle=L.circle(point,{radius,color:'#1683ff',weight:1}).addTo(map);
    marker=L.circleMarker(point,{radius:7,color:'white',fillColor:'#1683ff',fillOpacity:1}).bindTooltip('You').addTo(map);
  } else { marker.setLatLng(point); accuracyCircle.setLatLng(point).setRadius(radius); }
  if (center && covered) {
    if (viewing) map.setView(point,16);
    else map.setView(point,Math.max(12,Math.min(15,map.getBoundsZoom(point.toBounds(5000)))),{animate:false});
  }
  const rough=radius>100?' Your location is rough right now.':'';
  noteText('gps').textContent =covered ? 'Your blue dot is on the map. Private: only you see it.'+rough
    : 'You are outside the downloaded area. '+point.lat.toFixed(5)+', '+point.lng.toFixed(5)+'.'+rough;
}
function startGPS(highAccuracy=true) {
  $('locAsk').hidden=true;
  if (!navigator.geolocation) { noteText('gps').textContent ='Location is unavailable on this device.'; return; }
  gpsWanted=true; gpsAccuracy=highAccuracy;
  const token=++generation;
  $('stopGps').hidden=false;
  noteText('gps').textContent ='Finding your location…';
  let retried=false;
  // Under timber a precise GPS fix can take a while. Say so, but keep looking.
  clearTimeout(gpsSlowTimer);
  gpsSlowTimer=setTimeout(()=>{
    if (token===generation && !lastPosition) noteText('gps').textContent ='Still finding your location… '+'Still no location? '+locationHelp('My location').replace('Location is off. ','');
  },30000);
  watch=navigator.geolocation.watchPosition(position => {
    if (token!==generation) return;
    clearTimeout(gpsSlowTimer);
    const first=!lastPosition;
    lastPosition=position;
    waypoints.setFix(position);
    wind.update(position.coords.latitude,position.coords.longitude);
    displayPosition(position, first && !controller && !questionGPS);
    questions.render();
  }, error => {
    if (token!==generation) return;
    if (error.code===1) {
      gpsWanted=false;
      stopGPS();
      noteText('gps').textContent =locationHelp('My location');
      return;
    }
    // Timeouts and "position unavailable" happen under timber or in canyons. Keep the dot if there is one, and keep the watch.
    if (lastPosition) { if (!$('gps').textContent.includes('Weak GPS')) $('gps').textContent+=' · Weak GPS, still looking.'; return; }
    if (highAccuracy && !retried) {
      retried=true;
      const privateQuery=questionGPS;
      stopGPS();
      questionGPS=privateQuery;
      startGPS(false);
      return;
    }
    noteText('gps').textContent ='No location fix yet. Move to where you can see more sky, then tap My location.';
  },{enableHighAccuracy:highAccuracy,maximumAge:5000,timeout:30000});
}
// iPhone and Android can stop a page's GPS while it is in the background or frozen, sometimes without an error.
// When the page is showing again, start a fresh watch if the owner still wants their location.
function resumeSoloGPS() {
  if (document.hidden || !gpsWanted || controller) return;
  // visibilitychange and pageshow often both fire on return; restart only once.
  if (Date.now()-lastSoloResume<2000) return;
  lastSoloResume=Date.now();
  // Coming back to the same page (not a frozen one being restored) with a fresh fix: leave the running watch alone.
  if (watch!==null && lastPosition && Date.now()-lastPosition.timestamp<15000) return;
  if (watch!==null) { navigator.geolocation.clearWatch(watch); watch=null; }
  const privateQuery=questionGPS;
  startGPS(gpsAccuracy);
  questionGPS=privateQuery;
}
document.addEventListener('visibilitychange',()=>{ if (!document.hidden) resumeSoloGPS(); });
window.addEventListener('pageshow',resumeSoloGPS);
const SavedTiles = L.GridLayer.extend({
  createTile(coords,done) {
    const image=document.createElement('img');
    const key=tileKey(this.options.areaId,coords);
    result(db.transaction('tiles').objectStore('tiles').get(key)).then(blob => {
      if (!blob) throw Error('Missing tile');
      const url=URL.createObjectURL(blob);
      image.onload=()=>{URL.revokeObjectURL(url);done(null,image);};
      image.onerror=()=>{URL.revokeObjectURL(url);done(Error('Unreadable tile'),image);};
      image.src=url;
    }).catch(error=>done(error,image));
    return image;
  }
});
// Saved maps never delete themselves, but HuntLinq asks for a fresh download every 90 days so topo and public land
// stay current, and warns two weeks ahead. It also asks the browser to keep saved maps when the phone is short on space.
const DAY=86400000, REFRESH_DAYS=90, WARN_DAYS=14;
function mapAgeNote(date, now=Date.now()) {
  const left=Math.ceil((date+REFRESH_DAYS*DAY-now)/DAY);
  if (left<=0) return 'This saved map is over 90 days old. Download it again with signal so topo and public land are current.';
  if (left<=WARN_DAYS) return 'This saved map reaches 90 days old in '+left+' day'+(left===1?'':'s')+'. Download it again with signal before your trip.';
  return '';
}
async function keepMaps() {
  try { return await navigator.storage?.persisted?.() || await navigator.storage?.persist?.() || false; } catch { return null; }
}
async function showStorage() {
  const shown=area, kept=await keepMaps(), age=mapAgeNote(shown.date);
  if (!viewing || area!==shown) return;
  const note=$('storageNote');
  note.querySelector('span').textContent=(age?age+' ':'')+(kept===true
    ? 'Saved maps are kept on this phone until you delete them.'
    : kept===false ? 'Tip: add HuntLinq to your home screen so the phone keeps saved maps.' : '');
  $('redownload').hidden=!age; note.hidden=!note.querySelector('span').textContent;
}
function showSaved() {
  viewing=true; listAreas(); rememberLast(area.id).catch(()=>{}); waypoints.show(); onlineTiles.remove(); aerialOnline.remove(); footprint.remove(); localTiles?.remove();
  const bounds=L.latLngBounds(area.bounds);
  map.setMinZoom(12); map.setMaxBounds(bounds.pad(0.15));
  map.fitBounds(bounds,{maxZoom:15,animate:false});
  localTiles=new SavedTiles({areaId:area.id,bounds,noWrap:true,minZoom:12,maxNativeZoom:16,maxZoom:18,attribution}).addTo(map);
  localTiles.on('tileerror',()=>{if(viewing)noteText('status').textContent ='A saved tile is missing or unreadable. Download this area again before leaving coverage.';});
  footprint.setBounds(bounds).addTo(map); applyBase();
  parcels.remove().clearLayers();
  $('landToggle').checked=true;
  $('landLabel').textContent='Show saved public land';
  if (area.publicLand?.length) {
    parcels.addData({type:'FeatureCollection',features:area.publicLand}).addTo(map);
    noteText('landNote').textContent =area.publicLand.some(f=>!f.properties?.Pub_Access)
      ? 'USGS public land, saved before access details were added. Download this area again to see which land is open, restricted or closed.'
      : 'USGS public land · Tap a parcel for details. Verify hunting access locally.';
    noteText('landNote').append(landLegend('topo'));
  } else {
    noteText('landNote').textContent =area.publicLand ? 'USGS returned no mapped public parcels in this area.'
      : 'Topo only. Download this area again with public-land boundaries to see them offline.';
  }
  noteText('status').textContent =area.state+' · Saved topo · '+(area.bytes/1048576).toFixed(1)+' MB · '+new Date(area.date).toLocaleDateString()+(areas.length>1?' · '+areas.length+' areas saved':'');
  if (lastPosition) displayPosition(lastPosition,false);
  else if (watch===null) noteText('gps').textContent ='Tap My location for private GPS.';
  controls(); void showStorage();
}
function choose() {
  parcels.remove().clearLayers();
  $('landLabel').textContent='Include public-land boundaries';
  $('landToggle').checked=true;
  viewing=false; waypoints.show(); gpsWanted=false; stopGPS(); noteText('gps').textContent =''; $('storageNote').hidden=true;
  localTiles?.remove(); map.setMaxBounds(null); map.setMinZoom(5);
  applyBase(); listAreas(); controls(); updatePlan();
}
const samePlan=(a,b)=>a.state===b.state && L.latLngBounds(a.bounds).equals(L.latLngBounds(b.bounds),1e-9);
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function discardPending() {
  if (!pending) return;
  const tx=db.transaction(['meta','tiles'],'readwrite'), done=finished(tx);
  tx.objectStore('tiles').delete(tileRange(pending.id)); tx.objectStore('meta').delete('pending');
  await done; pending=null;
}
async function savePending(job) {
  const tx=db.transaction('meta','readwrite'), done=finished(tx);
  tx.objectStore('meta').put(job,'pending'); await done; pending=job;
}
// Each tile gets its own timeout and up to three attempts. Tiles are saved as they arrive, so an
// interrupted download resumes where it stopped. The download only gives up after 45 s with no progress.
async function fetchTile(tile, signal) {
  let lastError;
  for (let attempt=0; attempt<3; attempt++) {
    if (attempt) await wait(attempt*1000);
    if (signal.aborted) throw Error('Interrupted');
    const request=new AbortController(), stop=()=>request.abort(), timer=setTimeout(stop,20000);
    signal.addEventListener('abort',stop);
    try {
      const response=await fetch(L.Util.template(topo,tile),{signal:request.signal,credentials:'omit'});
      if (!response.ok) throw Error('Tile unavailable');
      const blob=await response.blob();
      if (!blob.size || !blob.type.startsWith('image/')) throw Error('Tile unavailable');
      const image=new Image(), url=URL.createObjectURL(blob);
      try {
        image.src=url; await image.decode();
        if (image.naturalWidth!==256 || image.naturalHeight!==256) throw Error('Invalid tile');
      } finally { URL.revokeObjectURL(url); }
      return blob;
    } catch (error) { lastError=error; }
    finally { clearTimeout(timer); signal.removeEventListener('abort',stop); }
  }
  throw lastError;
}
async function download(resume=false) {
  if (controller) return;
  if (resume ? !pending : !plan) return;
  const active=new AbortController(); controller=active;
  let job, loadingLand=false, progressAt=Date.now(), failure;
  controls();
  const stall=setInterval(()=>{ if (Date.now()-progressAt>STALL) active.abort(); },5000);
  try {
    if (pending && (resume===true || (plan && samePlan(pending,plan) && pending.includeLand===$('landToggle').checked))) job=pending;
    else {
      await discardPending();
      if (areas.length>=MAX_AREAS) throw Object.assign(Error('Too many areas'),{full:true});
      const estimate=plan.tiles.length*35*1024;
      const quota=await navigator.storage?.estimate?.().catch(()=>null);
      if (quota?.quota && quota.usage+estimate>quota.quota*0.9) throw Object.assign(Error('Storage full'),{full:true});
      job={id:'a'+Date.now().toString(36), state:plan.state, bounds:plan.bounds.map(p=>[p.lat,p.lng]), tiles:plan.tiles,
        includeLand:$('landToggle').checked, publicLand:null, bytes:0};
      await savePending(job);
    }
    if (job.includeLand && !job.publicLand) {
      loadingLand=true;
      noteText('status').textContent ='Downloading public-land boundaries…';
      const data=await downloadPublicLand(L.latLngBounds(job.bounds),active.signal);
      job={...job, publicLand:data.features, landBytes:data.bytes};
      await savePending(job); loadingLand=false; progressAt=Date.now();
    }
    const tx0=db.transaction('tiles');
    const [keys,blobs]=await Promise.all([result(tx0.objectStore('tiles').getAllKeys(tileRange(job.id))),result(tx0.objectStore('tiles').getAll(tileRange(job.id)))]);
    const have=new Set(keys);
    const todo=job.tiles.filter(t=>!have.has(tileKey(job.id,t)));
    let saved=job.tiles.length-todo.length, next=0, bytes=blobs.reduce((n,b)=>n+(b?.size||0),0);
    $('progress').max=job.tiles.length; $('progress').value=saved;
    noteText('status').textContent =(saved?'Resuming download · '+saved+' of '+job.tiles.length+' tiles already saved.':'Downloading the outlined area.');
    async function worker() {
      try {
        while (next<todo.length && !active.signal.aborted) {
          const tile=todo[next++];
          const blob=await fetchTile(tile,active.signal);
          bytes+=blob.size;
          if (bytes+(job.landBytes||0)>48*1048576) throw Error('Area exceeds storage limit');
          const tx=db.transaction('tiles','readwrite'), done=finished(tx);
          tx.objectStore('tiles').put(blob,tileKey(job.id,tile)); await done;
          saved++; progressAt=Date.now(); $('progress').value=saved;
        }
      } catch(error) { failure ??= error; active.abort(); }
    }
    await Promise.all([worker(),worker(),worker(),worker()]);
    if (failure || active.signal.aborted) throw failure || Error('Interrupted');
    $('cancel').disabled=true;
    const info={state:job.state,bounds:job.bounds,count:job.tiles.length,publicLand:job.publicLand??undefined,bytes:bytes+(job.landBytes||0),date:Date.now()};
    const tx=db.transaction(['meta'],'readwrite'), complete=finished(tx);
    const meta=tx.objectStore('meta'); meta.put(info,job.id); meta.delete('pending'); meta.put(job.id,'last');
    await complete;
    pending=null;
    area=await readAreas(); if (area?.id!==job.id) area=areas.find(a=>a.id===job.id)||area;
    showSaved();
  } catch(error) {
    noteText('status').textContent =error?.full
      ? (areas.length>=MAX_AREAS?'This device already holds '+MAX_AREAS+' saved areas. Delete one to save another.':'Not enough device storage for this area. Delete a saved area and retry.')
      : (loadingLand?'Download incomplete. Retry the boundaries or uncheck them for topo only.':'Download incomplete. Tap Resume download when you have signal; tiles already saved are kept.')
        +(areas.length?' Your saved areas are still available.':'');
  } finally {
    clearInterval(stall); controller=null; controls(); $('cancel').disabled=false;
    if (!viewing) { const message=$('status').textContent; updatePlan(); noteText('status').textContent =message; }
  }
}

$('locate').onclick=()=>{
  questionGPS=false;
  if (watch!==null && lastPosition && Date.now()-lastPosition.timestamp<30000) { displayPosition(lastPosition,true); return; }
  // Not running, or running without a recent fix (for example after iPhone's one-time "Allow Once" ran out): start a fresh watch.
  if (watch!==null) { navigator.geolocation.clearWatch(watch); watch=null; }
  startGPS();
};
$('redownload').onclick=()=>{
  const bounds=L.latLngBounds(area.bounds);
  choose(); map.setView(bounds.getCenter(),map.getZoom(),{animate:false});
  noteText('status').textContent ='Same area selected. With signal, tap Download to save it again; your waypoints stay.';
};
$('stopGps').onclick=()=>{gpsWanted=false;stopGPS();noteText('gps').textContent ='GPS off.';};
$('landToggle').onchange=()=>{
  if (viewing && area.publicLand?.length) {
    if ($('landToggle').checked) parcels.addTo(map); else parcels.remove();
  }
};
$('groupToggle').onchange=showGroup;
$('areaSize').onchange=updatePlan;
$('cancel').onclick=()=>controller?.abort();
$('download').onclick=()=>download();
$('choose').onclick=choose;
$('saved').onclick=async()=>{area=await readAreas();if(area)showSaved();else choose();};
$('resume').onclick=()=>{ if (pending) { if (!viewing) map.fitBounds(L.latLngBounds(pending.bounds),{animate:false}); download(true); } };
$('areaList').onchange=async()=>{ const id=$('areaList').value; await readAreas(); const pick=areas.find(a=>a.id===id); if (pick) { area=pick; showSaved(); } };
$('delete').onclick=async()=>{
  if (!confirm('Delete '+label(area)+' from this device?')) return;
  try {
    const tx=db.transaction(['meta','tiles'],'readwrite'), complete=finished(tx);
    tx.objectStore('meta').delete(area.id);tx.objectStore('tiles').delete(tileRange(area.id));
    await complete;area=await readAreas();if(area)showSaved();else choose();
  } catch { noteText('status').textContent ='Could not delete the saved area. Try again.'; }
};
map.on('moveend',updatePlan);
window.addEventListener('pagehide',()=>{stopGPS();controller?.abort();});
// First open: ask in plain words whether to show the hunter on the map, instead of leaving them at a region-wide view.
// Not shown once location is allowed or after Not now. Nothing is asked of the phone until they tap the button.
function offerLocation() {
  let declined=false; try { declined=localStorage.getItem('huntlinqLocAsk')==='no'; } catch {}
  if (declined || watch!==null || !navigator.geolocation) return;
  $('locAsk').hidden=false;
}
$('locAskYes').onclick=()=>{ $('locAsk').hidden=true; $('locate').click(); };
$('locAskNo').onclick=()=>{ $('locAsk').hidden=true; try { localStorage.setItem('huntlinqLocAsk','no'); } catch {} };
if (navigator.permissions?.query) navigator.permissions.query({name:'geolocation'}).then(r=>{ if (r.state!=='granted') offerLocation(); }).catch(offerLocation);
else offerLocation();
// With no group yet, the buttons to start or join one sit under the map; in a group, the way back to the group map does.
let inGroup=false, groupName='';
try { const saved=JSON.parse(localStorage.getItem('huntlinkGroup')); inGroup=!!saved?.g; groupName=String(saved?.name||''); } catch {}
$('groupMapLink').hidden=!inGroup; $('groupBar').hidden=inGroup;
if (groupName) { $('groupLabel').textContent=groupName; $('groupLabel').hidden=false; }
try { const note=sessionStorage.getItem('huntlinkNote'); if (note) { sessionStorage.removeItem('huntlinkNote'); noteText('soloNote').textContent=note; $('soloNote').hidden=false; } } catch {}
try {
  const viewer=new URL('./offline.html',location.href).href;
  const registration=await navigator.serviceWorker.getRegistration(viewer) || await navigator.serviceWorker.register('./sw.js');
  // Older installations have a worker that doesn't save the offline viewer.
  if (!registration.active || !await caches.match(viewer)) {
    if (registration.active && !registration.installing && !registration.waiting) await registration.update();
    const candidate=registration.installing || registration.waiting || registration.active;
    if (!candidate) throw Error('Offline setup failed');
    await new Promise((resolve,reject)=>{
      const check=()=>{
        if(candidate.state==='activated' || candidate.state==='redundant'){
          candidate.removeEventListener('statechange',check);
          if(candidate.state==='activated')resolve();else reject(Error('Offline setup failed'));
        }
      };
      candidate.addEventListener('statechange',check);check();
    });
    if (!await caches.match(viewer)) throw Error('Offline shell unavailable');
  }
  const open=indexedDB.open('huntlink-topo:'+new URL('.',viewer).pathname,2);
  open.onupgradeneeded=()=>{for(const name of ['meta','tiles'])if(!open.result.objectStoreNames.contains(name))open.result.createObjectStore(name);};
  db=await result(open);
  states=await (await fetch('./offline-states.json')).json();
  area=await readAreas();
  showGroup();
  window.addEventListener('storage',e=>{if (!e.key || e.key==='huntlinkLastKnown') showGroup();});
  window.addEventListener('pageshow',showGroup);
  setInterval(showGroup,60000);
  if (area) showSaved(); else choose();
  map.on('moveend',()=>{ if (!viewing) try { const c=map.getCenter(); localStorage.setItem('huntlinkView',JSON.stringify([+c.lat.toFixed(5),+c.lng.toFixed(5),map.getZoom()])); } catch {} });
  // If this phone already allowed location, show the GPS dot right away (nothing is asked and nothing leaves the phone).
  navigator.permissions?.query({name:'geolocation'}).then(r=>{ if (r.state==='granted' && watch===null && !controller) startGPS(); }).catch(()=>{});
} catch {
  noteText('status').textContent ='Offline storage is unavailable. Open HuntLinq online in a browser with device storage enabled and try again.';
}

// Notices on the map: small pills, one at a time (most important first), each with × to dismiss.
// A dismissed notice stays away until its words change.
{
  // An old saved map's age warning (with its Download again button) comes before the routine status line.
  const order = () => ['soloNote', 'returnInfo', 'gps', ...($('redownload').hidden ? ['status', 'storageNote'] : ['storageNote', 'status']), 'landNote'].map($);
  const closeFor = { soloNote: 'dismissSoloNote', returnInfo: 'dismissReturn', gps: 'dismissGps', status: 'dismissStatus', storageNote: 'dismissStorage', landNote: 'dismissLand' };
  const quiet = /^(Opening maps…|Maps you look at with signal|Your blue dot is on the map\. Private|Tap My location for private GPS\.|GPS off\.)/;
  const words = el => (el.querySelector('.noteText')||el).textContent.trim();
  const dismissed = () => { try { return JSON.parse(localStorage.getItem('huntlinqNotesOff') || '[]'); } catch { return []; } };
  let queued = false;
  const sync = () => {
    queued = false;
    const off = dismissed();
    let shown = false;
    for (const el of order()) {
      const text = words(el);
      const skip = el.hidden || !text || quiet.test(text) || off.includes(text);
      el.classList.toggle('noteOff', shown || skip);
      if (!skip && !shown) shown = true;
    }
  };
  const queue = () => { if (!queued) { queued = true; queueMicrotask(sync); } };
  for (const el of order()) {
    new MutationObserver(queue).observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    $(closeFor[el.id]).onclick = () => {
      const list = dismissed().filter(t => t !== words(el)); list.push(words(el));
      try { localStorage.setItem('huntlinqNotesOff', JSON.stringify(list.slice(-20))); } catch {}
      sync();
    };
  }
  sync();
}
new ResizeObserver(()=>{const n=$('mapNotes');if(n)map.getContainer().style.setProperty('--notes-clearance',(n.offsetHeight?n.offsetHeight+8:0)+'px');}).observe($('mapNotes'));
