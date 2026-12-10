(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const DB_NAME = "mybikebuddy";
  const DB_VERSION = 1;
  const STORE = "rides";
  const FILTER_SIZE = 5;
  const MAX_ACCURACY_METRES = 40;
  const MAX_PLAUSIBLE_SPEED_MPS = 45;
  const state = {
    active: false, watchId: null, startedAt: 0, elapsedBeforePause: 0,
    lastPosition: null, speedSamples: [], speed: 0, distanceM: 0,
    maxSpeed: 0, timerId: null, db: null, rides: [], deferredInstall: null
  };

  const haversine = (a, b) => {
    const toRad = (n) => n * Math.PI / 180;
    const dLat = toRad(b.latitude - a.latitude);
    const dLon = toRad(b.longitude - a.longitude);
    const x = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) *
      Math.sin(dLon / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  };

  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) return reject(new Error("IndexedDB is unavailable"));
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const store = db.createObjectStore(STORE, { keyPath: "id", autoIncrement: true });
          store.createIndex("endedAt", "endedAt");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open ride storage"));
    });
  }

  function dbRequest(mode, action) {
    return new Promise((resolve, reject) => {
      const tx = state.db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      tx.onabort = () => reject(tx.error || new Error("Storage transaction failed"));
    });
  }

  const elapsedSeconds = () => state.active
    ? Math.max(0, (Date.now() - state.startedAt) / 1000)
    : state.elapsedBeforePause;

  function formatDuration(seconds) {
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return h ? [h, m, s].map(n => String(n).padStart(2, "0")).join(":")
      : [m, s].map(n => String(n).padStart(2, "0")).join(":");
  }

  function filteredSpeed(raw) {
    state.speedSamples.push(raw);
    if (state.speedSamples.length > FILTER_SIZE) state.speedSamples.shift();
    return state.speedSamples.reduce((sum, n) => sum + n, 0) / state.speedSamples.length;
  }

  function updateDisplay() {
    const duration = elapsedSeconds();
    const average = duration > 0 ? (state.distanceM / duration) * 3.6 : 0;
    $("speedValue").textContent = state.speed.toFixed(1);
    $("durationValue").textContent = formatDuration(duration);
    $("distanceValue").textContent = (state.distanceM / 1000).toFixed(2);
    $("averageValue").textContent = average.toFixed(1);
    $("maxValue").textContent = state.maxSpeed.toFixed(1);
    $("speedBar").style.width = Math.min(100, state.speed / 60 * 100) + "%";
  }

  function setStatus(label, message) {
    $("rideStatus").innerHTML = '<span class="status-dot"></span> ' + label;
    $("gpsMessage").textContent = message;
  }

  function onPosition(position) {
    if (!state.active) return;
    const c = position.coords;
    if (!Number.isFinite(c.latitude) || !Number.isFinite(c.longitude)) return;
    if (c.accuracy && c.accuracy > MAX_ACCURACY_METRES) {
      $("gpsMessage").textContent = "GPS accuracy is low — waiting for a clearer reading.";
      return;
    }

    const current = {
      latitude: c.latitude, longitude: c.longitude,
      timestamp: position.timestamp || Date.now()
    };
    let rawSpeed = Number.isFinite(c.speed) && c.speed >= 0 ? c.speed : null;

    if (state.lastPosition) {
      const metres = haversine(state.lastPosition, current);
      const seconds = Math.max(.001, (current.timestamp - state.lastPosition.timestamp) / 1000);
      const derivedSpeed = metres / seconds;
      // Ignore impossible GPS jumps instead of inflating speed or distance.
      if (derivedSpeed > MAX_PLAUSIBLE_SPEED_MPS || metres > 250) {
        $("gpsMessage").textContent = "Ignoring a GPS jump — stabilising location…";
        return;
      }
      if (metres >= 2) state.distanceM += metres;
      if (rawSpeed === null) rawSpeed = derivedSpeed;
      state.lastPosition = current;
    } else {
      state.lastPosition = current;
      rawSpeed = rawSpeed === null ? 0 : rawSpeed;
    }

    if (rawSpeed !== null && rawSpeed <= MAX_PLAUSIBLE_SPEED_MPS) {
      state.speed = filteredSpeed(rawSpeed * 3.6);
      state.maxSpeed = Math.max(state.maxSpeed, state.speed);
    }
    $("gpsMessage").textContent = "GPS connected · accuracy " + Math.round(c.accuracy || 0) + " m · data stays on this device.";
    updateDisplay();
  }

  function onGpsError(error) {
    const messages = {
      1: "Location permission was denied. Allow location access in your browser to track a ride.",
      2: "Your device could not get a GPS position. Try moving somewhere with a clearer sky view.",
      3: "GPS took too long to respond. It will keep trying."
    };
    setStatus("GPS issue", messages[error.code] || "GPS error. Please try again.");
  }

  function startRide() {
    if (state.active) return;
    if (!("geolocation" in navigator)) {
      setStatus("Unavailable", "This browser does not support GPS location.");
      return;
    }
    if (!window.isSecureContext) {
      setStatus("Secure connection needed", "GPS requires HTTPS or localhost. Open the GitHub Pages HTTPS site.");
      return;
    }
    state.active = true;
    state.startedAt = Date.now();
    state.lastPosition = null;
    state.speedSamples = [];
    state.speed = 0;
    state.distanceM = 0;
    state.maxSpeed = 0;
    state.elapsedBeforePause = 0;
    $("startButton").disabled = true;
    $("stopButton").disabled = false;
    setStatus("GPS starting", "Waiting for GPS… keep your phone somewhere secure.");
    state.watchId = navigator.geolocation.watchPosition(onPosition, onGpsError, {
      enableHighAccuracy: true, maximumAge: 1000, timeout: 15000
    });
    state.timerId = window.setInterval(updateDisplay, 500);
    updateDisplay();
  }

  async function stopRide() {
    if (!state.active) return;
    state.active = false;
    if (state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    if (state.timerId !== null) clearInterval(state.timerId);
    state.watchId = null;
    state.timerId = null;
    state.elapsedBeforePause = Math.max(0, (Date.now() - state.startedAt) / 1000);
    const duration = state.elapsedBeforePause;
    const ride = {
      startedAt: state.startedAt,
      endedAt: Date.now(),
      durationSeconds: Math.round(duration),
      distanceMetres: Math.round(state.distanceM),
      averageKmh: duration > 0 ? Number((state.distanceM / duration * 3.6).toFixed(1)) : 0,
      maxKmh: Number(state.maxSpeed.toFixed(1))
    };
    $("startButton").disabled = false;
    $("stopButton").disabled = true;
    state.speed = 0;
    state.speedSamples = [];
    state.lastPosition = null;
    updateDisplay();
    if (ride.durationSeconds < 3 && ride.distanceMetres < 10) {
      setStatus("Ready", "Ride was too short to save. Start again when you're ready.");
      return;
    }
    try {
      await dbRequest("readwrite", store => store.add(ride));
      await loadRides();
      setStatus("Saved", "Ride saved privately on this device. Nice work!");
      toast("Ride saved to your history");
    } catch (error) {
      console.error(error);
      setStatus("Not saved", "Your ride ended, but browser storage was unavailable. Check storage settings.");
    }
  }

  async function loadRides() {
    try {
      state.rides = await dbRequest("readonly", store => store.getAll());
      state.rides.sort((a, b) => b.endedAt - a.endedAt);
      renderHistory();
    } catch (error) {
      console.error(error);
      $("historyList").textContent = "Ride history is unavailable in this browser.";
    }
  }

  function renderHistory() {
    $("rideCount").textContent = state.rides.length + (state.rides.length === 1 ? " ride" : " rides");
    const list = $("historyList");
    if (!state.rides.length) {
      list.innerHTML = '<div class="empty-state"><span>🗺️</span><strong>Your rides will appear here</strong><p>Start and save your first ride to build your history.</p></div>';
      return;
    }
    list.innerHTML = "";
    state.rides.slice(0, 8).forEach(ride => {
      const row = document.createElement("div");
      row.className = "ride-row";
      const info = document.createElement("div");
      const date = document.createElement("div");
      date.className = "ride-date";
      date.textContent = new Date(ride.endedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      const meta = document.createElement("div");
      meta.className = "ride-meta";
      meta.textContent = formatDuration(ride.durationSeconds) + " · " + ride.averageKmh.toFixed(1) + " km/h avg · " + ride.maxKmh.toFixed(1) + " max";
      info.append(date, meta);
      const total = document.createElement("div");
      total.className = "ride-total";
      total.textContent = (ride.distanceMetres / 1000).toFixed(2) + " km";
      const small = document.createElement("small");
      small.textContent = "DISTANCE";
      total.append(small);
      const remove = document.createElement("button");
      remove.className = "delete-ride";
      remove.type = "button";
      remove.textContent = "Delete";
      remove.setAttribute("aria-label", "Delete ride from " + date.textContent);
      remove.addEventListener("click", () => deleteRide(ride.id));
      row.append(info, total, remove);
      list.append(row);
    });
  }

  async function deleteRide(id) {
    try {
      await dbRequest("readwrite", store => store.delete(id));
      await loadRides();
      toast("Ride deleted");
    } catch (error) {
      console.error(error);
      toast("Could not delete that ride");
    }
  }

  function analyseRides() {
    const rides = state.rides;
    const output = $("coachInsight");
    if (!rides.length) {
      output.textContent = "Save a ride first and I’ll start spotting patterns in your distance, pace and consistency.";
      return;
    }
    const totalKm = rides.reduce((sum, r) => sum + r.distanceMetres, 0) / 1000;
    const best = rides.reduce((a, b) => a.maxKmh > b.maxKmh ? a : b);
    const average = rides.reduce((sum, r) => sum + r.averageKmh, 0) / rides.length;
    const longest = rides.reduce((a, b) => a.distanceMetres > b.distanceMetres ? a : b);
    let message = "Across " + rides.length + (rides.length === 1 ? " saved ride" : " saved rides") +
      ", you've travelled " + totalKm.toFixed(2) + " km. Your average ride speed is " + average.toFixed(1) + " km/h. ";
    message += "Your longest ride was " + (longest.distanceMetres / 1000).toFixed(2) + " km, ";
    message += "and your highest recorded speed was " + best.maxKmh.toFixed(1) + " km/h. ";
    if (rides.length > 1) {
      const recent = rides.slice(0, Math.min(3, rides.length));
      const older = rides.slice(recent.length);
      if (older.length) {
        const recentAvg = recent.reduce((s, r) => s + r.distanceMetres, 0) / recent.length;
        const olderAvg = older.reduce((s, r) => s + r.distanceMetres, 0) / older.length;
        message += recentAvg > olderAvg * 1.05 ? "Your recent rides are trending longer — great consistency." :
          recentAvg < olderAvg * .95 ? "Your recent rides have been shorter. That can be perfectly fine; ride at a pace that feels comfortable." :
          "Your ride distances have been fairly consistent.";
      } else {
        message += "Save a few more rides and I can compare your recent sessions.";
      }
    } else {
      message += "Save a few more rides and I can compare your progress over time.";
    }
    output.textContent = message;
  }

  function toast(message) {
    const old = document.querySelector(".toast");
    if (old) old.remove();
    const node = document.createElement("div");
    node.className = "toast";
    node.setAttribute("role", "status");
    node.textContent = message;
    document.body.append(node);
    window.setTimeout(() => node.remove(), 2400);
  }

  async function init() {
    $("startButton").addEventListener("click", startRide);
    $("stopButton").addEventListener("click", stopRide);
    $("coachButton").addEventListener("click", analyseRides);
    try {
      state.db = await openDatabase();
      await loadRides();
    } catch (error) {
      console.error(error);
      $("historyList").textContent = "This browser does not support local ride history.";
    }

    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./sw.js").catch(error => console.warn("Offline setup unavailable", error));
    }

    window.addEventListener("beforeinstallprompt", event => {
      event.preventDefault();
      state.deferredInstall = event;
      $("installButton").hidden = false;
    });
    $("installButton").addEventListener("click", async () => {
      if (!state.deferredInstall) return;
      state.deferredInstall.prompt();
      await state.deferredInstall.userChoice;
      state.deferredInstall = null;
      $("installButton").hidden = true;
    });
    window.addEventListener("appinstalled", () => {
      $("installButton").hidden = true;
      toast("MyBikeBuddy installed");
    });
  }

  init();
})();