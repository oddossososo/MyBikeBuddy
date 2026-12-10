(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const KEY = "mybikebuddy-voice-v1";
  let settings = {};
  try { settings = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
  let busy = false;
  let lastAnnouncement = 0;
  let currentAudioUrl = null;

  $("voiceEnabled").checked = settings.enabled !== false;
  window.myBikeBuddySpeak = speak;
  $("kokoroEndpoint").value = settings.endpoint || "";
  $("kokoroVoice").value = settings.voice || "af_heart";

  function deviceSpeak(text) {
    return new Promise((resolve, reject) => {
      if (!("speechSynthesis" in window)) return reject(new Error("Device speech is unavailable."));
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = 1.02;
      utterance.onend = resolve;
      utterance.onerror = () => reject(new Error("Device speech playback failed."));
      window.speechSynthesis.speak(utterance);
    });
  }

  async function speak(text, force = false) {
    if (busy || (!force && !$("voiceEnabled").checked)) return;
    busy = true;
    const status = $("voiceStatus");
    try {
      const endpoint = $("kokoroEndpoint").value.trim();
      if (endpoint) {
        const url = new URL(endpoint);
        if (url.protocol !== "https:") throw new Error("Kokoro endpoint must use HTTPS.");
        // Accept a server root, /v1 base URL, or full speech endpoint.
        if (url.pathname === "/" || url.pathname === "") url.pathname = "/v1/audio/speech";
        else if (url.pathname.replace(/\/$/, "").endsWith("/v1")) url.pathname = url.pathname.replace(/\/$/, "") + "/audio/speech";
        status.textContent = "Connecting to Kokoro…";
        const response = await fetch(url.href, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "kokoro",
            input: String(text).slice(0, 500),
            voice: $("kokoroVoice").value,
            response_format: "mp3"
          })
        });
        if (!response.ok) {
          let detail = "";
          try {
            const body = await response.json();
            detail = body.detail || body.error?.message || body.message || "";
          } catch {}
          throw new Error("Kokoro HTTP " + response.status + (detail ? ": " + String(detail).slice(0, 180) : "."));
        }
        const blob = await response.blob();
        if (blob.size < 100 || blob.type.includes("json") || blob.type.startsWith("text/")) {
          throw new Error("Kokoro returned a non-audio response (" + (blob.type || "unknown content type") + "). Check the endpoint URL.");
        }
        if (currentAudioUrl) URL.revokeObjectURL(currentAudioUrl);
        currentAudioUrl = URL.createObjectURL(blob);
        const audio = new Audio(currentAudioUrl);
        await new Promise((resolve, reject) => {
          audio.onended = resolve;
          audio.onerror = () => reject(new Error("Kokoro audio could not play."));
          audio.play().catch(reject);
        });
        status.textContent = "Kokoro voice ready.";
      } else {
        status.textContent = "Using your device voice.";
        await deviceSpeak(text);
        status.textContent = "Device voice ready.";
      }
    } catch (error) {
      const kokoroError = error.message;
      status.textContent = kokoroError + " Trying device voice…";
      try {
        await deviceSpeak(text);
        status.textContent = "Device voice fallback is working. Kokoro issue: " + kokoroError;
      } catch (fallbackError) {
        status.textContent = fallbackError.message;
      }
    } finally {
      busy = false;
    }
  }

  $("saveVoiceSettings").addEventListener("click", () => {
    const endpoint = $("kokoroEndpoint").value.trim();
    if (endpoint) {
      try {
        const parsed = new URL(endpoint);
        if (parsed.protocol !== "https:") throw new Error();
      } catch {
        $("voiceStatus").textContent = "Please enter a valid HTTPS endpoint.";
        return;
      }
    }
    localStorage.setItem(KEY, JSON.stringify({
      enabled: $("voiceEnabled").checked,
      endpoint,
      voice: $("kokoroVoice").value
    }));
    $("voiceStatus").textContent = endpoint ? "Kokoro settings saved. Test the voice connection." : "Saved. Your device voice will be used.";
  });

  $("voiceEnabled").addEventListener("change", () => {
    if (!$("voiceEnabled").checked && "speechSynthesis" in window) window.speechSynthesis.cancel();
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    saved.enabled = $("voiceEnabled").checked;
    localStorage.setItem(KEY, JSON.stringify(saved));
    $("voiceStatus").textContent = saved.enabled ? "Voice announcements enabled." : "Voice announcements paused.";
  });

  $("testVoiceButton").addEventListener("click", () => speak("Hello! MyBikeBuddy voice assistant is ready. Keep your attention on the road and enjoy your ride.", true));
  $("readCoachButton").addEventListener("click", () => speak($("coachInsight").textContent || "Save a ride to get a coaching insight.", true));

  window.setInterval(() => {
    if (!$("voiceEnabled").checked || busy) return;
    const riding = $("startButton").disabled && !$("stopButton").disabled;
    const interval = Number($("voiceInterval").value || 20) * 1000;
    if (!riding || Date.now() - lastAnnouncement < interval) return;
    const speed = window.MyBikeBuddy && window.MyBikeBuddy.getSpeed ? window.MyBikeBuddy.getSpeed() : Number($("speedValue").textContent);
    if (speed === null || !Number.isFinite(speed) || speed < 1) return;
    const unit = window.MyBikeBuddy && window.MyBikeBuddy.getUnit ? window.MyBikeBuddy.getUnit() : "km/h";
    const distanceUnit = window.MyBikeBuddy && window.MyBikeBuddy.getDistanceUnit ? window.MyBikeBuddy.getDistanceUnit() : "km";
    lastAnnouncement = Date.now();
    speak("Speed " + speed.toFixed(1) + " " + unit + ". Distance " + $("distanceValue").textContent + " " + distanceUnit + ".");
  }, 1000);
})();
