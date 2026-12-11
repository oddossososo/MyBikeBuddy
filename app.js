(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const DB_NAME = "mybikebuddy", DB_VERSION = 1, STORE = "rides";
  const FILTER_SIZE = 3;
  // Reject low-quality fixes, >90 km/h cycling speeds, and >25 km/h/s jumps.
  const MAX_ACCURACY_METRES = 25, MAX_PLAUSIBLE_SPEED_MPS = 25;
  const MAX_ACCEL_MPS2 = 25 / 3.6, STATIONARY_SPEED_MPS = 1.8 / 3.6;
  const EMA_ALPHA = 0.5, ALTITUDE_ALPHA = 0.25, ALTITUDE_NOISE_METRES = 2;
  const SETTINGS_KEY = "mybikebuddy-region-v1";
  const settings = { countryOverride: null, speedUnit: "auto", offlineMode: true };
  try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}")); } catch {}
  if (settings.countryOverride === "KP") settings.countryOverride = null;
  delete settings.NorthKoreaEasterEgg;
  const MPH_COUNTRIES = new Set(["US", "GB", "LR"]);
  const COUNTRY_NAMES = { AU:"Australia", US:"United States", GB:"United Kingdom", CA:"Canada", NZ:"New Zealand", IE:"Ireland", LR:"Liberia" };
  const state = {
    active:false, simulation:false, simulationTimer:null, watchId:null, gpsRetryTimer:null, gpsRetryCount:0, gpsPermissionBlocked:false,
    motionEnabled:false, indoorMode:false, stepCount:0, lastStepAt:0, motionPeakArmed:true, stepTimes:[], indoorDistanceM:0, indoorSpeedKmh:0, indoorSpeedTargetKmh:0, gravityBaseline:null, lastGyroMagnitude:0,
    wakeLock:null, startedAt:0, elapsedBeforePause:0, lastPosition:null, lastAcceptedSpeedMps:null,
    lastFixAt:0, gpsStableSince:0, gpsAccuracy:null, speedSamples:[], speedKmh:null, distanceM:0, maxKmh:0,
    elevationGainM:0, elevationLossM:0, filteredAltitude:null, previousFilteredAltitude:null,
    timerId:null, dialScaleMax:20, dialScaleTarget:20, db:null, rides:[], deferredInstall:null, map:null, mapMarker:null, mapTrack:null, mapAccuracyCircle:null, mapPoints:[], routeSamples:[], mapReady:false, mapAnimationFrame:null, gaugeAnimationFrame:null, gaugeWidth:0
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
      ? "Manual region: " + (COUNTRY_NAMES[code] || code) + ". GPS location is not changed."
      : "Automatic region: " + (COUNTRY_NAMES[code] || code) + ". Based on device language/region, not GPS.";
    $("speedUnit").textContent = unit.toUpperCase();
    $("distanceUnit").textContent = " " + distanceUnitLabel();
    $("averageUnit").textContent = " " + unit;
    $("maxUnit").textContent = " " + unit;
    // The analogue dial generates its own labels from the active speed range.
  }
  const toRad = n => n * Math.PI / 180;
  function haversine(a,b) {
    const dLat=toRad(b.latitude-a.latitude), dLon=toRad(b.longitude-a.longitude);
    const x=Math.sin(dLat/2)**2+Math.cos(toRad(a.latitude))*Math.cos(toRad(b.latitude))*Math.sin(dLon/2)**2;
    return 6371000*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x));
  }
  function makeAccuracyGeoJSON(latitude,longitude,radius) {
    const coords=[];
    const earth=6378137,lat1=latitude*Math.PI/180,lon1=longitude*Math.PI/180,angular=Math.max(5,radius)/earth;
    for(let i=0;i<=48;i++){
      const bearing=2*Math.PI*i/48;
      const lat2=Math.asin(Math.sin(lat1)*Math.cos(angular)+Math.cos(lat1)*Math.sin(angular)*Math.cos(bearing));
      const lon2=lon1+Math.atan2(Math.sin(bearing)*Math.sin(angular)*Math.cos(lat1),Math.cos(angular)-Math.sin(lat1)*Math.sin(lat2));
      coords.push([lon2*180/Math.PI,lat2*180/Math.PI]);
    }
    return {type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:[coords]}};
  }
  function refreshRideMapLayers() {
    if(!state.mapReady||!state.map)return;
    const latest=state.mapPoints[state.mapPoints.length-1];
    const route=state.map.getSource("ride-route");
    if(route)route.setData({type:"Feature",properties:{},geometry:{type:"LineString",coordinates:state.mapPoints.map(p=>[p[1],p[0]])}});
    const area=state.map.getSource("gps-accuracy");
    if(area&&latest)area.setData(makeAccuracyGeoJSON(latest[0],latest[1],state.gpsAccuracy||15));
  }
  function animateMapMarker(latitude,longitude) {
    if(!state.mapReady||!state.map)return;
    if(state.mapAnimationFrame!==null)cancelAnimationFrame(state.mapAnimationFrame);
    if(!state.mapMarker){
      const el=document.createElement("div");
      el.className="rider-marker";
      el.innerHTML='<span class="rider-marker-pulse"></span><span class="rider-marker-icon">🚴</span><span class="rider-marker-label">YOU</span>';
      el.setAttribute("aria-label","Your live GPS location");
      state.mapMarker=new maplibregl.Marker({element:el,anchor:"center"}).setLngLat([longitude,latitude]).addTo(state.map);
      state.map.easeTo({center:[longitude,latitude],zoom:17.2,pitch:0,duration:650});
      return;
    }
    const from=state.mapMarker.getLngLat(),to={lng:longitude,lat:latitude};
    const distance=Math.hypot((to.lng-from.lng)*Math.cos(to.lat*Math.PI/180),to.lat-from.lat);
    const duration=Math.max(350,Math.min(1200,500+distance*90000));
    const started=performance.now();
    const ease=t=>t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;
    const frame=now=>{
      const t=Math.min(1,(now-started)/duration),k=ease(t);
      const lng=from.lng+(to.lng-from.lng)*k,lat=from.lat+(to.lat-from.lat)*k;
      state.mapMarker.setLngLat([lng,lat]);
      const coords=state.mapPoints.map(p=>[p[1],p[0]]);
      if(coords.length)coords[coords.length-1]=[lng,lat];
      const source=state.map.getSource("ride-route");
      if(source)source.setData({type:"Feature",properties:{},geometry:{type:"LineString",coordinates:coords}});
      state.map.jumpTo({center:[lng,lat]});
      if(t<1)state.mapAnimationFrame=requestAnimationFrame(frame);
      else state.mapAnimationFrame=null;
    };
    state.mapAnimationFrame=requestAnimationFrame(frame);
  }
  function updateRideMap(latitude,longitude,accuracy,altitude=null,timestamp=Date.now()) {
    const previous=state.mapPoints[state.mapPoints.length-1];
    if(!previous||previous[0]!==latitude||previous[1]!==longitude){
      state.mapPoints.push([latitude,longitude]);
      if(state.mapPoints.length>1500)state.mapPoints.shift();
    }
    const prior=state.routeSamples[state.routeSamples.length-1];
    let cumulative=prior?prior[4]:0;
    if(prior)cumulative+=haversine({latitude:prior[0],longitude:prior[1]},{latitude,longitude});
    const sample=[latitude,longitude,Number.isFinite(altitude)?altitude:null,timestamp,cumulative];
    if(!prior||prior[0]!==latitude||prior[1]!==longitude)state.routeSamples.push(sample);
    if(state.routeSamples.length>1500)state.routeSamples.shift();
    state.gpsAccuracy=accuracy;
    renderRouteIntelligence();
    animateMapMarker(latitude,longitude);
    const area=state.map&&state.map.getSource("gps-accuracy");
    if(area)area.setData(makeAccuracyGeoJSON(latitude,longitude,accuracy||15));
    $("mapStatus").textContent=accuracy==null?"GPS position":"GPS · ±"+Math.round(accuracy)+" m";
    if(window.myBikeBuddyGlobe)window.myBikeBuddyGlobe.update(latitude,longitude,accuracy,state.mapPoints,true);
  }
  function renderRouteIntelligence(){
    const samples=state.routeSamples||[];
    const altitudeSamples=samples.filter(p=>Number.isFinite(p[2]));
    const distance=state.distanceM||0;
    const elapsed=elapsedSeconds();
    const avgSpeed=elapsed>0&&distance>0?distance/elapsed:0;
    const eta=avgSpeed>0.6?Math.round(distance/avgSpeed):0;
    const etaNode=$("routeEta"),gainNode=$("routeGain"),gradeNode=$("routeGrade"),canvas=$("routeProfile");
    if(etaNode)etaNode.textContent=eta?formatDuration(eta):"—";
    if(gainNode)gainNode.textContent=Math.round(state.elevationGainM||0)+" m";
    let grade=0;
    if(altitudeSamples.length>1){
      const first=altitudeSamples[0],last=altitudeSamples[altitudeSamples.length-1];
      const run=Math.max(1,(last[4]||0)-(first[4]||0));
      grade=((last[2]-first[2])/run)*100;
    }
    if(gradeNode)gradeNode.textContent=altitudeSamples.length>1?(grade.toFixed(1)+"%"):"—";
    if(!canvas)return;
    const ctx=canvas.getContext("2d"),w=canvas.width,h=canvas.height;
    ctx.clearRect(0,0,w,h);
    ctx.strokeStyle="rgba(165,241,193,.13)";ctx.lineWidth=1;
    for(let i=1;i<4;i++){const y=i*h/4;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
    if(altitudeSamples.length<2){
      ctx.fillStyle="#91aa9a";ctx.font="12px Manrope, sans-serif";ctx.textAlign="center";
      ctx.fillText("Elevation profile appears when GPS altitude is available",w/2,h/2);return;
    }
    const values=altitudeSamples.map(p=>p[2]),min=Math.min(...values),max=Math.max(...values),span=Math.max(2,max-min);
    const left=12,right=w-12,top=14,bottom=h-22;
    const points=altitudeSamples.map((p,i)=>({x:left+(right-left)*i/(altitudeSamples.length-1),y:bottom-(p[2]-min)/span*(bottom-top)}));
    const gradient=ctx.createLinearGradient(0,top,0,bottom);gradient.addColorStop(0,"rgba(165,241,193,.42)");gradient.addColorStop(1,"rgba(165,241,193,.015)");
    ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.lineTo(right,bottom);ctx.lineTo(left,bottom);ctx.closePath();ctx.fillStyle=gradient;ctx.fill();
    ctx.beginPath();points.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.strokeStyle="#a5f1c1";ctx.lineWidth=2;ctx.stroke();
    ctx.fillStyle="#91aa9a";ctx.font="10px DM Mono, monospace";ctx.textAlign="left";ctx.fillText(Math.round(max)+" m",left,h-5);ctx.textAlign="right";ctx.fillText(Math.round(min)+" m",right,h-5);
  }
  function showSavedRideRoute(ride){
    if(!ride||!Array.isArray(ride.routeSamples)||ride.routeSamples.length<2){toast("This older ride has no saved route points");return;}
    state.routeSamples=ride.routeSamples.slice();
    state.mapPoints=ride.routeSamples.map(p=>[p[0],p[1]]);
    state.distanceM=ride.distanceMetres||0;
    state.elevationGainM=ride.elevationGainM||0;
    state.elapsedBeforePause=ride.durationSeconds||0;
    state.startedAt=Date.now();
    if(state.mapReady&&state.map){
      const source=state.map.getSource("ride-route");
      if(source)source.setData({type:"Feature",properties:{},geometry:{type:"LineString",coordinates:state.mapPoints.map(p=>[p[1],p[0]])}});
      const last=state.mapPoints[state.mapPoints.length-1];
      state.map.easeTo({center:[last[1],last[0]],zoom:15.5,pitch:0,duration:650});
    }
    if(window.myBikeBuddyGlobe){
      const last=state.mapPoints[state.mapPoints.length-1];
      window.myBikeBuddyGlobe.update(last[0],last[1],null,state.mapPoints,false);
      if(window.myBikeBuddyGlobe.visible)window.myBikeBuddyGlobe.recenter();
    }
    renderRouteIntelligence();
    $("mapStatus").textContent="Saved ride replay · "+new Date(ride.endedAt).toLocaleDateString();
    $("mapPanel")?.scrollIntoView({behavior:"smooth",block:"center"});
  }
  function initRideMap() {
    const el=$("rideMap");
    if(!el)return;
    if(!window.maplibregl){
      $("mapStatus").textContent="Map library unavailable";
      el.innerHTML='<div class="map-placeholder">Map library did not load. Refresh while online; GPS tracking can still work.</div>';
      return;
    }

    const satelliteStyle="https://tiles.openfreemap.org/styles/positron"; // Minimal, clean 2D map.
    let styleLoaded=false;
    const showMapError=message=>{
      $("mapStatus").textContent="Map loading issue";
      console.warn("MyBikeBuddy map:",message);
    };
    try {
      state.map=new maplibregl.Map({
        container:el,
        style:satelliteStyle,
        center:[138.6007,-34.9285],
        zoom:16,
        minZoom:3,
        maxZoom:20,
        pitch:58,
        maxPitch:0,
        bearing:0,
        attributionControl:true,
        pitchWithRotate:false,
        dragRotate:false,
        cooperativeGestures:true
      });
      window.myBikeBuddyMapResize=()=>state.map&&state.map.resize();
      state.map.addControl(new maplibregl.NavigationControl({showCompass:true}),"top-right");
      // Enable two-finger map rotation/tilt on touchscreens.
      if (state.map.touchZoomRotate) state.map.touchZoomRotate.disableRotation();
      if (state.map.dragRotate) state.map.dragRotate.enable();
      state.map.on("load",()=>{
        styleLoaded=true;
        // The basemap already supplies mapped buildings and labels; keep the map flat and readable.
        if(!state.map.getSource("ride-route")){
          state.map.addSource("ride-route",{type:"geojson",data:{type:"Feature",properties:{},geometry:{type:"LineString",coordinates:[]}}});
          state.map.addLayer({id:"ride-route-casing",type:"line",source:"ride-route",layout:{"line-cap":"round","line-join":"round"},paint:{"line-color":"#10231f","line-width":9,"line-opacity":.7}});
          state.map.addLayer({id:"ride-route-line",type:"line",source:"ride-route",layout:{"line-cap":"round","line-join":"round"},paint:{"line-color":"#24b878","line-width":5,"line-opacity":.95}});
          state.map.addSource("gps-accuracy",{type:"geojson",data:{type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:[]}}});
          state.map.addLayer({id:"gps-accuracy-fill",type:"fill",source:"gps-accuracy",paint:{"fill-color":"#42d99a","fill-opacity":.12}});
          state.map.addLayer({id:"gps-accuracy-outline",type:"line",source:"gps-accuracy",paint:{"line-color":"#24b878","line-width":1.5,"line-opacity":.65}});
        }
        state.mapReady=true;
        $("mapStatus").textContent="Simple map · waiting for GPS";
        requestAnimationFrame(()=>{state.map.resize();refreshRideMapLayers();});
        // watchPosition retries transient GPS failures and stops after the first good fix.
        if(navigator.geolocation){
          $("mapStatus").textContent="Simple map · finding GPS…";
          let firstFixWatch=null;
          firstFixWatch=navigator.geolocation.watchPosition(position=>{
            if(!state.map||!state.mapReady)return;
            const {latitude,longitude,accuracy}=position.coords;
            if(!Number.isFinite(latitude)||!Number.isFinite(longitude))return;
            state.lastPosition={latitude,longitude,timestamp:position.timestamp||Date.now(),accuracy};
            state.gpsAccuracy=Number.isFinite(accuracy)?accuracy:null;
            if(!state.mapMarker){
              const marker=document.createElement("div");
              marker.className="rider-marker";
              marker.innerHTML='<span class="rider-marker-pulse"></span><span class="rider-marker-icon">🚴</span><span class="rider-marker-label">YOU</span>';
              marker.setAttribute("aria-label","Your current GPS location");
              state.mapMarker=new maplibregl.Marker({element:marker,anchor:"center"}).setLngLat([longitude,latitude]).addTo(state.map);
              state.map.jumpTo({center:[longitude,latitude],zoom:17.2});
            }else{
              animateMapMarker(latitude,longitude);
            }
            if(window.myBikeBuddyGlobe)window.myBikeBuddyGlobe.update(latitude,longitude,accuracy,state.mapPoints,true);
            $("mapStatus").textContent=Number.isFinite(accuracy)&&accuracy<=25
              ?"Map · GPS ±"+Math.round(accuracy)+" m"
              :"GPS approximate · ±"+Math.round(accuracy||0)+" m · improving…";
            // Keep sampling until a genuinely accurate fix arrives; don't freeze the first coarse/IP estimate.
            if(firstFixWatch!==null&&Number.isFinite(accuracy)&&accuracy<=25){
              navigator.geolocation.clearWatch(firstFixWatch);
              firstFixWatch=null;
            }
          },error=>{
            const messages={1:"Location blocked · allow it, then tap Recenter.",2:"GPS signal unavailable · try outdoors.",3:"GPS is taking a while · tap Recenter to retry."};
            $("mapStatus").textContent=messages[error.code]||"Waiting for GPS";
          },{enableHighAccuracy:true,maximumAge:15000,timeout:30000});
        }else{
          $("mapStatus").textContent="GPS unavailable · tap Recenter";
        }
      });
      state.map.on("error",event=>{
        const message=event&&event.error&&event.error.message?event.error.message:"Unknown map rendering error";
        showMapError(message);
      });
      window.addEventListener("resize",()=>state.map&&state.map.resize());
      document.addEventListener("visibilitychange",()=>{
        if(!document.hidden&&state.map)requestAnimationFrame(()=>state.map.resize());
      });
      $("map3dToggle").addEventListener("click",()=>{
        if(!window.myBikeBuddyGlobe){$("mapStatus").textContent="3D map library unavailable";return;}
        // Sync the latest 2D GPS fix before showing the globe.
        if(state.lastPosition){
          window.myBikeBuddyGlobe.update(
            state.lastPosition.latitude,
            state.lastPosition.longitude,
            state.gpsAccuracy,
            state.mapPoints,
            false
          );
        }
        window.myBikeBuddyGlobe.setVisible(!window.myBikeBuddyGlobe.visible);
      });
      $("mapZoomIn").addEventListener("click",()=>{
        if(window.myBikeBuddyGlobe?.visible){window.myBikeBuddyGlobe.zoomByFactor(.65);return;}
        if(state.map)state.map.zoomIn({duration:250});
      });
      $("mapZoomOut").addEventListener("click",()=>{
        if(window.myBikeBuddyGlobe?.visible){window.myBikeBuddyGlobe.zoomByFactor(1.55);return;}
        if(state.map)state.map.zoomOut({duration:250});
      });
      $("mapRecenter").addEventListener("click",()=>{
        if(window.myBikeBuddyGlobe?.visible&&window.myBikeBuddyGlobe.recenter){window.myBikeBuddyGlobe.recenter();return;}
        if(state.mapMarker){
          state.map.easeTo({center:state.mapMarker.getLngLat(),zoom:17.2,pitch:0,duration:650});
          if(window.myBikeBuddyGlobe)window.myBikeBuddyGlobe.update(state.lastPosition?.latitude,state.lastPosition?.longitude,state.gpsAccuracy,state.mapPoints,false);
          return;
        }
        if(!navigator.geolocation){
          $("mapStatus").textContent="GPS unavailable";
          return;
        }
        $("mapStatus").textContent="Finding your location…";
        navigator.geolocation.getCurrentPosition(position=>{
          const {latitude,longitude,accuracy}=position.coords;
          state.lastPosition={latitude,longitude,timestamp:position.timestamp||Date.now(),accuracy};
          state.gpsAccuracy=Number.isFinite(accuracy)?accuracy:null;
          const marker=document.createElement("div");
          marker.className="rider-marker";
          marker.innerHTML='<span class="rider-marker-pulse"></span><span class="rider-marker-icon">🚴</span><span class="rider-marker-label">YOU</span>';
          marker.setAttribute("aria-label","Your current GPS location");
          state.mapMarker=new maplibregl.Marker({element:marker,anchor:"center"}).setLngLat([longitude,latitude]).addTo(state.map);
          state.map.jumpTo({center:[longitude,latitude],zoom:17.2});
          $("mapStatus").textContent="Your location · ±"+Math.round(accuracy)+" m";
        },error=>{
          const messages={1:"Allow location access to find you.",2:"GPS could not find your position. Try again outdoors.",3:"GPS timed out. Tap Recenter to retry."};
          $("mapStatus").textContent=messages[error.code]||"Could not get your location";
        },{enableHighAccuracy:true,maximumAge:0,timeout:20000});
      });
    } catch(error) {
      showMapError(error&&error.message?error.message:String(error));
      el.innerHTML='<div class="map-placeholder">The map could not start. GPS tracking can still work.</div>';
    }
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
    // Three-sample exponential weighting: newest .5, previous .25, oldest .125.
    const weights=state.speedSamples.map((_,i)=>Math.pow(EMA_ALPHA,state.speedSamples.length-1-i));
    const total=weights.reduce((sum,value)=>sum+value,0);
    state.speedKmh=state.speedSamples.reduce((sum,value,i)=>sum+value*weights[i],0)/total;
    state.maxKmh=Math.max(state.maxKmh,state.speedKmh);
  }
  function updateElevation(altitude) {
    if (!Number.isFinite(altitude)) return;
    state.filteredAltitude=state.filteredAltitude===null?altitude:
      ALTITUDE_ALPHA*altitude+(1-ALTITUDE_ALPHA)*state.filteredAltitude;
    if (state.previousFilteredAltitude!==null) {
      const delta=state.filteredAltitude-state.previousFilteredAltitude;
      if (delta>ALTITUDE_NOISE_METRES) state.elevationGainM+=delta;
      else if (delta< -ALTITUDE_NOISE_METRES) state.elevationLossM+=Math.abs(delta);
    }
    state.previousFilteredAltitude=state.filteredAltitude;
  }
  function setGpsHealth(accuracy) {
    if (!Number.isFinite(accuracy)||accuracy>MAX_ACCURACY_METRES) setTrust("error","Searching…");
    else if (accuracy<=8) setTrust("good","Strong GPS ±"+Math.round(accuracy)+"m");
    else setTrust("uncertain","Weak GPS ±"+Math.round(accuracy)+"m");
  }
  function setWakeStatus(label) {
    const node=$("wakeLockStatus");
    if (node) node.textContent=label;
  }
  async function acquireWakeLock() {
    if (!state.active||document.visibilityState==="hidden") return;
    if (!("wakeLock" in navigator)) { setWakeStatus("Screen lock unsupported"); return; }
    try {
      if (state.wakeLock&&!state.wakeLock.released) return;
      state.wakeLock=await navigator.wakeLock.request("screen");
      setWakeStatus("Screen awake");
      state.wakeLock.addEventListener("release",()=>{state.wakeLock=null;setWakeStatus(state.active?"Screen lock released":"Screen lock: off");},{once:true});
    } catch(error) {
      setWakeStatus("Screen lock unavailable");
      console.info("Wake Lock unavailable:",error&&error.message||error);
    }
  }
  async function releaseWakeLock() {
    const lock=state.wakeLock; state.wakeLock=null;
    if (lock) { try { await lock.release(); } catch {} }
    setWakeStatus("Screen lock: off");
  }
  function setIndoorMode(enabled) {
    if (state.indoorMode === enabled) return;
    state.indoorMode = enabled;
    state.speedSamples = [];
    state.lastAcceptedSpeedMps = null;
    state.indoorSpeedKmh = 0; state.indoorSpeedTargetKmh = 0; state.gpsStableSince = 0;
    if (enabled) {
      $("gpsMessage").textContent = state.motionEnabled
        ? "Indoor mode · estimating speed and distance from device steps."
        : "GPS is weak indoors. Motion sensor access is needed for indoor estimates.";
      setTrust(state.motionEnabled ? "uncertain" : "waiting", state.motionEnabled ? "Indoor estimate" : "Indoor sensors unavailable");
    } else if (state.active) {
      state.speedKmh = null;
      $("gpsMessage").textContent = "GPS signal restored · using GPS speed and route tracking.";
    }
  }
  function handleDeviceMotion(event) {
    if (!state.active || !state.motionEnabled || !state.indoorMode || !event) return;
    const a = event.acceleration || event.accelerationIncludingGravity;
    if (!a || ![a.x,a.y,a.z].every(Number.isFinite)) return;
    const rawMagnitude = Math.hypot(a.x,a.y,a.z);
    const hasLinearAcceleration = !!event.acceleration;
    const magnitude = hasLinearAcceleration ? rawMagnitude : (state.gravityBaseline===null ? 0 : Math.abs(rawMagnitude-state.gravityBaseline));
    if (!hasLinearAcceleration) state.gravityBaseline = state.gravityBaseline===null ? rawMagnitude : state.gravityBaseline*0.92+rawMagnitude*0.08;
    const rotation = event.rotationRate;
    const gyroMagnitude = rotation && [rotation.alpha,rotation.beta,rotation.gamma].every(Number.isFinite)
      ? Math.hypot(rotation.alpha,rotation.beta,rotation.gamma) : 0;
    state.lastGyroMagnitude = gyroMagnitude;
    const now = Date.now();
    if (magnitude < 1.0) state.motionPeakArmed = true;
    if (state.motionPeakArmed && magnitude > 1.65 && (gyroMagnitude > 8 || magnitude > 2.4) && now - state.lastStepAt > 280) {
      state.motionPeakArmed = false;
      state.lastStepAt = now;
      state.stepCount++;
      state.stepTimes.push(now);
      state.stepTimes = state.stepTimes.filter(t => now - t <= 6000);
      state.indoorDistanceM += 0.72;
      state.distanceM += 0.72;
      if (state.stepTimes.length >= 2) {
        const intervals = [];
        for (let i=1;i<state.stepTimes.length;i++) intervals.push((state.stepTimes[i]-state.stepTimes[i-1])/1000);
        const cadence = intervals.length / intervals.reduce((sum,v)=>sum+v,0);
        state.indoorSpeedTargetKmh = Math.min(18, cadence * (cadence >= 2.25 ? 0.9 : 0.72) * 3.6);
      } else state.indoorSpeedTargetKmh = 0;
      $("gpsMessage").textContent = "Indoor estimate · "+state.stepCount+" steps · about "+state.indoorDistanceM.toFixed(1)+" m.";
      updateDisplay();
    }
  }
  async function enableMotionSensors() {
    if (!("DeviceMotionEvent" in window)) return;
    try {
      if (typeof DeviceMotionEvent.requestPermission === "function") {
        const permission = await DeviceMotionEvent.requestPermission();
        if (permission !== "granted") return;
      }
      state.motionEnabled = true;
      window.addEventListener("devicemotion",handleDeviceMotion,{passive:true});
    } catch(error) {
      console.info("Motion sensor access unavailable:",error);
    }
  }
  function startGpsWatch() {
    if (!state.active||!navigator.geolocation) return;
    if (state.gpsRetryTimer!==null) { clearTimeout(state.gpsRetryTimer); state.gpsRetryTimer=null; }
    if (state.watchId!==null) navigator.geolocation.clearWatch(state.watchId);
    state.gpsPermissionBlocked=false;
    setTrust("waiting","Searching…");
    state.watchId=navigator.geolocation.watchPosition(onPosition,onGpsError,{enableHighAccuracy:true,maximumAge:0,timeout:10000});
  }
  function scheduleGpsRetry() {
    if (!state.active||state.gpsRetryTimer!==null||state.gpsPermissionBlocked) return;
    const delay=Math.min(15000,3000*Math.pow(2,Math.min(state.gpsRetryCount,2)));
    state.gpsRetryCount++;
    setStatus("Retrying GPS","GPS has not responded. Retrying automatically in "+Math.round(delay/1000)+" seconds.");
    state.gpsRetryTimer=window.setTimeout(()=>{state.gpsRetryTimer=null;startGpsWatch();},delay);
  }
  function setTrust(kind,label) {
    $("gpsTrustBadge").className="trust-badge trust-"+kind;
    $("gpsTrustBadge").textContent=label;
  }
  function updateDisplay() {
    const gpsFresh = !!state.lastFixAt && Date.now()-state.lastFixAt<=8000 && Number.isFinite(state.gpsAccuracy) && state.gpsAccuracy<=MAX_ACCURACY_METRES;
    if (state.active && !gpsFresh) {
      state.gpsStableSince=0;
      setIndoorMode(true);
    } else if (state.active && gpsFresh) {
      // A single indoor GPS fix is unreliable. Require a continuous good signal
      // before switching back, so the indoor step estimate is not repeatedly reset.
      if (!state.gpsStableSince) state.gpsStableSince=Date.now();
      if (!state.indoorMode || Date.now()-state.gpsStableSince>=12000) setIndoorMode(false);
    }
    if (state.active && state.indoorMode) {
      if (!state.motionEnabled) state.speedKmh=null;
      else {
        const now=Date.now(), stepAge=state.lastStepAt?now-state.lastStepAt:Infinity;
        const target=stepAge<=1400?state.indoorSpeedTargetKmh:state.indoorSpeedTargetKmh*Math.max(0,1-(stepAge-1400)/2200);
        state.indoorSpeedKmh += (target-state.indoorSpeedKmh)*0.10;
        if (state.indoorSpeedKmh<0.12) state.indoorSpeedKmh=0;
        state.speedKmh=state.indoorSpeedKmh;
        state.maxKmh=Math.max(state.maxKmh,state.speedKmh);
      }
    } else if (state.active && (!state.lastFixAt || Date.now()-state.lastFixAt>7000)) {
      state.speedKmh=null; setTrust("waiting","GPS stale");
      $("gpsMessage").textContent="No fresh GPS update. Speed is hidden rather than showing an old value.";
    }
    const duration=elapsedSeconds(), averageKmh=duration>0?(state.distanceM/duration)*3.6:0;
    $("speedValue").textContent=state.speedKmh===null?"--":shownSpeed(state.speedKmh).toFixed(1);
    $("durationValue").textContent=formatDuration(duration);
    $("distanceValue").textContent=shownDistance(state.distanceM).toFixed(2);
    $("averageValue").textContent=shownSpeed(averageKmh).toFixed(1);
    $("maxValue").textContent=shownSpeed(state.maxKmh).toFixed(1);
    // A traditional analogue dial with a scale that expands as speed rises.
    const displaySpeed=state.speedKmh===null?0:shownSpeed(state.speedKmh);
    // Grow the dial from the ride's peak speed, easing the range outward.
    // Extra headroom prevents the needle jumping backwards at scale boundaries.
    if (shownSpeed(state.maxKmh)>=state.dialScaleTarget*0.88) state.dialScaleTarget+=5;
    const targetScale=Math.max(20,state.dialScaleTarget);
    state.dialScaleMax += (targetScale-state.dialScaleMax)*0.16;
    if (Math.abs(targetScale-state.dialScaleMax)<0.08) state.dialScaleMax=targetScale;
    const scaleMax=state.dialScaleMax;
    const ratio=Math.max(0,Math.min(1,displaySpeed/scaleMax));
    const needleAngle=-90+ratio*180;
    const needle=$("dialNeedle");
    if(needle)needle.setAttribute("transform","rotate("+needleAngle+" 150 150)");
    const progress=$("dialProgress");
    if(progress){
      const length=Math.PI*112;
      progress.style.strokeDasharray=length;
      progress.style.strokeDashoffset=length*(1-ratio);
    }
    const ticks=$("dialTicks");
    if(ticks){
      ticks.innerHTML="";
      const divisions=Math.max(1,Math.ceil(scaleMax/2.5));
      for(let i=1;i<divisions;i++){
        const value=scaleMax*i/divisions;
        const major=Math.abs(value/5-Math.round(value/5))<0.08;
        const angle=(-180+(value/scaleMax)*180)*Math.PI/180;
        const r1=major?94:102,r2=110;
        const x1=150+Math.cos(angle)*r1,y1=150+Math.sin(angle)*r1;
        const x2=150+Math.cos(angle)*r2,y2=150+Math.sin(angle)*r2;
        const line=document.createElementNS("http://www.w3.org/2000/svg","line");
        line.setAttribute("x1",x1);line.setAttribute("y1",y1);line.setAttribute("x2",x2);line.setAttribute("y2",y2);
        line.setAttribute("class",major?"dial-tick dial-tick-major":"dial-tick");
        ticks.appendChild(line);
        if(major){
          const label=document.createElementNS("http://www.w3.org/2000/svg","text");
          const lr=79,lx=150+Math.cos(angle)*lr,ly=150+Math.sin(angle)*lr+3;
          label.setAttribute("x",lx);label.setAttribute("y",ly);label.setAttribute("text-anchor","middle");
          label.setAttribute("class","dial-number");
          label.textContent=String(Math.round(value/5)*5);
          ticks.appendChild(label);
        }
      }
    }
    $("dialMaxLabel").textContent=String(Math.round(state.dialScaleTarget));
    $("gpsAccuracy").textContent=state.gpsAccuracy===null?"Accuracy —":"Accuracy "+Math.round(state.gpsAccuracy)+" m";
  }
  function setStatus(label,message) {
    $("rideStatus").innerHTML='<span class="status-dot"></span> '+label;
    $("gpsMessage").textContent=message;
  }
  function onPosition(position) {
    if (!state.active) return;
    if (state.simulation) {
      const simulatedSpeed=Number(position.coords.speed)||0;
      state.lastFixAt=Date.now(); state.gpsAccuracy=1; state.speedKmh=simulatedSpeed*3.6;
      state.maxKmh=Math.max(state.maxKmh,state.speedKmh);
      setTrust("good","SIMULATED GPS");
      $("gpsMessage").textContent="Developer test · simulated GPS speed only · no real location or ride is recorded.";
      updateDisplay(); return;
    }
    const c=position.coords;
    if (!Number.isFinite(c.latitude)||!Number.isFinite(c.longitude)) return;
    const accuracy=Number.isFinite(c.accuracy)?c.accuracy:null;
    const current={latitude:c.latitude,longitude:c.longitude,timestamp:Number.isFinite(position.timestamp)?position.timestamp:Date.now(),accuracy};
    state.lastFixAt=Date.now(); state.gpsAccuracy=accuracy; setGpsHealth(accuracy);
    // Weak fixes update GPS health but never alter the route or distance baseline.
    if (accuracy===null||accuracy>MAX_ACCURACY_METRES) {
      setIndoorMode(true);
      if (!state.motionEnabled) state.speedKmh=null;
      $("gpsMessage").textContent=state.motionEnabled
        ? "Weak GPS · indoor motion estimate active."
        : "Weak GPS fix. Motion sensors are not available for indoor estimates.";
      updateDisplay(); return;
    }
    setIndoorMode(false);
    updateElevation(c.altitude);
    updateRideMap(c.latitude,c.longitude,accuracy,state.filteredAltitude,current.timestamp);
    const previous=state.lastPosition;
    const nativeSpeed=Number.isFinite(c.speed)&&c.speed>=0?c.speed:null;
    let derivedSpeed=null, deltaMetres=0, seconds=0;
    if (previous) {
      seconds=(current.timestamp-previous.timestamp)/1000;
      if (seconds<=0) return;
      if (seconds<=20) {
        deltaMetres=haversine(previous,current);
        derivedSpeed=deltaMetres/seconds;
        if (derivedSpeed>MAX_PLAUSIBLE_SPEED_MPS) {
          setTrust("error","GPS jump ignored");
          $("gpsMessage").textContent="A location jump above 90 km/h was rejected.";
          updateDisplay(); return;
        }
      }
    }
    state.lastPosition=current;
    let chosenSpeed=nativeSpeed;
    if (derivedSpeed!==null&&(nativeSpeed===null||(nativeSpeed<0.5&&derivedSpeed>=STATIONARY_SPEED_MPS))) chosenSpeed=derivedSpeed;
    if (chosenSpeed!==null&&chosenSpeed>MAX_PLAUSIBLE_SPEED_MPS) chosenSpeed=null;
    if (chosenSpeed!==null&&state.lastAcceptedSpeedMps!==null&&seconds>0&&seconds<=3&&
        Math.abs(chosenSpeed-state.lastAcceptedSpeedMps)>MAX_ACCEL_MPS2*seconds) {
      setTrust("error","Speed jump ignored");
      $("gpsMessage").textContent="A sudden speed jump was filtered. Waiting for another GPS fix.";
      updateDisplay(); return;
    }
    const withinDriftRadius=!!previous&&deltaMetres<=accuracy;
    const stationary=chosenSpeed===null||chosenSpeed<STATIONARY_SPEED_MPS||withinDriftRadius;
    if (stationary) {
      state.speedKmh=0; state.speedSamples=[]; state.lastAcceptedSpeedMps=0;
      $("gpsMessage").textContent="Stationary · GPS drift filtered · accuracy ±"+Math.round(accuracy)+" m.";
    } else {
      if (derivedSpeed!==null&&seconds>0&&deltaMetres>accuracy) state.distanceM+=Math.max(0,deltaMetres-accuracy);
      addSpeedSample(chosenSpeed); state.lastAcceptedSpeedMps=chosenSpeed;
      $("gpsMessage").textContent="GPS updated · smoothed speed · accuracy ±"+Math.round(accuracy)+" m.";
    }
    setGpsHealth(accuracy); updateDisplay();
  }
  function onGpsError(error) {
    const code=error&&error.code;
    state.speedKmh=null;
    if (code===1) {
      state.gpsPermissionBlocked=true;
      if (state.watchId!==null) navigator.geolocation.clearWatch(state.watchId);
      state.watchId=null; $("retryGpsButton").hidden=false;
      setTrust("error","Permission needed");
      setStatus("GPS permission needed","Allow location for this site in browser settings and enable Precise Location in iOS/Android settings, then tap Retry GPS.");
    } else {
      if (state.watchId!==null) navigator.geolocation.clearWatch(state.watchId);
      state.watchId=null; setTrust("error","Searching…");
      setStatus("GPS signal issue",code===3
        ?"GPS timed out after 10 seconds. MyBikeBuddy will retry automatically."
        :"GPS is unavailable. Move outdoors; MyBikeBuddy will retry automatically.");
      scheduleGpsRetry();
    }
    updateDisplay();
  }
  function startGpsSimulation() {
    if (state.active) { toast("Stop the current ride before starting the simulator"); return; }
    const target=Math.max(1,Math.min(90,Number($("gpsSimSpeed").value)||30));
    state.active=true; state.simulation=true; state.startedAt=Date.now();
    state.lastFixAt=Date.now(); state.gpsAccuracy=1; state.speedKmh=0; state.maxKmh=0;
    state.speedSamples=[]; state.distanceM=0; state.lastPosition=null;
    $("startButton").disabled=true; $("stopButton").disabled=true;
    $("gpsSimStart").disabled=true; $("gpsSimStop").disabled=false;
    setTrust("good","SIMULATED GPS"); setStatus("GPS simulation","Developer test only — fake speed, no real location or ride is recorded.");
    const started=performance.now(), rampDuration=4000;
    const tick=()=>{
      const progress=Math.min(1,(performance.now()-started)/rampDuration);
      // Smoothstep easing avoids sudden 20 km/h jumps at each update.
      const eased=progress*progress*(3-2*progress);
      const current=target*eased;
      onPosition({timestamp:Date.now(),coords:{latitude:0,longitude:0,accuracy:1,speed:current/3.6}});
      if(progress>=1){clearInterval(state.simulationTimer);state.simulationTimer=null;}
    };
    tick();
    state.simulationTimer=window.setInterval(tick,30);
    state.timerId=window.setInterval(updateDisplay,500);
  }
  function stopGpsSimulation() {
    if(!state.simulation)return;
    if(state.simulationTimer!==null)clearInterval(state.simulationTimer);
    if(state.timerId!==null)clearInterval(state.timerId);
    state.simulationTimer=null;state.timerId=null;state.active=false;state.simulation=false;
    state.speedKmh=null;state.maxKmh=0;state.speedSamples=[];state.lastFixAt=0;state.gpsAccuracy=null;
    $("startButton").disabled=false; $("stopButton").disabled=true;
    $("gpsSimStart").disabled=false; $("gpsSimStop").disabled=true;
    setTrust("waiting","GPS not simulated");setStatus("Ready","Simulation ended. No test ride was saved.");
    $("gpsMessage").textContent="GPS simulation stopped. Start a real ride when ready.";
    updateDisplay();
  }
  function startRide() {
    if (state.active) return;
    if (!("geolocation" in navigator)) { setStatus("Unavailable","This browser does not support GPS location."); setTrust("error","GPS unavailable"); return; }
    if (!window.isSecureContext) { setStatus("Secure connection needed","GPS requires HTTPS or localhost. Open the GitHub Pages HTTPS site."); setTrust("error","HTTPS needed"); return; }
    state.active=true; state.startedAt=Date.now(); state.lastPosition=null; state.lastAcceptedSpeedMps=null; state.lastFixAt=0; state.mapPoints=[]; state.routeSamples=[]; state.indoorMode=false; state.stepCount=0; state.lastStepAt=0; state.stepTimes=[]; state.indoorDistanceM=0; state.motionPeakArmed=true; state.gravityBaseline=null; state.lastGyroMagnitude=0; renderRouteIntelligence();
    if(state.mapMarker){state.mapMarker.remove();state.mapMarker=null;}
    if(state.map&&state.map.getSource("ride-route"))state.map.getSource("ride-route").setData({type:"Feature",properties:{},geometry:{type:"LineString",coordinates:[]}});
    if(state.map&&state.map.getSource("gps-accuracy"))state.map.getSource("gps-accuracy").setData({type:"Feature",properties:{},geometry:{type:"Polygon",coordinates:[]}});
    state.gpsAccuracy=null; state.speedSamples=[]; state.speedKmh=null; state.distanceM=0; state.maxKmh=0; state.dialScaleMax=20; state.dialScaleTarget=20; state.indoorSpeedKmh=0; state.indoorSpeedTargetKmh=0;
    state.elevationGainM=0; state.elevationLossM=0; state.filteredAltitude=null; state.previousFilteredAltitude=null;
    state.elapsedBeforePause=0; state.gpsRetryCount=0; state.gpsPermissionBlocked=false;
    $("startButton").disabled=true; $("stopButton").disabled=false; $("retryGpsButton").hidden=true;
    setTrust("waiting","Searching…"); setStatus("GPS starting","Requesting precise GPS. Keep your phone secured and stay aware of traffic.");
    enableMotionSensors(); startGpsWatch(); acquireWakeLock();
    state.timerId=window.setInterval(updateDisplay,100); updateDisplay();
  }
  async function stopRide() {
    if (!state.active) return;
    state.active=false;
    window.removeEventListener("devicemotion",handleDeviceMotion); state.motionEnabled=false; state.indoorMode=false;
    if (state.watchId!==null) navigator.geolocation.clearWatch(state.watchId);
    if (state.gpsRetryTimer!==null) clearTimeout(state.gpsRetryTimer);
    if (state.timerId!==null) clearInterval(state.timerId);
    state.watchId=null; state.gpsRetryTimer=null; state.timerId=null;
    releaseWakeLock();
    state.elapsedBeforePause=Math.max(0,(Date.now()-state.startedAt)/1000);
    const duration=state.elapsedBeforePause;
    const ride={startedAt:state.startedAt,endedAt:Date.now(),durationSeconds:Math.round(duration),
      distanceMetres:Math.round(state.distanceM),averageKmh:duration>0?Number((state.distanceM/duration*3.6).toFixed(1)):0,maxKmh:Number(state.maxKmh.toFixed(1)),
      elevationGainM:Math.round(state.elevationGainM),elevationLossM:Math.round(state.elevationLossM),routeSamples:state.routeSamples.slice()};
    $("startButton").disabled=false; $("stopButton").disabled=true;
    state.speedKmh=null; state.speedSamples=[]; state.lastPosition=null; updateDisplay();
    renderRouteIntelligence();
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
      const replay=document.createElement("button"); replay.className="delete-ride"; replay.type="button"; replay.textContent="Replay route";
      replay.addEventListener("click",()=>showSavedRideRoute(ride));
      row.append(info,total,remove,replay); list.append(row);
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
    $("gpsSimStart").addEventListener("click",startGpsSimulation); $("gpsSimStop").addEventListener("click",stopGpsSimulation);
    $("retryGpsButton").addEventListener("click",()=>{if(!state.active)return;$("retryGpsButton").hidden=true;state.gpsRetryCount=0;startGpsWatch();});
    document.addEventListener("visibilitychange",()=>{
      if(state.active&&document.visibilityState==="visible") acquireWakeLock();
      if(state.map&&document.visibilityState==="visible") requestAnimationFrame(()=>state.map.resize());
    });
    $("coachButton").addEventListener("click",analyseRides);
    $("countrySelect").addEventListener("change",event=>{settings.countryOverride=event.target.value==="auto"?null:event.target.value;settings.speedUnit="auto";saveSettings();});
    $("unitSelect").addEventListener("change",event=>{settings.speedUnit=event.target.value;saveSettings();});
    applyRegionSettings();
    initRideMap();
    // Keep the simple 2D map as the default; the globe remains optional.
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