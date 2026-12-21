// The permission check never requests a position. Only a tap can retry the original action.
function createLocationGuide(container, retry, canReload) {
  container.innerHTML=`
    <div class="guideTitle"><strong role="status"></strong><button type="button" class="noteX" aria-label="Dismiss location help">×</button></div>
    <button type="button" id="findLocation" class="primary">Find location</button>
    <ol id="locationSteps" hidden></ol>
    <button type="button" id="retryLocation" class="primary" hidden></button>
    <button type="button" id="reloadLocation" class="primary" hidden>Reload map</button>
    <details hidden><summary>Still blocked?</summary><p></p></details>`;
  const get=selector=>container.querySelector(selector);
  const find=get('#findLocation'), steps=get('ol'), more=get('details');
  const action=get('#retryLocation'), reload=get('#reloadLocation'), title=get('strong');
  let session=null, serial=0;
  function instructions() {
    const ua=navigator.userAgent;
    const home=navigator.standalone===true||matchMedia('(display-mode: standalone)').matches;
    const apple=/iPhone|iPad|iPod/.test(ua)||(/Macintosh/.test(ua)&&navigator.maxTouchPoints>1);
    if(apple){
      const browser=/CriOS/.test(ua)?'Chrome':/FxiOS/.test(ua)?'Firefox':'Safari Websites';
      const settings='Settings → Privacy & Security → Location Services';
      const site='In Safari, open huntlinq.com. Tap the page menu beside the address → Website Settings → Location → Allow.';
      if(home||browser!=='Safari Websites')return [
        home?'Home Screen':'iPhone or iPad',
        ['Open '+settings+'.','Turn on Location Services. Tap '+(home?'HuntLinq if listed, otherwise Safari Websites':browser)+'.','Choose While Using the App. Turn on Precise Location if available.'],
        home?site+' Return to the Home Screen icon.':'Check location access in '+browser+' for huntlinq.com.'];
      return ['Safari',['Tap the page menu beside the address.','Open Website Settings.','Tap Location → Allow.'],
        'Open '+settings+'. Turn it on. Tap Safari Websites → While Using the App. Enable Precise Location if available.'];
    }
    if(/Android/.test(ua)){
      const browser=/SamsungBrowser/.test(ua)?'Samsung Internet':/Firefox/.test(ua)?'Firefox':/EdgA/.test(ua)?'Edge':'Chrome';
      const site=['Open huntlinq.com in '+browser+'. Tap the icon beside the address.','Tap Permissions → Location → Allow.'];
      const system=['Open Settings → Location. Turn on location.','Tap App location permissions → '+(home?'HuntLinq if listed, otherwise ':'')+browser+'.','Allow only while using the app.'];
      return home?['Android Home Screen',system,site.join(' ')]:[browser+' on Android',site,system.join(' ')];
    }
    return ['your browser',['Open the site controls beside the address.','Allow location for HuntLinq in your browser settings.'],'Check that your computer allows location access for this browser.'];
  }
  function close(){
    session=null;
    container.hidden=true;
  }
  function draw(){
    const {share,expanded,granted,stale}=session;
    const [device,items,extra]=instructions();
    const show=expanded&&!granted&&!stale;
    title.textContent=stale?'Reload, then tap '+(share?'Start sharing':'My location')+'.':
      granted?'Location allowed':show?'Allow location · '+device:'Location blocked';
    steps.hidden=more.hidden=!show;
    find.hidden=expanded||granted||stale;
    reload.hidden=!stale;
    action.hidden=stale||(!expanded&&!granted);
    action.textContent=share?'Share my location':'Show my location';
    if(show){
      steps.replaceChildren(...items.map(text=>{
        const li=document.createElement('li');li.textContent=text;return li;
      }));
      get('p').textContent=extra;
    }
    container.scrollTop=0;
    if(!container.classList.contains('soloGuide'))container.parentElement.scrollTop=0;
  }
  async function check(afterDenial=false){
    if(!session||document.hidden||container.hidden)return;
    const current=session, id=++serial;
    try{
      const permission=await navigator.permissions?.query({name:'geolocation'});
      if(!permission||session!==current||serial!==id||document.hidden)return;
      const allowed=permission.state==='granted';
      if(!allowed)current.stale=false;
      // WebKit may keep rejecting GPS after Settings reports a grant. Only offer
      // a reload after an actual rejection, never merely on return from Settings.
      else if(afterDenial&&canReload())current.stale=true;
      if(current.granted!==allowed||afterDenial){
        current.granted=allowed;
        draw();
      }
    }catch{} // Keep manual steps and retry when the Permissions API is unavailable.
  }
  find.onclick=()=>{
    session.expanded=true;
    draw();
    action.focus({preventScroll:true});
  };
  action.onclick=()=>{
    if(!session||action.hidden)return;
    const share=session.share;
    close();
    retry(share);
  };
  reload.onclick=()=>{if(session?.stale&&canReload())location.reload();};
  get('.noteX').onclick=close;
  for(const event of ['focus','pageshow','visibilitychange']){
    (event==='visibilitychange'?document:window).addEventListener(event,()=>check());
  }
  return {close,blocked(share=false,repeated=false){
    session={share,expanded:repeated,granted:false,stale:false};
    more.open=repeated;
    container.hidden=false;
    draw();
    void check(true);
  }};
}
