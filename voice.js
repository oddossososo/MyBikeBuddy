(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const KEY = "mybikebuddy-voice-v2";
  let settings = {};
  try { settings = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
  let busy = false;
  let lastAnnouncement = 0;
  let kokoro = null;
  let kokoroLoading = null;
  let currentAudioUrl = null;

  $("voiceEnabled").checked = settings.enabled !== false;
  $("kokoroVoice").value = settings.voice || "af_heart";
  window.myBikeBuddySpeak = speak;

  function setStatus(message) {
    $("voiceStatus").textContent = message;
  }

  async function loadKokoro() {
    if (kokoro) return kokoro;
    if (kokoroLoading) return kokoroLoading;

    kokoroLoading = (async () => {
      setStatus("Loading Kokoro model… The first download is large; keep this tab open.");
      const { KokoroTTS } = await import("https://esm.sh/kokoro-js@1.2.1");
      const model = "onnx-community/Kokoro-82M-v1.0-ONNX";

      if ("gpu" in navigator) {
        try {
          setStatus("Starting Kokoro with WebGPU…");
          kokoro = await KokoroTTS.from_pretrained(model, {
            dtype: "fp32",
            device: "webgpu"
          });
          setStatus("Kokoro loaded with WebGPU.");
          return kokoro;
        } catch (gpuError) {
          console.warn("Kokoro WebGPU unavailable; trying WASM.", gpuError);
        }
      }

      setStatus("Starting Kokoro with the compatibility engine…");
      kokoro = await KokoroTTS.from_pretrained(model, {
        dtype: "q8",
        device: "wasm"
      });
      setStatus("Kokoro loaded. Speech may be slower on this device.");
      return kokoro;
    })();

    try {
      return await kokoroLoading;
    } catch (error) {
      kokoro = null;
      throw error;
    } finally {
      kokoroLoading = null;
    }
  }

  function audioToWavBlob(raw) {
    const samples = raw.audio;
    const sampleRate = raw.sampling_rate || 24000;
    if (!samples || !samples.length) throw new Error("Kokoro returned empty audio.");

    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const write = (offset, value) => {
      for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
    };
    write(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    write(8, "WAVE");
    write(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, samples.length * 2, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++, offset += 2) {
      const sample = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, sample < 0 ? sample * 32768 : sample * 32767, true);
    }
    return new Blob([buffer], { type: "audio/wav" });
  }

  async function playBlob(blob) {
    if (currentAudioUrl) URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = URL.createObjectURL(blob);
    const audio = new Audio(currentAudioUrl);
    await new Promise((resolve, reject) => {
      audio.onended = resolve;
      audio.onerror = () => reject(new Error("Kokoro audio could not play."));
      audio.play().catch(reject);
    });
  }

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
    try {
      const engine = await loadKokoro();
      setStatus("Generating Kokoro speech…");
      const generated = await engine.generate(String(text).slice(0, 500), {
        voice: $("kokoroVoice").value
      });
      await playBlob(audioToWavBlob(generated));
      setStatus("Kokoro voice ready · running on this device.");
    } catch (error) {
      console.error("Kokoro TTS error:", error);
      const message = error && error.message ? error.message : String(error);
      setStatus("Kokoro couldn't start: " + message + " · Using device voice instead.");
      try {
        await deviceSpeak(text);
        setStatus("Device voice fallback is working. Kokoro issue: " + message);
      } catch (fallbackError) {
        setStatus(message + " · " + fallbackError.message);
      }
    } finally {
      busy = false;
    }
  }

  $("saveVoiceSettings").addEventListener("click", () => {
    settings = {
      enabled: $("voiceEnabled").checked,
      voice: $("kokoroVoice").value
    };
    localStorage.setItem(KEY, JSON.stringify(settings));
    setStatus("Saved. Kokoro will run locally in this browser.");
  });

  $("voiceEnabled").addEventListener("change", () => {
    if (!$("voiceEnabled").checked && "speechSynthesis" in window) window.speechSynthesis.cancel();
    settings.enabled = $("voiceEnabled").checked;
    localStorage.setItem(KEY, JSON.stringify(settings));
    setStatus(settings.enabled ? "Voice announcements enabled." : "Voice announcements paused.");
  });

  $("testVoiceButton").addEventListener("click", () => speak(
    "Hello! MyBikeBuddy voice assistant is ready. Keep your attention on the road and enjoy the journey.",
    true
  ));
  $("readCoachButton").addEventListener("click", () => speak(
    $("coachInsight").textContent || "Save a ride to get a coaching insight.",
    true
  ));

  window.setInterval(() => {
    if (!$("voiceEnabled").checked || busy) return;
    const riding = $("startButton").disabled && !$("stopButton").disabled;
    const interval = Number($("voiceInterval").value || 20) * 1000;
    if (!riding || Date.now() - lastAnnouncement < interval) return;
    const speed = window.MyBikeBuddy && window.MyBikeBuddy.getSpeed
      ? window.MyBikeBuddy.getSpeed()
      : Number($("speedValue").textContent);
    if (speed === null || !Number.isFinite(speed) || speed < 1) return;
    const unit = window.MyBikeBuddy && window.MyBikeBuddy.getUnit
      ? window.MyBikeBuddy.getUnit() : "km/h";
    const distanceUnit = window.MyBikeBuddy && window.MyBikeBuddy.getDistanceUnit
      ? window.MyBikeBuddy.getDistanceUnit() : "km";
    lastAnnouncement = Date.now();
    speak("Speed " + speed.toFixed(1) + " " + unit + ". Distance " +
      $("distanceValue").textContent + " " + distanceUnit + ".");
  }, 1000);
})();
