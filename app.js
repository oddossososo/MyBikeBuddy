(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const DB_NAME = "mybikebuddy", DB_VERSION = 1, STORE = "rides";
  const FILTER_SIZE = 3, MAX_ACCURACY_METRES = 60, MAX_PLAUSIBLE_SPEED_MPS = 45;
  const SETTINGS_KEY = "mybikebuddy-region-v1";
  const settings = { countryOverride: "KP", speedUnit: "km/h", offlineMode: true, NorthKoreaEasterEgg: true };
  try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")); } catch {}
  const MPH_COUNTRIES = new Set(["US", "GB", "LR"]);
  const COUNTRY_NAMES = { KP:"North Korea", AU:"Australia", US:"United States", GB:"United Kingdom", CA:"Canada", NZ:"New Zealand", IE:"Ireland", LR:"Liberia" };
  const state = {
    active:false, watchId:null, startedAt:0, elapsedBeforePause:0, lastPosition:null,
    lastFixAt:0, gpsAccuracy:null, speedSamples:[], speedKmh:null, distanceM:0,
    maxKmh:0, timerId:null, db:null, rides:[], deferredInstall:null, mapCanvas:null, mapCtx:null, mapPoints:[], mapReady:false, mapZoom:1
  };
  function deviceCountry() {
    const languages = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ""];
    for (const language of languages) {
      try { const region = new Intl.Locale(language).region; if (region) return region.toUpperCase(); } catch {}
    }
    return null;
  }
  function countryCode() { return settings.countryOverride || deviceCountry() || "AU"; }
  function currentUnit() {
    if (settings.speedUnit === "km/h" || settings.speedUnit === "mph") return settings.speedUnit;
    return MPH_COUNTRIES.has(countryCode()) ? "mph" : "km/h";
  }
  function shownSpeed(kmh) { return currentUnit() === "mph" ? kmh * 0.6213711922 : kmh; }
  function shownDistance(metres) { return currentUnit() === "mph" ? metres / 1609.344 : metres / 1000; }
  function distanceUnitLabel() { return currentUnit() === "mph" ? "mi" : "km"; }
  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
    applyRegionSettings(); updateDisplay(); renderHistory();
  }
  function applyRegionSettings() {
    const code = countryCode(), unit = currentUnit();
    $("countrySelect").value = settings.countryOverride || "auto";
    $("unitSelect").value = settings.speedUnit;
    $("regionBadge").textContent = code + " · " + unit;
    $("regionNote").textContent = settings.countryOverride
      ? "Simulator override: " + (COUNTRY_NAMES[code] || code) + ". Device GPS location is not changed."
      : "Region preference: " + (COUNTRY_NAMES[code] || code) + ". Based on device language/region, not GPS.";
    $("northKoreaEasterEgg").hidden = !(code === "KP" && settings.NorthKoreaEasterEgg);
    $("speedUnit").textContent = unit.toUpperCase();
    $("distanceUnit").textContent = " " + distanceUnitLabel();
    $("averageUnit").textContent = " " + unit;
    $("maxUnit").textContent = " " + unit;
    $("speedScale").innerHTML = unit === "mph"
      ? "<span>0</span><span>9</span><span>19</span><span>28</span><span>37+</span>"
      : "<span>0</span><span>15</span><span>30</span><span>45</span><span>60+</span>";
  }
  const toRad = n => n * Math.PI / 180;
  function haversine(a,b) {
    const dLat=toRad(b.latitude-a.latitude), dLon=toRad(b.longitude-a.longitude);
    const x=Math.sin(dLat/2)**2+Math.cos(toRad(a.latitude))*Math.cos(toRad(b.latitude))*Math.sin(dLon/2)**2;
    return 6371000*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x));
  }
  function drawOwnMap() {
    const canvas=state.mapCanvas,ctx=state.mapCtx;
    if(!canvas||!ctx)return;
    const rect=canvas.getBoundingClientRect(),dpr=Math.max(1,window.devicePixelRatio||1);
    const width=Math.max(1,rect.width),height=Math.max(1,rect.height);
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.fillStyle="#10231f";ctx.fillRect(0,0,width,height);
    const step=40;ctx.lineWidth=1;ctx.strokeStyle="rgba(165,241,193,.075)";
    for(let x=(width/2)%step;x<width;x+=step){ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,height);ctx.stroke();}
    for(let y=(height/2)%step;y<height;y+=step){ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();}
    ctx.strokeStyle="rgba(165,241,193,.14)";ctx.beginPath();ctx.moveTo(width/2,0);ctx.lineTo(width/2,height);ctx.moveTo(0,height/2);ctx.lineTo(width,height/2);ctx.stroke();
    const latest=state.mapPoints[state.mapPoints.length-1];
    if(latest){
      const center={latitude:latest[0],longitude:latest[1]},latScale=111320,lonScale=111320*Math.cos(toRad(center.latitude));
      const project=p=>({x:width/2+(p[1]-center.longitude)*lonScale*state.mapZoom,y:height/2-(p[0]-center.latitude)*latScale*state.mapZoom});
      if(state.gpsAccuracy!=null){const radius=Math.min(Math.max(5,state.gpsAccuracy)*state.mapZoom,Math.max(width,height));ctx.beginPath();ctx.arc(width/2,height/2,radius,0,Math.PI*2);ctx.fillStyle="rgba(66,217,154,.10)";ctx.fill();ctx.strokeStyle="rgba(66,217,154,.55)";ctx.lineWidth=1.5;ctx.stroke();}
      if(state.mapPoints.length>1){ctx.beginPath();state.mapPoints.forEach((p,i)=>{const q=project(p);if(i===0)ctx.moveTo(q.x,q.y);else ctx.lineTo(q.x,q.y);});ctx.lineCap="round";ctx.lineJoin="round";ctx.strokeStyle="rgba(165,241,193,.18)";ctx.lineWidth=9;ctx.stroke();ctx.strokeStyle="#a5f1c1";ctx.lineWidth=3.5;ctx.stroke();}
      ctx.beginPath();ctx.arc(width/2,height/2,16,0,Math.PI*2);ctx.fillStyle="rgba(66,217,154,.20)";ctx.fill();ctx.beginPath();ctx.arc(width/2,height/2,8,0,Math.PI*2);ctx.fillStyle="#a5f1c1";ctx.fill();ctx.strokeStyle="#10231f";ctx.lineWidth=3;ctx.stroke();
      ctx.font="12px system-ui";ctx.fillStyle="#dff5e5";ctx.textAlign="left";ctx.fillText("YOU",width/2+20,height/2+4);
      const metres=100/state.mapZoom,nice=Math.pow(10,Math.floor(Math.log10(metres))),scaleValue=Math.max(1,Math.round(metres/nice))*nice,scalePx=scaleValue*state.mapZoom;
      ctx.strokeStyle="#a5f1c1";ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(18,height-22);ctx.lineTo(18+scalePx,height-22);ctx.moveTo(18,height-27);ctx.lineTo(18,height-17);ctx.moveTo(18+scalePx,height-27);ctx.lineTo(18+scalePx,height-17);ctx.stroke();
      ctx.font="10px monospace";ctx.fillStyle="#a5f1c1";ctx.textAlign="left";ctx.fillText(scaleValue>=1000?(scaleValue/1000)+" km":scaleValue+" m",18,height-31);
      ctx.font="11px monospace";ctx.textAlign="right";ctx.fillStyle="#9bb5a8";ctx.fillText("N ↑",width-16,22);
    } else {ctx.textAlign="center";ctx.fillStyle="#a5f1c1";ctx.font="14px system-ui";ctx.fillText("YOUR GPS MAP",width/2,height/2-8);ctx.fillStyle="#8ba295";ctx.font="11px system-ui";ctx.fillText("Start a ride to place your marker",width/2,height/2+16);ctx.fillText("Offline · no map tiles · no tracking upload",width/2,height/2+38);}
  }
  function updateRideMap(latitude,longitude,accuracy) {
    if(!state.mapReady)return;
    state.mapPoints.push([latitude,longitude]);if(state.mapPoints.length>1500)state.mapPoints.shift();
    state.gpsAccuracy=accuracy;drawOwnMap();
    $("mapStatus").textContent=accuracy==null?"GPS position":"GPS · ±"+Math.round(accuracy)+" m";
  }
  function initRideMap() {
    const el=$("rideMap");if(!el)return;
    state.mapCanvas=document.createElement("canvas");state.mapCanvas.className="own-map-canvas";
    state.mapCanvas.setAttribute("role","img");state.mapCanvas.setAttribute("aria-label","Offline GPS map showing your live position and recorded route");
    el.replaceChildren(state.mapCanvas);state.mapCtx=state.mapCanvas.getContext("2d");state.mapReady=!!state.mapCtx;
    if(!state.mapReady){el.textContent="Your browser could not start the built-in map.";return;}
    $("mapStatus").textContent="Offline map · waiting for GPS";
    $("mapZoomIn").addEventListener("click",()=>{state.mapZoom=Math.min(8,state.mapZoom*1.35);drawOwnMap();});
    $("mapZoomOut").addEventListener("click",()=>{state.mapZoom=Math.max(.25,state.mapZoom/1.35);drawOwnMap();});
    $("mapRecenter").addEventListener("click",drawOwnMap);
    if("ResizeObserver" in window)new ResizeObserver(drawOwnMap).observe(el);else window.addEventListener("resize",drawOwnMap);
    drawOwnMap();
  }
  function openDatabase() {
    return new Promise((resolve,reject)=>{
      if (!("indexedDB" in window)) return reject(new Error("IndexedDB is unavailable"));
      const request=indexedDB.open(DB_NAME,DB_VERSION);
      request.onupgradeneeded=()=>{
        const db=request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store=db.createObjectStore(STORE,{keyPath:"id",autoIncrement:true});
          store.createIndex("endedAt","endedAt");
        }
      };
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error||new Error("Could not open ride storage"));
    });
  }
  function dbRequest(mode,action) {
    return new Promise((resolve,reject)=>{
      const tx=state.db.transaction(STORE,mode), request=action(tx.objectStore(STORE));
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
      tx.onabort=()=>reject(tx.error||new Error("Storage transaction failed"));
    });
  }
  const elapsedSeconds=()=>state.active?Math.max(0,(Date.now()-state.startedAt)/1000):state.elapsedBeforePause;
  function formatDuration(seconds) {
    const total=Math.floor(seconds), h=Math.floor(total/3600), m=Math.floor((total%3600)/60), s=total%60;
    return h?[h,m,s].map(n=>String(n).padStart(2,"0")).join(":"):[m,s].map(n=>String(n).padStart(2,"0")).join(":");
  }
  function median(values) {
    if (!values.length) return null;
    const sorted=[...values].sort((a,b)=>a-b), mid=Math.floor(sorted.length/2);
    return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
  }
  function addSpeedSample(mps) {
    if (!Number.isFinite(mps)||mps<0||mps>MAX_PLAUSIBLE_SPEED_MPS) return;
    state.speedSamples.push(mps*3.6);
    if (state.speedSamples.length>FILTER_SIZE) state.speedSamples.shift();
    state.speedKmh=median(state.speedSamples);
    state.maxKmh=Math.max(state.maxKmh,state.speedKmh);
  }
  function setTrust(kind,label) {
    $("gpsTrustBadge").className="trust-badge trust-"+kind;
    $("gpsTrustBadge").textContent=label;
  }
  function updateDisplay() {
    if (state.active&&(!state.lastFixAt||Date.now()-state.lastFixAt>7000)) {
      state.speedKmh=null; setTrust("waiting","GPS stale");
      $("gpsMessage").textContent="No fresh GPS update. Speed is hidden rather than showing an old value.";
    }
    const duration=elapsedSeconds(), averageKmh=duration>0?(state.distanceM/duration)*3.6:0;
    $("speedValue").textContent=state.speedKmh===null?"--":shownSpeed(state.speedKmh).toFixed(1);
    $("durationValue").textContent=formatDuration(duration);
    $("distanceValue").textContent=shownDistance(state.distanceM).toFixed(2);
    $("averageValue").textContent=shownSpeed(averageKmh).toFixed(1);
    $("maxValue").textContent=shownSpeed(state.maxKmh).toFixed(1);
    $("speedBar").style.width=Math.min(100,(state.speedKmh||0)/60*100)+"%";
    $("gpsAccuracy").textContent=state.gpsAccuracy===null?"Accuracy —":"Accuracy "+Math.round(state.gpsAccuracy)+" m";
  }
  function setStatus(label,message) {
    $("rideStatus").innerHTML='<span class="status-dot"></span> '+label;
    $("gpsMessage").textContent=message;
  }
  function onPosition(position) {
    if (!state.active) return;
    const c=position.coords;
    if (!Number.isFinite(c.latitude)||!Number.isFinite(c.longitude)) return;
    const accuracy=Number.isFinite(c.accuracy)?c.accuracy:null;
    const current={latitude:c.latitude,longitude:c.longitude,timestamp:Number.isFinite(position.timestamp)?position.timestamp:Date.now(),accuracy};
    state.lastFixAt=Date.now();
    state.gpsAccuracy=accuracy;
    updateRideMap(c.latitude,c.longitude,accuracy);

    if (accuracy!==null&&accuracy>MAX_ACCURACY_METRES) {
      state.speedKmh=null;
      setTrust("uncertain","GPS uncertain");
      $("gpsMessage").textContent="GPS update received, but accuracy is "+Math.round(accuracy)+" m. Waiting for a clearer fix.";
      updateDisplay();
      return;
    }

    const nativeSpeed=Number.isFinite(c.speed)&&c.speed>=0?c.speed:null;
    let derivedSpeed=null;
    if (state.lastPosition) {
      const seconds=(current.timestamp-state.lastPosition.timestamp)/1000;
      if (seconds<=0) return;
      if (seconds<=20) {
        const metres=haversine(state.lastPosition,current);
        const plausibleDistance=MAX_PLAUSIBLE_SPEED_MPS*seconds+25;
        if (metres>Math.max(180,plausibleDistance)) {
          setTrust("uncertain","GPS jump");
          $("gpsMessage").textContent="A location jump was ignored. Waiting for stable GPS.";
          state.lastPosition=current;
          updateDisplay();
          return;
        }
        const noiseFloor=Math.max(1.2,((accuracy||10)+(state.lastPosition.accuracy||10))*0.10);
        if (metres>noiseFloor) {
          state.distanceM+=Math.max(0,metres-noiseFloor);
          derivedSpeed=metres/seconds;
        } else {
          derivedSpeed=0;
        }
      }
    }
    state.lastPosition=current;

    // Prefer coordinate-derived movement when native GPS speed is missing or stuck at zero.
    let chosenSpeed=nativeSpeed;
    if (derivedSpeed!==null && (nativeSpeed===null || (nativeSpeed<0.5 && derivedSpeed>=0.7))) {
      chosenSpeed=derivedSpeed;
    } else if (chosenSpeed===null) {
      chosenSpeed=derivedSpeed;
    }

    if (chosenSpeed!==null && chosenSpeed<=MAX_PLAUSIBLE_SPEED_MPS) {
      addSpeedSample(chosenSpeed);
      const fair=accuracy!==null&&accuracy>25;
      setTrust(fair?"uncertain":"good",fair?"GPS fair":"GPS trusted");
      $("gpsMessage").textContent="GPS updated · "+(accuracy===null?"accuracy unknown":"accuracy "+Math.round(accuracy)+" m")+" · speed combines device and movement estimates.";
    } else {
      state.speedKmh=null;
      setTrust("uncertain","Speed pending");
      $("gpsMessage").textContent="GPS location received. Waiting for a usable speed estimate.";
    }
    updateDisplay();
  }
  function onGpsError(error) {
    const messages={1:"Location permission was denied. Allow location access in your browser to track a ride.",2:"Your device could not get a GPS position. Try somewhere with a clearer sky view.",3:"GPS took too long to respond. It will keep trying."};
    state.speedKmh=null; setTrust("error","GPS unavailable");
    setStatus("GPS issue",messages[error.code]||"GPS error. Please try again."); updateDisplay();
  }
  function startRide() {
    if (state.active) return;
    if (!("geolocation" in navigator)) { setStatus("Unavailable","This browser does not support GPS location."); setTrust("error","GPS unavailable"); return; }
    if (!window.isSecureContext) { setStatus("Secure connection needed","GPS requires HTTPS or localhost. Open the GitHub Pages HTTPS site."); setTrust("error","HTTPS needed"); return; }
    state.active=true; state.startedAt=Date.now(); state.lastPosition=null; state.lastFixAt=0; state.mapPoints=[]; drawOwnMap();
    state.gpsAccuracy=null; state.speedSamples=[]; state.speedKmh=null; state.distanceM=0; state.maxKmh=0; state.elapsedBeforePause=0;
    $("startButton").disabled=true; $("stopButton").disabled=false;
    setTrust("waiting","GPS waiting"); setStatus("GPS starting","Waiting for GPS… keep your phone secured and stay aware of traffic.");
    state.watchId=navigator.geolocation.watchPosition(onPosition,onGpsError,{enableHighAccuracy:true,maximumAge:0,timeout:20000});
    state.timerId=window.setInterval(updateDisplay,500); updateDisplay();
  }
  async function stopRide() {
    if (!state.active) return;
    state.active=false;
    if (state.watchId!==null) navigator.geolocation.clearWatch(state.watchId);
    if (state.timerId!==null) clearInterval(state.timerId);
    state.watchId=null; state.timerId=null;
    state.elapsedBeforePause=Math.max(0,(Date.now()-state.startedAt)/1000);
    const duration=state.elapsedBeforePause;
    const ride={startedAt:state.startedAt,endedAt:Date.now(),durationSeconds:Math.round(duration),
      distanceMetres:Math.round(state.distanceM),averageKmh:duration>0?Number((state.distanceM/duration*3.6).toFixed(1)):0,maxKmh:Number(state.maxKmh.toFixed(1))};
    $("startButton").disabled=false; $("stopButton").disabled=true;
    state.speedKmh=null; state.speedSamples=[]; state.lastPosition=null; updateDisplay();
    if (ride.durationSeconds<3&&ride.distanceMetres<10) { setTrust("waiting","GPS waiting"); setStatus("Ready","Ride was too short to save. Start again when you're ready."); return; }
    try {
      await dbRequest("readwrite",store=>store.add(ride)); await loadRides();
      setTrust("good","Ride saved"); setStatus("Saved","Ride saved privately on this device. Nice work!"); toast("Ride saved to your history");
    } catch(error) { console.error(error); setTrust("error","Not saved"); setStatus("Not saved","Your ride ended, but browser storage was unavailable."); }
  }
  async function loadRides() {
    try { state.rides=await dbRequest("readonly",store=>store.getAll()); state.rides.sort((a,b)=>b.endedAt-a.endedAt); renderHistory(); }
    catch(error) { console.error(error); $("historyList").textContent="Ride history is unavailable in this browser."; }
  }
  function renderHistory() {
    $("rideCount").textContent=state.rides.length+(state.rides.length===1?" ride":" rides");
    const list=$("historyList");
    if (!state.rides.length) { list.innerHTML='<div class="empty-state"><span>🗺️</span><strong>Your rides will appear here</strong><p>Start and save your first ride to build your history.</p></div>'; return; }
    list.innerHTML="";
    state.rides.slice(0,8).forEach(ride=>{
      const row=document.createElement("div"),info=document.createElement("div"),date=document.createElement("div"),meta=document.createElement("div");
      row.className="ride-row"; date.className="ride-date";
      date.textContent=new Date(ride.endedAt).toLocaleString([],{dateStyle:"medium",timeStyle:"short"});
      meta.className="ride-meta";
      meta.textContent=formatDuration(ride.durationSeconds)+" · "+shownSpeed(ride.averageKmh).toFixed(1)+" "+currentUnit()+" avg · "+shownSpeed(ride.maxKmh).toFixed(1)+" max";
      info.append(date,meta);
      const total=document.createElement("div"); total.className="ride-total";
      total.textContent=shownDistance(ride.distanceMetres).toFixed(2)+" "+distanceUnitLabel();
      const small=document.createElement("small"); small.textContent="DISTANCE"; total.append(small);
      const remove=document.createElement("button"); remove.className="delete-ride"; remove.type="button"; remove.textContent="Delete";
      remove.setAttribute("aria-label","Delete ride from "+date.textContent); remove.addEventListener("click",()=>deleteRide(ride.id));
      row.append(info,total,remove); list.append(row);
    });
  }
  async function deleteRide(id) {
    try { await dbRequest("readwrite",store=>store.delete(id)); await loadRides(); toast("Ride deleted"); }
    catch(error) { console.error(error); toast("Could not delete that ride"); }
  }
  function analyseRides() {
    const rides=state.rides, output=$("coachInsight");
    if (!rides.length) { output.textContent="Save a ride first and I’ll start spotting patterns in your distance, pace and consistency."; return; }
    const totalM=rides.reduce((sum,r)=>sum+r.distanceMetres,0);
    const best=rides.reduce((a,b)=>a.maxKmh>b.maxKmh?a:b);
    const average=rides.reduce((sum,r)=>sum+r.averageKmh,0)/rides.length;
    const longest=rides.reduce((a,b)=>a.distanceMetres>b.distanceMetres?a:b);
    output.textContent="Across "+rides.length+(rides.length===1?" saved ride":" saved rides")+
      ", you’ve travelled "+shownDistance(totalM).toFixed(2)+" "+distanceUnitLabel()+
      ". Your average ride speed is "+shownSpeed(average).toFixed(1)+" "+currentUnit()+
      ". Your longest ride was "+shownDistance(longest.distanceMetres).toFixed(2)+" "+distanceUnitLabel()+
      ", and your highest recorded speed was "+shownSpeed(best.maxKmh).toFixed(1)+" "+currentUnit()+".";
  }
  function toast(message) {
    const old=document.querySelector(".toast"); if (old) old.remove();
    const node=document.createElement("div"); node.className="toast"; node.setAttribute("role","status"); node.textContent=message;
    document.body.append(node); window.setTimeout(()=>node.remove(),2400);
  }
  async function init() {
    $("startButton").addEventListener("click",startRide); $("stopButton").addEventListener("click",stopRide);
    $("coachButton").addEventListener("click",analyseRides);
    $("countrySelect").addEventListener("change",event=>{settings.countryOverride=event.target.value==="auto"?null:event.target.value;settings.speedUnit="auto";saveSettings();});
    $("unitSelect").addEventListener("change",event=>{settings.speedUnit=event.target.value;saveSettings();});
    applyRegionSettings();
    initRideMap();
    try { state.db=await openDatabase(); await loadRides(); }
    catch(error) { console.error(error); $("historyList").textContent="This browser does not support local ride history."; }
    if ("serviceWorker" in navigator&&location.protocol.startsWith("http")) navigator.serviceWorker.register("./sw.js").catch(error=>console.warn("Offline setup unavailable",error));
    window.addEventListener("beforeinstallprompt",event=>{event.preventDefault();state.deferredInstall=event;$("installButton").hidden=false;});
    $("installButton").addEventListener("click",async()=>{if(!state.deferredInstall)return;state.deferredInstall.prompt();await state.deferredInstall.userChoice;state.deferredInstall=null;$("installButton").hidden=true;});
    window.addEventListener("appinstalled",()=>{$("installButton").hidden=true;toast("MyBikeBuddy installed");});
  }
  window.MyBikeBuddy={getUnit:()=>currentUnit(),getDistanceUnit:distanceUnitLabel,getSpeed:()=>state.speedKmh===null?null:shownSpeed(state.speedKmh),isOfflineFirst:()=>settings.offlineMode};
  init();
})();