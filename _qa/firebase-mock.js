let removeError=null, deferredWrite=null, failWrite=false, lagWrite=false;
let now=1000000, tick, gps, gpsError, running=false, arms=0, records=[], listeners={}, removals=[], events=[], delayDelete, held=false;
const answers=[], ok=(v,label)=>{if(!v)throw Error(label);answers.push(label)}, flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve()};
Date.now=()=>now;
function advanceTime(ms){now+=ms;}
const setInterval=fn=>tick=fn, app={}, getAuth=()=>({authStateReady:async()=>{}}),getDatabase=()=>({}),ref=(_,s)=>s;
const signInAnonymously=async a=>a.currentUser={uid:'synthetic'},signOut=async a=>a.currentUser=null;
const set=async(path,v)=>{if(path.startsWith('members/')&&v!=='test-only')throw Object.assign(Error(),{code:'PERMISSION_DENIED'});if(path.startsWith('locations/')){if(failWrite)throw Error('test write'); records.push(v); if(lagWrite)await new Promise(r=>deferredWrite=r)}};
const remove=async path=>{removals.push(path);if(removeError)throw Object.assign(Error(),{code:removeError});if(held)await new Promise(r=>delayDelete=r)};
const updates=[],update=async(_,v)=>{updates.push(v)};
const serverTimestamp=()=>now,get=async()=>({val:()=>null,exists:()=>false}),onDisconnect=()=>({remove:async()=>{arms++}});
let denyGroup, speech;
window.SpeechRecognition=class {
 constructor(){speech=this;}
 start(){}
 stop(){this.onend();}
 abort(){this.onend();}
};
const onValue=(k,fn,denied)=>{if(k==='locations')denyGroup=denied;listeners[k]=v=>fn({val:()=>v});if(k==='.info/connected')listeners[k](true);return ()=>delete listeners[k]};
let polls=[],pollOk,wakeRequests=0,wakeReleases=0;
Object.defineProperty(navigator,'geolocation',{value:{watchPosition:(s,e)=>{gps=s;gpsError=e;running=true;return 1},clearWatch:()=>running=false,getCurrentPosition:(s,e,o)=>{pollOk=s;polls.push(o)}}});
Object.defineProperty(navigator,'wakeLock',{configurable:true,value:{request:async()=>{wakeRequests++;return {release:async()=>{wakeReleases++},addEventListener(){}}}}});
localStorage.clear();

const readWaypoints=async()=>[{id:1,name:'Prado Creek',lat:.02,lng:0},{id:2,name:'Truck',lat:.01,lng:0}];
