// Run only via text-invite-e2e.mjs --permissions with the isolated Firebase emulators.
import {webkit,devices} from 'playwright';

export async function checkSharingPrompt({APP,browser,db,ok,shot}){
 const apple=await webkit.launch();
 try{
  for(const home of [false,true])for(const [platform,engine,device] of [['Android',browser,'Pixel 7'],['iPhone',apple,'iPhone 13']]){
   const os=platform+(home?'-Home':'');
   const {defaultBrowserType,...profile}=devices[device];
   const phone=async (granted,serviceWorkers='block')=>{
    const ctx=await engine.newContext({...profile,serviceWorkers,permissions:granted?['geolocation']:[],
     geolocation:{latitude:45.002,longitude:-115,accuracy:6}});
    await ctx.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
    if(home)await ctx.addInitScript(apple=>{
     if(apple)Object.defineProperty(navigator,'standalone',{value:true});
     else{
      const media=window.matchMedia.bind(window);
      window.matchMedia=q=>q==='(display-mode: standalone)'?{matches:true}:media(q);
     }
    },platform==='iPhone');
    await ctx.addInitScript(()=>{
     const watch=navigator.geolocation.watchPosition.bind(navigator.geolocation);
     window.requests=0;
     navigator.geolocation.watchPosition=(success,error,options)=>{
      window.requests++;
      return watch(pos=>{
       // Playwright WebKit 2413 multiplies the injected millisecond timestamp by 1000.
       // Convert just that synthetic unit mismatch. Keep the browser permission decision.
       const ms=pos.timestamp/1000;
       const amplified=Math.abs(Date.now()-ms)<60000;
       success(amplified?{coords:pos.coords,timestamp:ms}:pos);
      },error,options);
     };
    });
    return ctx;
   };
   const tab=async (ctx,url)=>{
    const p=await ctx.newPage();p.setDefaultTimeout(13000);
    p.on('pageerror',e=>ok(false,os+' error '+e.message));
    await p.goto(url);
    return p;
   };
   const check=(x,m)=>ok(x,os+' '+m);
   const privateCtx=await phone(false,'allow'),solo=await tab(privateCtx,APP);
   await solo.waitForSelector('#startGroupLink');
   await solo.tap('#locate');
   await solo.waitForSelector('#findLocation:visible,#locAskYes:visible');
   if(await solo.isVisible('#locAskYes'))await solo.tap('#locAskYes');
   await solo.tap('#findLocation');
   check(await solo.innerText('#retryLocation')==='Show my location','solo denial stays private');
   await shot({page:solo},os+'-solo');
   await solo.tap('#locationGuide .noteX');
   await solo.evaluate(()=>Object.defineProperty(navigator,'permissions',{configurable:true,value:undefined}));
   await solo.tap('#locate');await solo.tap('#locAskYes');await solo.tap('#findLocation');
   const count=await solo.evaluate(()=>window.requests);
   await solo.evaluate(()=>window.dispatchEvent(new Event('pageshow')));
   check(await solo.isVisible('#retryLocation')&&await solo.evaluate(()=>window.requests)===count,'no Permissions API keeps manual retry without GPS');
   await solo.tap('#locationGuide summary');
   check(await solo.isVisible('#locationGuide details p'),'additional help available on demand');
   await privateCtx.close();
   const host=await phone(true),a=await tab(host,APP);
   await a.waitForSelector('#startGroupLink');
   check(await a.evaluate(()=>window.requests===0&&document.getElementById('locAsk').hidden),'solo landing stays private');
   await a.tap('#startGroupLink');await a.waitForFunction(()=>window.huntlinkReady);
   await a.fill('#createName','Sam');await a.tap('#createGo');
   await a.waitForSelector('#shareInvite:enabled');await a.waitForSelector('#hostShare');
   const link=await a.inputValue('#inviteLink');
   const g=await a.evaluate(()=>JSON.parse(localStorage.getItem('huntlinkGroup')).g);
   const spots=async()=>Object.values(await db('groups/'+g+'/locations')||{});
   await shot({page:a},os+'-organizer');
   check(!await a.isVisible('#joinedCard')&&await a.evaluate(()=>!window.requests),'one organizer prompt without GPS');
   await a.tap('#hostLater');await a.reload();await a.waitForSelector('#app:not([hidden])');
   check(await a.isHidden('#joinedCard')&&await a.evaluate(()=>!window.requests),'Maybe later persists across reload');
   await a.close();
   const returning=await tab(host,APP);
   await returning.waitForSelector('#joinedShare');
   check(await returning.evaluate(()=>!window.requests),'new tab prompts a returning member even with GPS allowed');
   await returning.tap('#joinedShare');
   await returning.waitForFunction(()=>document.querySelector('#fieldState').innerText.startsWith('Sharing live'));
   check((await spots()).some(x=>x.name==='Sam'),'pre-granted permission publishes after tap');
   await returning.tap('#share');await returning.waitForFunction(()=>document.querySelector('#fieldState').innerText==='Sharing off');
   await returning.reload();await returning.waitForSelector('#app:not([hidden])');
   check(await returning.isHidden('#joinedCard')&&!(await spots()).length,'stop removes location without another prompt');
   const guest=await phone(false),p=await tab(guest,link);
   await p.waitForSelector('#joinGo:enabled');await p.fill('#joinName','Alex');await p.tap('#joinGo');
   await p.waitForSelector('#joinedShare');await shot({page:p},os+'-prompt');
   check(await p.evaluate(()=>!window.requests&&['joinedShare','joinedClose'].every(id=>{
    const b=document.getElementById(id).getBoundingClientRect();return b.height>=44&&b.bottom<=innerHeight;
   })),'join offers both choices without requesting GPS');
   await p.tap('#joinedShare');
   await p.waitForSelector('#findLocation');
   await shot({page:p},os+'-blocked');
   check(await p.isHidden('#locationSteps')&&await p.getAttribute('#share','aria-pressed')==='false'&&!(await spots()).length,'denial shows compact help and no location');
   await p.tap('#findLocation');
   const steps=await p.innerText('#locationSteps');
   check(steps.includes(home?'HuntLinq':platform==='Android'?'Permissions':'Website Settings')&&await p.innerText('#retryLocation')==='Share my location','device-specific instructions and explicit share');
   await shot({page:p},os+'-steps');
   check(await p.evaluate(()=>{const b=document.querySelector('#retryLocation').getBoundingClientRect();return b.height>=44&&b.bottom<=innerHeight&&window.requests===1}),'reviewing steps never starts GPS and retry fits');
   await p.tap('#retryLocation');await p.waitForSelector('#retryLocation');
   check(await p.evaluate(()=>window.requests===2&&document.querySelector('#locationGuide details').open)&&!(await spots()).length,'denied retry stays private and reveals help');
   const restore=async action=>{
    const before=await p.evaluate(()=>window.requests);
    await guest.grantPermissions(['geolocation']);
    await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForFunction(()=>document.querySelector('#locationGuide strong').textContent==='Location allowed');
    check(await p.evaluate(()=>window.requests)===before&&!(await spots()).length,'return checks permission without GPS or sharing');
    await shot({page:p},os+'-allowed');
    await p.tap('#retryLocation');
    await p.waitForFunction(()=>!document.querySelector('#reloadLocation').hidden||
     document.querySelector('#fieldState').innerText.startsWith('Sharing live')||
     document.querySelector('#status').textContent.startsWith('Sharing off'));
    if(await p.isVisible('#reloadLocation')){
     await shot({page:p},os+'-refresh');
     await Promise.all([p.waitForEvent('load'),p.tap('#reloadLocation')]);
     await p.waitForSelector('#app:not([hidden])');
     check(await p.evaluate(()=>!window.requests)&&!(await spots()).length,'reloading stale permission does not start GPS');
     await p.tap(action);
    }
   };
   await restore('#share');
   await p.waitForFunction(()=>document.querySelector('#fieldState').innerText.startsWith('Sharing live'));
   check((await spots()).some(x=>x.name==='Alex'),'retry after permission change publishes');
   await p.reload();await p.waitForSelector('#resumeCard');
   check(await p.isHidden('#joinedCard')&&await p.evaluate(()=>!window.requests),'resume choice takes precedence');
   await p.tap('#resumeStop');await p.waitForFunction(()=>document.querySelector('#fieldState').innerText==='Sharing off');
   await guest.clearPermissions();await guest.grantPermissions([]);
   // Establish a previously denied permission on a fresh document.
   await p.reload();await p.waitForSelector('#app:not([hidden])');
   await p.tap('#locate');await p.waitForSelector('#findLocation');
   await restore('#locate');
   await p.waitForFunction(()=>document.querySelector('#status').innerText.startsWith('Sharing off'));
   check(await p.getAttribute('#share','aria-pressed')==='false'&&!(await spots()).length,'private GPS retry never publishes');
   await guest.close();await host.close();
  }
 }finally{await apple.close()}
}
