(function () {
  'use strict';

  var STORE_URL = 'https://www.auta.lk';
  var STORAGE_KEY = 'auta_launch_event_config_v2';

  var defaults = {
    targetIso: '2026-12-05T18:00',
    venue: 'Colombo, Sri Lanka',
    launchedBy: 'Dhanuka Nilupul Mudalige'
  };

  var config = loadConfig();
  var soundEnabled = true;
  var isCeremonyRunning = false;
  var audioCtx = null;
  var ceremonyTimers = [];

  function scheduleCeremonyTimer(fn, delay) {
    var id = setTimeout(fn, delay);
    ceremonyTimers.push(id);
    return id;
  }

  function clearCeremonyTimers() {
    while (ceremonyTimers.length) {
      clearTimeout(ceremonyTimers.pop());
    }
  }

  function loadConfig() {
    var cfg = Object.assign({}, defaults);
    try {
      var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (saved.targetIso) cfg.targetIso = saved.targetIso;
      if (saved.venue) cfg.venue = saved.venue;
      if (saved.launchedBy) cfg.launchedBy = saved.launchedBy;
    } catch (e) {}

    var params = new URLSearchParams(window.location.search);
    if (params.get('time')) cfg.targetIso = params.get('time');
    if (params.get('venue')) cfg.venue = params.get('venue');
    if (params.get('by')) cfg.launchedBy = params.get('by');
    return cfg;
  }

  function saveConfig(newCfg) {
    config = Object.assign({}, config, newCfg);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch (e) {}
    applyConfigToDOM();
  }

  function applyConfigToDOM() {
    var venueEl = document.getElementById('event-venue-label');
    var byEl = document.getElementById('event-host-label');
    var dateEl = document.getElementById('event-date-label');

    if (venueEl) venueEl.textContent = config.venue;
    if (byEl) byEl.textContent = config.launchedBy;
    if (dateEl) {
      var d = new Date(config.targetIso);
      if (!isNaN(d.getTime())) {
        dateEl.textContent = d.toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit'
        });
      }
    }
  }

  /* =========================================================
     1. Adaptive Runway Music + Cinema Trailer Audio Engine
     ========================================================= */
  var audioMaster = null;
  var audioDry = null;
  var audioDelayBus = null;
  var musicBus = null;
  var noiseBuffer = null;
  var warmCurve = null;
  var audioUnlocked = false;
  var musicTimerId = null;
  var nextNoteTime = 0;
  var currentStep = 0;
  var musicMode = 'runway'; // 'runway' | 'ducked' | 'celebration'

  function makeWarmCurve(amount) {
    var n = 2048;
    var curve = new Float32Array(n);
    var k = amount || 1.5;
    for (var i = 0; i < n; i++) {
      var x = (i * 2) / n - 1;
      curve[i] = Math.tanh(k * x);
    }
    return curve;
  }

  function buildNoiseBuffer(ctx) {
    var len = Math.floor(ctx.sampleRate * 3.0);
    var buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (var ch = 0; ch < 2; ch++) {
      var data = buf.getChannelData(ch);
      for (var i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    return buf;
  }

  function updateSoundUI() {
    var btn = document.getElementById('btn-sound-toggle');
    var label = document.getElementById('sound-label');
    if (!btn || !label) return;
    if (!soundEnabled) {
      btn.classList.remove('is-playing');
      label.textContent = 'Muted';
    } else if (audioUnlocked && audioCtx && audioCtx.state === 'running') {
      btn.classList.add('is-playing');
      label.textContent = 'Music On';
    } else {
      btn.classList.remove('is-playing');
      label.textContent = 'Start Music';
    }
  }

  function ensureAudio(allowEvenIfMuted) {
    if (!soundEnabled && !allowEvenIfMuted) return null;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) {
      audioCtx = new AC();
      warmCurve = makeWarmCurve(1.28);
      noiseBuffer = buildNoiseBuffer(audioCtx);

      // One shared warm tube shaper + lowpass + compressor on the master bus (zero per-note DSP overhead)
      var masterShaper = audioCtx.createWaveShaper();
      masterShaper.curve = warmCurve;

      var toneCut = audioCtx.createBiquadFilter();
      toneCut.type = 'lowpass';
      toneCut.frequency.setValueAtTime(11500, audioCtx.currentTime);

      var comp = audioCtx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-15, audioCtx.currentTime);
      comp.knee.setValueAtTime(20, audioCtx.currentTime);
      comp.ratio.setValueAtTime(5, audioCtx.currentTime);
      comp.attack.setValueAtTime(0.004, audioCtx.currentTime);
      comp.release.setValueAtTime(0.2, audioCtx.currentTime);

      audioMaster = audioCtx.createGain();
      audioMaster.gain.setValueAtTime(soundEnabled ? 0.96 : 0.0, audioCtx.currentTime);
      audioMaster.connect(masterShaper);
      masterShaper.connect(toneCut);
      toneCut.connect(comp);
      comp.connect(audioCtx.destination);

      audioDry = audioCtx.createGain();
      audioDry.gain.setValueAtTime(0.92, audioCtx.currentTime);
      audioDry.connect(audioMaster);

      // Ultra-lightweight stereo spatial delay bus (replaces heavy 2.4s ConvolverNode FFT)
      var dlyL = audioCtx.createDelay(1.0);
      var dlyR = audioCtx.createDelay(1.0);
      dlyL.delayTime.setValueAtTime(0.22, audioCtx.currentTime);
      dlyR.delayTime.setValueAtTime(0.34, audioCtx.currentTime);
      var dlyFlt = audioCtx.createBiquadFilter();
      dlyFlt.type = 'lowpass';
      dlyFlt.frequency.setValueAtTime(1800, audioCtx.currentTime);
      var dlyFb = audioCtx.createGain();
      dlyFb.gain.setValueAtTime(0.28, audioCtx.currentTime);
      var dlyOut = audioCtx.createGain();
      dlyOut.gain.setValueAtTime(0.28, audioCtx.currentTime);

      dlyL.connect(dlyFlt);
      dlyFlt.connect(dlyR);
      dlyR.connect(dlyFb);
      dlyFb.connect(dlyL);
      dlyL.connect(dlyOut);
      dlyR.connect(dlyOut);
      dlyOut.connect(audioMaster);
      audioDelayBus = dlyL;

      musicBus = audioCtx.createGain();
      musicBus.gain.setValueAtTime(musicMode === 'ducked' ? 0.06 : musicMode === 'celebration' ? 0.8 : 0.62, audioCtx.currentTime);
      musicBus.connect(audioMaster);
    }

    if (audioCtx.state === 'suspended') {
      audioCtx.resume().then(function () {
        audioUnlocked = true;
        updateSoundUI();
        startMusicScheduler();
      }).catch(function () {});
    } else {
      audioUnlocked = true;
      updateSoundUI();
      startMusicScheduler();
    }

    if (audioMaster) {
      audioMaster.gain.setTargetAtTime(soundEnabled ? 0.96 : 0.0, audioCtx.currentTime, 0.04);
    }
    return audioCtx;
  }

  function setMusicMode(mode) {
    var prevMode = musicMode;
    musicMode = mode;
    if (audioCtx && prevMode !== mode && mode !== 'ducked') {
      currentStep = 0;
      nextNoteTime = audioCtx.currentTime + 0.04;
    }
    if (!musicBus || !audioCtx) return;
    var targetGain = mode === 'ducked' ? 0.04 : mode === 'celebration' ? 0.84 : 0.62;
    musicBus.gain.setTargetAtTime(targetGain, audioCtx.currentTime, mode === 'ducked' ? 0.14 : 0.45);
  }

  function routeSound(node, ctx, wetMix, panVal, delayMix, useMusicBus) {
    var target = node;
    if (typeof panVal === 'number' && ctx.createStereoPanner) {
      var panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-1, Math.min(1, panVal)), ctx.currentTime);
      node.connect(panner);
      target = panner;
    }
    target.connect(useMusicBus && musicBus ? musicBus : audioDry);
    var echoAmount = Math.max(delayMix || 0, (wetMix || 0) * 0.28);
    if (audioDelayBus && echoAmount > 0.02) {
      var dSend = ctx.createGain();
      dSend.gain.setValueAtTime(echoAmount * (useMusicBus && musicMode === 'ducked' ? 0.15 : 1), ctx.currentTime);
      target.connect(dSend);
      dSend.connect(audioDelayBus);
    }
  }

  function playNoiseHit(startTime, duration, filterType, startFreq, endFreq, gainLevel, wetMix, panVal, useMusicBus) {
    var ctx = ensureAudio();
    if (!ctx || !noiseBuffer) return;
    var safeDur = Math.min(duration, 2.8);
    var src = ctx.createBufferSource();
    src.buffer = noiseBuffer;

    var filter = ctx.createBiquadFilter();
    filter.type = filterType || 'bandpass';
    filter.frequency.setValueAtTime(Math.max(30, startFreq), startTime);
    if (endFreq && endFreq !== startFreq) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(30, endFreq), startTime + safeDur);
    }
    filter.Q.setValueAtTime(1.2, startTime);

    var g = ctx.createGain();
    g.gain.setValueAtTime(0.001, startTime);
    g.gain.linearRampToValueAtTime(gainLevel, startTime + Math.min(0.02, safeDur * 0.25));
    g.gain.exponentialRampToValueAtTime(0.001, startTime + safeDur);

    src.connect(filter);
    filter.connect(g);
    routeSound(g, ctx, wetMix || 0.4, panVal, 0, useMusicBus);

    src.start(startTime);
    src.stop(startTime + safeDur + 0.04);
  }

  /* ----- Dual Adaptive Music Tracks: Dark Runway (92 BPM) -> Afterparty Anthem (118 BPM) ----- */
  // Track 1 (Pre-Launch Idle): Dark Luxury Fashion Runway (Am9 -> Fmaj7 -> Dm9 -> Em7 @ 92 BPM)
  var RUNWAY_CHORDS = [
    { bass: 55.0, pad: [220.0, 261.63, 329.63, 392.0, 493.88], arp: [440.0, 523.25, 659.25, 783.99, 987.77] },
    { bass: 43.65, pad: [174.61, 220.0, 261.63, 329.63, 440.0], arp: [349.23, 440.0, 523.25, 659.25, 880.0] },
    { bass: 36.71, pad: [146.83, 174.61, 220.0, 261.63, 329.63], arp: [293.66, 349.23, 440.0, 523.25, 659.25] },
    { bass: 41.20, pad: [164.81, 196.0, 246.94, 293.66, 392.0], arp: [329.63, 392.0, 493.88, 587.33, 783.99] }
  ];

  // Track 2 (Post-Launch Celebration): Euphoric Uplifting Fashion Afterparty House (Cmaj9 -> Gmaj7 -> Am9 -> Fmaj7 @ 118 BPM)
  var CELEBRATION_CHORDS = [
    { bass: 65.41, pad: [261.63, 329.63, 392.0, 493.88, 587.33], lead: [523.25, 659.25, 783.99, 987.77, 1046.5] },
    { bass: 49.00, pad: [196.0, 246.94, 293.66, 369.99, 493.88], lead: [587.33, 739.99, 783.99, 987.77, 1174.66] },
    { bass: 55.00, pad: [220.0, 261.63, 329.63, 392.0, 493.88], lead: [523.25, 659.25, 783.99, 880.0, 1046.5] },
    { bass: 43.65, pad: [174.61, 220.0, 261.63, 329.63, 440.0], lead: [523.25, 659.25, 698.46, 880.0, 1046.5] }
  ];

  function getActiveBpm() {
    return musicMode === 'celebration' ? 118 : 92;
  }

  function playMusicPad(ctx, time, notes, barDur) {
    // Use 3 warm voices per bar to minimize audio node churn
    for (var idx = 0; idx < Math.min(3, notes.length); idx++) {
      var freq = notes[idx];
      var o = ctx.createOscillator();
      var g = ctx.createGain();
      var flt = ctx.createBiquadFilter();
      o.type = idx === 0 ? 'triangle' : 'sine';
      o.frequency.setValueAtTime(freq * (idx % 2 === 0 ? 0.998 : 1.002), time);

      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(360, time);
      flt.frequency.linearRampToValueAtTime(musicMode === 'celebration' ? 1250 : 760, time + barDur * 0.55);
      flt.frequency.linearRampToValueAtTime(340, time + barDur);

      g.gain.setValueAtTime(0.001, time);
      g.gain.linearRampToValueAtTime(0.048, time + 0.5);
      g.gain.setValueAtTime(0.048, time + barDur - 0.5);
      g.gain.exponentialRampToValueAtTime(0.001, time + barDur);

      o.connect(flt);
      flt.connect(g);
      routeSound(g, ctx, 0.4, (idx - 1) * 0.3, 0.14, true);
      o.start(time);
      o.stop(time + barDur + 0.05);
    }
  }

  function playMusicSub808(ctx, time, freq, dur) {
    var o = ctx.createOscillator();
    var flt = ctx.createBiquadFilter();
    var g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(freq * 1.12, time);
    o.frequency.exponentialRampToValueAtTime(freq, time + 0.045);

    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(210, time);

    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(0.28, time + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);

    o.connect(flt);
    flt.connect(g);
    routeSound(g, ctx, 0, 0, 0, true);
    o.start(time);
    o.stop(time + dur + 0.04);
  }

  function playMusicKick(ctx, time, punch) {
    var o = ctx.createOscillator();
    var g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(105, time);
    o.frequency.exponentialRampToValueAtTime(34, time + 0.18);
    g.gain.setValueAtTime(punch, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.26);
    o.connect(g);
    routeSound(g, ctx, 0.08, 0, 0, true);
    o.start(time);
    o.stop(time + 0.28);
  }

  function playMusicRhodes(ctx, time, freq, pan) {
    var carrier = ctx.createOscillator();
    var mod = ctx.createOscillator();
    var modGain = ctx.createGain();
    var g = ctx.createGain();

    carrier.type = 'sine';
    carrier.frequency.setValueAtTime(freq, time);
    mod.type = 'sine';
    mod.frequency.setValueAtTime(freq * 2, time);
    modGain.gain.setValueAtTime(freq * 0.45, time);
    modGain.gain.exponentialRampToValueAtTime(1, time + 0.14);

    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(musicMode === 'celebration' ? 0.095 : 0.072, time + 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.65);

    mod.connect(modGain);
    modGain.connect(carrier.frequency);
    carrier.connect(g);
    routeSound(g, ctx, 0.55, pan, 0.42, true);
    mod.start(time);
    carrier.start(time);
    mod.stop(time + 0.7);
    carrier.stop(time + 0.7);
  }

  function playMusicPluckLead(ctx, time, freq, pan) {
    // Bright festival house pluck synth (distinct from pre-launch Rhodes)
    var o1 = ctx.createOscillator();
    var o2 = ctx.createOscillator();
    var flt = ctx.createBiquadFilter();
    var g = ctx.createGain();
    o1.type = 'sawtooth';
    o2.type = 'triangle';
    o1.frequency.setValueAtTime(freq, time);
    o2.frequency.setValueAtTime(freq * 2, time);
    o1.detune.setValueAtTime(-5, time);
    o2.detune.setValueAtTime(5, time);

    flt.type = 'lowpass';
    flt.frequency.setValueAtTime(3800, time);
    flt.frequency.exponentialRampToValueAtTime(650, time + 0.24);

    g.gain.setValueAtTime(0.001, time);
    g.gain.linearRampToValueAtTime(0.075, time + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.34);

    o1.connect(flt);
    o2.connect(flt);
    flt.connect(g);
    routeSound(g, ctx, 0.6, pan, 0.45, true);
    o1.start(time);
    o2.start(time);
    o1.stop(time + 0.38);
    o2.stop(time + 0.38);
  }

  function scheduleMusicStep(step, time) {
    if (!audioCtx || !soundEnabled || audioCtx.state !== 'running') return;
    var bpm = getActiveBpm();
    var sixteenthDur = 60 / bpm / 4;
    var s = step % 16;

    if (musicMode === 'celebration') {
      // ----- POST-LAUNCH TRACK: 118 BPM Euphoric Fashion Afterparty House -----
      var cIdx = Math.floor(step / 16) % CELEBRATION_CHORDS.length;
      var cChord = CELEBRATION_CHORDS[cIdx];

      if (s === 0) {
        playMusicPad(audioCtx, time, cChord.pad, sixteenthDur * 16);
      }
      // Four-on-the-floor energetic house kick
      if (s % 4 === 0) {
        playMusicKick(audioCtx, time, 0.44);
      }
      // Bouncy rolling octave festival bassline
      var bassPattern = [0, 2, 3, 6, 8, 10, 12, 14];
      if (bassPattern.indexOf(s) !== -1) {
        var isHighOct = s === 2 || s === 6 || s === 10 || s === 14;
        playMusicSub808(audioCtx, time, cChord.bass * (isHighOct ? 2 : 1), sixteenthDur * 1.45);
      }
      // Punchy house clap/snare on 2 & 4
      if (s === 4 || s === 12) {
        playNoiseHit(time, 0.14, 'bandpass', 1750, 950, 0.18, 0.7, 0, true);
      }
      // Classic offbeat open house hi-hat + bright 1/16 shaker sparkle
      if (s % 4 === 2) {
        playNoiseHit(time, 0.16, 'highpass', 6400, 5200, 0.085, 0.45, 0.3, true);
      } else if (s % 2 === 1) {
        playNoiseHit(time, 0.03, 'highpass', 8800, 7200, 0.028, 0.25, -0.3, true);
      }
      // Catchy uplifting festival pluck melody
      var leadPattern = [0, 3, 6, 8, 10, 12, 14, 15];
      var lPos = leadPattern.indexOf(s);
      if (lPos !== -1) {
        var motifIdx = [0, 2, 3, 4, 2, 3, 4, 1][lPos];
        playMusicPluckLead(audioCtx, time, cChord.lead[motifIdx], (lPos % 2 === 0 ? -0.45 : 0.45));
      }
      return;
    }

    // ----- PRE-LAUNCH TRACK: 92 BPM Dark Luxury Runway Groove -----
    var barIdx = Math.floor(step / 16) % RUNWAY_CHORDS.length;
    var chord = RUNWAY_CHORDS[barIdx];

    if (s === 0) {
      playMusicPad(audioCtx, time, chord.pad, sixteenthDur * 16);
    }

    if (s === 0 || s === 6 || s === 10) {
      playMusicSub808(audioCtx, time, chord.bass, s === 0 ? 0.65 : 0.42);
      playMusicKick(audioCtx, time, 0.24);
    }

    if (s === 4 || s === 12) {
      playNoiseHit(time, 0.11, 'bandpass', 1450, 900, 0.095, 0.65, s === 4 ? -0.15 : 0.15, true);
    }

    if (s % 2 === 0) {
      var isOpen = s === 14;
      playNoiseHit(time, isOpen ? 0.12 : 0.032, 'highpass', 7200, 6200, isOpen ? 0.045 : 0.028, 0.3, (s % 4 === 0 ? -0.25 : 0.25), true);
    }

    var arpSteps = [0, 3, 6, 8, 11, 14];
    var arpPos = arpSteps.indexOf(s);
    if (arpPos !== -1) {
      var noteFreq = chord.arp[(arpPos + barIdx) % chord.arp.length];
      playMusicRhodes(audioCtx, time, noteFreq, (arpPos % 2 === 0 ? -0.45 : 0.45));
    }
  }

  function startMusicScheduler() {
    if (musicTimerId || !audioCtx) return;
    nextNoteTime = audioCtx.currentTime + 0.05;
    musicTimerId = setInterval(function () {
      if (document.hidden || !audioCtx || audioCtx.state !== 'running') return;
      var stepLen = 60 / getActiveBpm() / 4;
      if (nextNoteTime < audioCtx.currentTime - 0.12) {
        nextNoteTime = audioCtx.currentTime + 0.02;
      }
      while (nextNoteTime < audioCtx.currentTime + 0.18) {
        scheduleMusicStep(currentStep, nextNoteTime);
        nextNoteTime += stepLen;
        currentStep = (currentStep + 1) % 64;
      }
    }, 65);
  }

  /* ----- Cinematic Hollywood & Stadium Launch FX ----- */
  function playCountdownRiser(durationSec) {
    var ctx = ensureAudio();
    if (!ctx || !noiseBuffer) return;
    var now = ctx.currentTime;

    // Reverse cymbal / turbine air intake sweep (no harsh sawtooth buzz)
    var src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;

    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.setValueAtTime(1.8, now);
    bp.frequency.setValueAtTime(140, now);
    bp.frequency.exponentialRampToValueAtTime(6200, now + durationSec);

    var g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(0.32, now + durationSec * 0.92);
    g.gain.exponentialRampToValueAtTime(0.001, now + durationSec + 0.05);

    src.connect(bp);
    bp.connect(g);
    routeSound(g, ctx, 0.55, 0, 0, false);
    src.start(now);
    src.stop(now + durationSec + 0.1);
  }

  function playCountdownBeat(stepNumber) {
    var ctx = ensureAudio();
    if (!ctx) return;
    var now = ctx.currentTime;
    var isFinalThree = stepNumber <= 3;

    // 1. Saturated 808 Taiko Sub-Slam (tight pulse for 10..4, heavy stadium slam for 3..1)
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isFinalThree ? 140 : 112, now);
    osc.frequency.exponentialRampToValueAtTime(isFinalThree ? 28 : 38, now + (isFinalThree ? 0.52 : 0.28));
    gain.gain.setValueAtTime(isFinalThree ? 0.95 : 0.62, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isFinalThree ? 0.65 : 0.34));
    osc.connect(gain);
    routeSound(gain, ctx, isFinalThree ? 0.35 : 0.2, 0, 0, false);
    osc.start(now);
    osc.stop(now + 0.7);

    // 2. Deep cinematic room thunder crack
    playNoiseHit(now, isFinalThree ? 0.38 : 0.16, 'lowpass', isFinalThree ? 560 : 380, 130, isFinalThree ? 0.55 : 0.28, 0.7, 0, false);

    // 3. Dark Hollywood "BRAAAM" climbing cleanly from 10 down to 1
    var stepIndex = Math.max(0, Math.min(9, 10 - stepNumber)); // 0 for "10", 9 for "1"
    var braamBase = 41.2 * Math.pow(1.06, stepIndex);
    var harmonics = isFinalThree ? [braamBase, braamBase * 1.5, braamBase * 2] : [braamBase, braamBase * 2];
    harmonics.forEach(function (f, i) {
      var o = ctx.createOscillator();
      var flt = ctx.createBiquadFilter();
      var g = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(f * (i === 1 ? 1.004 : 0.996), now);
      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(isFinalThree ? 640 : 380, now);
      flt.frequency.exponentialRampToValueAtTime(160, now + (isFinalThree ? 0.75 : 0.42));

      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(isFinalThree ? 0.18 : 0.1, now + 0.025);
      g.gain.exponentialRampToValueAtTime(0.001, now + (isFinalThree ? 0.78 : 0.45));

      o.connect(flt);
      flt.connect(g);
      routeSound(g, ctx, 0.68, i === 0 ? -0.35 : i === 2 ? 0.35 : 0, 0, false);
      o.start(now);
      o.stop(now + 0.82);
    });

    // 4. Precision clockwork metallic ping-pong tick
    playNoiseHit(now, 0.055, 'bandpass', 2400 + stepIndex * 120, 2000, 0.34, 0.4, 0, false);

    // 5. On final "1", stadium drum buildup + dramatic 140ms breath right before Ignition
    if (stepNumber === 1) {
      [0.20, 0.37, 0.52, 0.64, 0.74].forEach(function (offset, idx) {
        playNoiseHit(now + offset, 0.12, 'bandpass', 1000 + idx * 240, 600, 0.26 + idx * 0.06, 0.5, idx % 2 === 0 ? -0.35 : 0.35, false);
      });
    }
  }

  function playIgnitionSweep() {
    var ctx = ensureAudio();
    if (!ctx) return;
    var now = ctx.currentTime;

    // Reverse cymbal air suck-in cutting off sharply for dramatic drop impact
    playNoiseHit(now, 0.54, 'bandpass', 420, 7400, 0.55, 0.6, 0, false);

    // Crisp heartbeat double-thump
    [0.0, 0.24].forEach(function (tOff, idx) {
      var t = now + tOff;
      var hb = ctx.createOscillator();
      var hg = ctx.createGain();
      hb.type = 'sine';
      hb.frequency.setValueAtTime(idx === 0 ? 90 : 115, t);
      hb.frequency.exponentialRampToValueAtTime(34, t + 0.18);
      hg.gain.setValueAtTime(0.65, t);
      hg.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      hb.connect(hg);
      routeSound(hg, ctx, 0.4, 0, 0, false);
      hb.start(t);
      hb.stop(t + 0.25);
    });
  }

  function playCannonBlast(panVal) {
    var ctx = ensureAudio();
    if (!ctx) return;
    var now = ctx.currentTime;

    var thump = ctx.createOscillator();
    var tg = ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(210, now);
    thump.frequency.exponentialRampToValueAtTime(42, now + 0.24);
    tg.gain.setValueAtTime(0.65, now);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    thump.connect(tg);
    routeSound(tg, ctx, 0.4, panVal, 0, false);
    thump.start(now);
    thump.stop(now + 0.3);

    // Pressurized CO2 burst roar
    playNoiseHit(now, 0.55, 'highpass', 1500, 520, 0.52, 0.55, panVal, false);
  }

  function playRocketWhistle(panVal) {
    var ctx = ensureAudio();
    if (!ctx) return;
    playNoiseHit(ctx.currentTime, 0.42, 'bandpass', 950, 2900, 0.16, 0.55, panVal, false);
  }

  function playFireworkExplosion(panVal) {
    var ctx = ensureAudio();
    if (!ctx) return;
    var now = ctx.currentTime;

    var shell = ctx.createOscillator();
    var sg = ctx.createGain();
    shell.type = 'sine';
    shell.frequency.setValueAtTime(92, now);
    shell.frequency.exponentialRampToValueAtTime(24, now + 0.52);
    sg.gain.setValueAtTime(0.68, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.56);
    shell.connect(sg);
    routeSound(sg, ctx, 0.7, panVal, 0, false);
    shell.start(now);
    shell.stop(now + 0.6);

    playNoiseHit(now, 0.36, 'lowpass', 1800, 220, 0.5, 0.65, panVal, false);
    for (var c = 0; c < 4; c++) {
      var delay = 0.08 + c * 0.07 + Math.random() * 0.03;
      var spreadPan = Math.max(-1, Math.min(1, panVal + (Math.random() - 0.5) * 0.5));
      playNoiseHit(now + delay, 0.06, 'bandpass', 2400 + Math.random() * 1600, 1400, 0.18, 0.45, spreadPan, false);
    }
  }

  function playLaunchFanfare() {
    var ctx = ensureAudio();
    if (!ctx) return;
    var now = ctx.currentTime;

    // 1. Massive cinema sub-drop impact
    var boom = ctx.createOscillator();
    var bGain = ctx.createGain();
    boom.type = 'sine';
    boom.frequency.setValueAtTime(170, now);
    boom.frequency.exponentialRampToValueAtTime(25, now + 1.55);
    bGain.gain.setValueAtTime(1.0, now);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 1.7);
    boom.connect(bGain);
    routeSound(bGain, ctx, 0.4, 0, 0, false);
    boom.start(now);
    boom.stop(now + 1.75);

    // 2. Wide satin curtain crash + cheering stadium crowd swell
    playNoiseHit(now, 2.0, 'highpass', 2400, 950, 0.48, 0.75, 0, false);
    playNoiseHit(now + 0.12, 2.5, 'bandpass', 720, 1450, 0.28, 0.75, 0, false);

    // 3. Warm lush cinema strings/brass swell (5 clean voices)
    var chordNotes = [
      { f: 110.0, p: 0 },
      { f: 164.81, p: -0.35 },
      { f: 220.0, p: 0.35 },
      { f: 329.63, p: -0.55 },
      { f: 493.88, p: 0.55 }
    ];
    chordNotes.forEach(function (item) {
      var o = ctx.createOscillator();
      var flt = ctx.createBiquadFilter();
      var g = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(item.f, now);

      flt.type = 'lowpass';
      flt.frequency.setValueAtTime(360, now);
      flt.frequency.exponentialRampToValueAtTime(2800, now + 0.65);
      flt.frequency.exponentialRampToValueAtTime(980, now + 3.4);

      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(0.11, now + 0.12);
      g.gain.exponentialRampToValueAtTime(0.001, now + 3.6);

      o.connect(flt);
      flt.connect(g);
      routeSound(g, ctx, 0.75, item.p, 0.2, false);
      o.start(now);
      o.stop(now + 3.7);
    });

    // 4. Sparkling Rhodes bell triumph motif echoing in stereo delay
    var motif = [440.0, 523.25, 659.25, 783.99, 987.77, 1046.5];
    motif.forEach(function (freq, idx) {
      playMusicRhodes(ctx, now + 0.08 + idx * 0.11, freq, idx % 2 === 0 ? -0.55 : 0.55);
    });
  }

  /* =========================================================
     2. Lightweight Canvas2D Embers, Shockwaves, Fireworks & Cannons
     ========================================================= */
  var canvas = document.getElementById('particles-canvas');
  var c2d = canvas ? canvas.getContext('2d') : null;
  var particles = [];
  var lastCanvasFrame = 0;

  function isMobileViewport() {
    return window.innerWidth < 768;
  }

  function resizeCanvas() {
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }

  function spawnAmbientEmber() {
    if (!canvas) return null;
    var launched = document.body.classList.contains('is-launched');
    return {
      kind: 'ember',
      x: Math.random() * canvas.width,
      y: canvas.height + 10,
      vx: (Math.random() - 0.5) * (launched ? 0.8 : 0.45),
      vy: -(0.45 + Math.random() * (launched ? 1.4 : 0.9)),
      size: 1.4 + Math.random() * (launched ? 2.6 : 2.0),
      alpha: 0.25 + Math.random() * 0.45,
      color: Math.random() > 0.35 ? '#d9383a' : '#ffffff'
    };
  }

  function spawnShockwaveRing(x, y, maxRadius, color, lineWidth) {
    if (!canvas) return;
    particles.push({
      kind: 'ring',
      x: x,
      y: y,
      radius: 14,
      maxRadius: maxRadius || Math.max(canvas.width, canvas.height) * 0.65,
      speed: 14,
      alpha: 0.92,
      lineWidth: lineWidth || 4,
      color: color || '#d9383a'
    });
  }

  function fireConfettiCannon(originX, originY, baseAngle, spread, count) {
    if (!canvas) return;
    var colors = ['#d9383a', '#ffffff', '#ef4444', '#facc15', '#22c55e', '#e4e4e7'];
    var maxCap = isMobileViewport() ? 140 : 280;
    for (var i = 0; i < count; i++) {
      if (particles.length >= maxCap) break;
      var angle = baseAngle + (Math.random() - 0.5) * spread;
      var speed = 9 + Math.random() * 16;
      particles.push({
        kind: 'confetti',
        x: originX,
        y: originY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        w: 6 + Math.random() * 7,
        h: 4 + Math.random() * 5,
        rot: Math.random() * 360,
        vrot: (Math.random() - 0.5) * 14,
        alpha: 1,
        gravity: 0.24,
        drag: 0.985,
        color: colors[i % colors.length]
      });
    }
  }

  function burstConfetti() {
    if (!canvas) return;
    var w = canvas.width;
    var h = canvas.height;
    var mobile = isMobileViewport();
    fireConfettiCannon(w * 0.5, h * 0.45, -Math.PI / 2, Math.PI * 1.9, mobile ? 55 : 110);
    fireConfettiCannon(w * 0.06, h * 0.94, -Math.PI / 3.1, 0.72, mobile ? 35 : 70);
    fireConfettiCannon(w * 0.94, h * 0.94, -Math.PI * (2.1 / 3.1), 0.72, mobile ? 35 : 70);
    playCannonBlast(-0.75);
    scheduleCeremonyTimer(function () {
      playCannonBlast(0.75);
    }, 60);
  }

  function explodeFirework(x, y) {
    if (!canvas) return;
    var panVal = canvas.width > 0 ? (x / canvas.width) * 2 - 1 : 0;
    playFireworkExplosion(panVal);
    var palettes = ['#d9383a', '#ffffff', '#facc15', '#fb7185'];
    var mainColor = palettes[Math.floor(Math.random() * palettes.length)];
    spawnShockwaveRing(x, y, 150, mainColor, 2.5);
    var sparkCount = isMobileViewport() ? 24 : 42;
    for (var i = 0; i < sparkCount; i++) {
      var angle = (Math.PI * 2 * i) / sparkCount + (Math.random() - 0.5) * 0.14;
      var speed = 2.5 + Math.random() * 6.2;
      particles.push({
        kind: 'spark',
        x: x,
        y: y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 1.8 + Math.random() * 2.0,
        alpha: 1,
        decay: 0.02 + Math.random() * 0.012,
        gravity: 0.08,
        color: i % 3 === 0 ? '#ffffff' : mainColor
      });
    }
  }

  function launchFireworkRocket(startXNorm, targetYNorm) {
    if (!canvas) return;
    playRocketWhistle(startXNorm * 2 - 1);
    particles.push({
      kind: 'rocket',
      x: canvas.width * startXNorm,
      y: canvas.height + 10,
      targetY: canvas.height * targetYNorm,
      vx: (Math.random() - 0.5) * 1.6,
      vy: -(13 + Math.random() * 5),
      color: Math.random() > 0.4 ? '#d9383a' : '#facc15'
    });
  }

  function tickParticles(nowTs) {
    if (!c2d || !canvas) return;
    requestAnimationFrame(tickParticles);
    if (document.hidden) return;

    var hasBurstFx = particles.some(function (item) { return item.kind !== 'ember'; });
    // Throttle ambient ember redraws to ~20fps when idle to keep CPU/GPU near 0%
    if (!hasBurstFx && nowTs - lastCanvasFrame < 48) return;
    lastCanvasFrame = nowTs;

    c2d.clearRect(0, 0, canvas.width, canvas.height);

    var emberCount = 0;
    var maxEmbers = isMobileViewport() ? 8 : (document.body.classList.contains('is-launched') ? 22 : 14);
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      if (p.kind === 'ember') {
        emberCount++;
        p.x += p.vx * (hasBurstFx ? 1 : 2.2);
        p.y += p.vy * (hasBurstFx ? 1 : 2.2);
        c2d.globalAlpha = p.alpha;
        c2d.fillStyle = p.color;
        c2d.beginPath();
        c2d.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        c2d.fill();
        if (p.y < -15) particles.splice(i, 1);
      } else if (p.kind === 'ring') {
        p.radius += p.speed;
        p.speed *= 0.965;
        p.alpha -= 0.025;
        if (p.alpha <= 0 || p.radius > p.maxRadius) {
          particles.splice(i, 1);
          continue;
        }
        c2d.globalAlpha = Math.max(0, p.alpha);
        c2d.strokeStyle = p.color;
        c2d.lineWidth = p.lineWidth;
        c2d.beginPath();
        c2d.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        c2d.stroke();
      } else if (p.kind === 'rocket') {
        p.x += p.vx;
        p.y += p.vy;
        p.vy *= 0.985;
        c2d.globalAlpha = 0.35;
        c2d.fillStyle = p.color;
        c2d.beginPath();
        c2d.arc(p.x, p.y, 7, 0, Math.PI * 2);
        c2d.fill();
        c2d.globalAlpha = 1;
        c2d.fillStyle = '#ffffff';
        c2d.beginPath();
        c2d.arc(p.x, p.y, 2.8, 0, Math.PI * 2);
        c2d.fill();
        if (p.y <= p.targetY || p.vy > -3.5) {
          explodeFirework(p.x, p.y);
          particles.splice(i, 1);
        }
      } else if (p.kind === 'spark') {
        p.vx *= 0.97;
        p.vy = p.vy * 0.97 + p.gravity;
        p.x += p.vx;
        p.y += p.vy;
        p.alpha -= p.decay;
        if (p.alpha <= 0) {
          particles.splice(i, 1);
          continue;
        }
        c2d.globalAlpha = Math.max(0, p.alpha * 0.32);
        c2d.fillStyle = p.color;
        c2d.beginPath();
        c2d.arc(p.x, p.y, p.size * 2.1, 0, Math.PI * 2);
        c2d.fill();
        c2d.globalAlpha = Math.max(0, p.alpha);
        c2d.beginPath();
        c2d.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        c2d.fill();
      } else {
        p.vx *= p.drag;
        p.vy = p.vy * p.drag + p.gravity;
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vrot;
        p.alpha -= 0.006;
        if (p.alpha <= 0 || p.y > canvas.height + 40) {
          particles.splice(i, 1);
          continue;
        }
        c2d.save();
        c2d.globalAlpha = Math.max(0, p.alpha);
        c2d.translate(p.x, p.y);
        c2d.rotate((p.rot * Math.PI) / 180);
        c2d.fillStyle = p.color;
        c2d.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        c2d.restore();
      }
    }
    c2d.globalAlpha = 1;

    while (emberCount < maxEmbers) {
      var e = spawnAmbientEmber();
      if (e) {
        e.y = Math.random() * canvas.height;
        particles.push(e);
        emberCount++;
      } else {
        break;
      }
    }
  }

  /* =========================================================
     3. Countdown Timer & Dramatic 3-2-1 Stage Ceremony
     ========================================================= */
  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function updateCountdown() {
    var targetMs = new Date(config.targetIso).getTime();
    if (isNaN(targetMs)) targetMs = Date.now() + 86400000;
    var diff = Math.max(0, targetMs - Date.now());

    var days = Math.floor(diff / 86400000);
    var hrs = Math.floor((diff % 86400000) / 3600000);
    var mins = Math.floor((diff % 3600000) / 60000);
    var secs = Math.floor((diff % 60000) / 1000);

    var dEl = document.getElementById('cd-days');
    var hEl = document.getElementById('cd-hours');
    var mEl = document.getElementById('cd-mins');
    var sEl = document.getElementById('cd-secs');
    if (dEl) dEl.textContent = pad2(days);
    if (hEl) hEl.textContent = pad2(hrs);
    if (mEl) mEl.textContent = pad2(mins);
    if (sEl) sEl.textContent = pad2(secs);
  }

  function triggerFlashAndCurtains() {
    var flash = document.getElementById('stage-flash');
    var curtains = document.getElementById('stage-curtains');
    if (flash) {
      flash.classList.remove('is-flashing');
      void flash.offsetWidth;
      flash.classList.add('is-flashing');
      scheduleCeremonyTimer(function () {
        flash.classList.remove('is-flashing');
      }, 950);
    }
    if (curtains) {
      curtains.classList.remove('is-opening');
      void curtains.offsetWidth;
      curtains.classList.add('is-opening');
      scheduleCeremonyTimer(function () {
        curtains.classList.remove('is-opening');
      }, 1150);
    }
  }

  function completeReveal() {
    isCeremonyRunning = false;
    var overlay = document.getElementById('ceremony-overlay');
    if (overlay) {
      overlay.classList.remove('is-active');
      overlay.classList.remove('is-ignition');
    }

    triggerFlashAndCurtains();
    document.body.classList.add('is-launched');

    var pill = document.getElementById('event-status-pill');
    var pillText = document.getElementById('event-status-text');
    if (pill) pill.classList.add('is-live');
    if (pillText) pillText.textContent = 'LIVE NOW • WWW.AUTA.LK';

    var headline = document.getElementById('stage-headline');
    if (headline) {
      headline.innerHTML = '<span class="live-domain-word">WWW.AUTA.LK</span> <span class="accent-word">IS LIVE</span>';
    }

    playLaunchFanfare();
    scheduleCeremonyTimer(function () {
      setMusicMode('celebration');
    }, 1100);

    if (canvas) {
      var cx = canvas.width * 0.5;
      var cy = canvas.height * 0.44;
      spawnShockwaveRing(cx, cy, Math.max(canvas.width, canvas.height) * 0.72, '#ffffff', 5);
      scheduleCeremonyTimer(function () {
        spawnShockwaveRing(cx, cy, Math.max(canvas.width, canvas.height) * 0.78, '#d9383a', 4);
      }, 140);
    }

    burstConfetti();
    launchFireworkRocket(0.22, 0.28);
    launchFireworkRocket(0.78, 0.26);

    scheduleCeremonyTimer(function () {
      launchFireworkRocket(0.5, 0.22);
      launchFireworkRocket(0.32, 0.34);
    }, 450);

    scheduleCeremonyTimer(function () {
      burstConfetti();
      launchFireworkRocket(0.68, 0.25);
      launchFireworkRocket(0.18, 0.32);
    }, 950);

    scheduleCeremonyTimer(function () {
      launchFireworkRocket(0.82, 0.3);
      launchFireworkRocket(0.45, 0.24);
    }, 1550);
  }

  function triggerLaunchCeremony() {
    if (isCeremonyRunning) return;
    if (document.body.classList.contains('is-launched')) {
      triggerFlashAndCurtains();
      burstConfetti();
      launchFireworkRocket(0.25, 0.26);
      launchFireworkRocket(0.75, 0.26);
      playLaunchFanfare();
    scheduleCeremonyTimer(function () {
      setMusicMode('celebration');
    }, 1100);
      return;
    }

    clearCeremonyTimers();
    isCeremonyRunning = true;
    ensureAudio();

    var overlay = document.getElementById('ceremony-overlay');
    var countEl = document.getElementById('ceremony-count');
    var brandFlashEl = document.getElementById('ceremony-brand-flash');
    var captionEl = document.getElementById('ceremony-caption');
    var pulseRing = document.getElementById('ceremony-pulse-ring');
    var progressFill = document.getElementById('ceremony-progress-fill');

    if (!overlay || !countEl) {
      completeReveal();
      return;
    }

    overlay.classList.remove('is-ignition');
    countEl.style.display = '';
    if (brandFlashEl) brandFlashEl.classList.remove('is-visible');
    if (progressFill) progressFill.style.width = '8%';

    var steps = [
      { num: '10', cap: 'INITIALIZING LAUNCH SEQUENCE', prog: '10%', delay: 820 },
      { num: '9', cap: 'SYNCING AUTA DIGITAL FLAGSHIP', prog: '20%', delay: 820 },
      { num: '8', cap: 'LOADING 57 EXCLUSIVE BACK PRINTS', prog: '30%', delay: 820 },
      { num: '7', cap: 'ARMING 240 GSM OVERSIZED DROP', prog: '40%', delay: 820 },
      { num: '6', cap: 'CONNECTING ISLANDWIDE CHECKOUT', prog: '50%', delay: 820 },
      { num: '5', cap: 'STAGE SPOTLIGHTS TO FULL POWER', prog: '60%', delay: 820 },
      { num: '4', cap: 'FINAL SYSTEM LOCK // GET READY', prog: '70%', delay: 860 },
      { num: '3', cap: 'PREPARING OFFICIAL STORE LAUNCH', prog: '80%', delay: 940 },
      { num: '2', cap: 'AUTA CLOTHING SRI LANKA', prog: '90%', delay: 940 },
      { num: '1', cap: 'WEAR YOUR IDENTITY', prog: '96%', delay: 960 }
    ];

    overlay.classList.add('is-active');
    setMusicMode('ducked');
    playCountdownRiser(8.9);
    var idx = 0;

    function triggerBeatPulse() {
      if (!pulseRing) return;
      pulseRing.classList.remove('is-ping');
      void pulseRing.offsetWidth;
      pulseRing.classList.add('is-ping');
    }

    function showStep() {
      if (idx >= steps.length) {
        // Ignition climax flash with AUTA brand slam before curtain reveal
        overlay.classList.add('is-ignition');
        countEl.style.display = 'none';
        if (brandFlashEl) brandFlashEl.classList.add('is-visible');
        if (captionEl) captionEl.textContent = 'NOW LAUNCHING AUTA.LK';
        if (progressFill) progressFill.style.width = '100%';
        triggerBeatPulse();
        playIgnitionSweep();
        scheduleCeremonyTimer(completeReveal, 650);
        return;
      }

      var s = steps[idx];
      countEl.textContent = s.num;
      countEl.style.animation = 'none';
      void countEl.offsetWidth;
      countEl.style.animation = 'countPop 0.85s cubic-bezier(0.16, 1, 0.3, 1)';
      if (captionEl) captionEl.textContent = s.cap;
      if (progressFill) progressFill.style.width = s.prog;
      triggerBeatPulse();
      playCountdownBeat(10 - idx);
      idx++;
      scheduleCeremonyTimer(showStep, s.delay);
    }

    showStep();
  }

  function resetCeremony() {
    clearCeremonyTimers();
    isCeremonyRunning = false;
    var overlay = document.getElementById('ceremony-overlay');
    var countEl = document.getElementById('ceremony-count');
    var brandFlashEl = document.getElementById('ceremony-brand-flash');
    var flash = document.getElementById('stage-flash');
    var curtains = document.getElementById('stage-curtains');
    var progressFill = document.getElementById('ceremony-progress-fill');

    if (overlay) {
      overlay.classList.remove('is-active');
      overlay.classList.remove('is-ignition');
    }
    if (countEl) countEl.style.display = '';
    if (brandFlashEl) brandFlashEl.classList.remove('is-visible');
    if (flash) flash.classList.remove('is-flashing');
    if (curtains) curtains.classList.remove('is-opening');
    if (progressFill) progressFill.style.width = '0%';

    document.body.classList.remove('is-launched');

    var pill = document.getElementById('event-status-pill');
    var pillText = document.getElementById('event-status-text');
    if (pill) pill.classList.remove('is-live');
    if (pillText) pillText.textContent = 'GRAND LAUNCH CEREMONY';

    var headline = document.getElementById('stage-headline');
    if (headline) {
      headline.innerHTML = 'THE NEW ERA OF <span class="accent-word">STREETWEAR</span>';
    }
    setMusicMode('runway');
  }

  /* =========================================================
     4. Init & Event Listeners
     ========================================================= */
  function init() {
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    document.addEventListener('visibilitychange', function () {
      document.body.classList.toggle('is-paused', document.hidden);
    });
    requestAnimationFrame(tickParticles);

    applyConfigToDOM();
    updateCountdown();
    setInterval(updateCountdown, 1000);

    var launchBtn = document.getElementById('btn-launch-stage');
    if (launchBtn) {
      launchBtn.addEventListener('click', triggerLaunchCeremony);
    }

    var replayBtn = document.getElementById('btn-replay-ceremony');
    if (replayBtn) {
      replayBtn.addEventListener('click', function () {
        resetCeremony();
      });
    }

    var resetTopBtn = document.getElementById('btn-reset-top');
    if (resetTopBtn) {
      resetTopBtn.addEventListener('click', resetCeremony);
    }

    var soundBtn = document.getElementById('btn-sound-toggle');
    if (soundBtn) {
      soundBtn.addEventListener('click', function () {
        if (!audioCtx || audioCtx.state === 'suspended') {
          soundEnabled = true;
          ensureAudio(true);
        } else {
          soundEnabled = !soundEnabled;
          ensureAudio(true);
        }
        updateSoundUI();
      });
    }

    // Auto-start runway background music smoothly on first interaction anywhere (and attempt immediate start)
    function handleFirstGesture(e) {
      if (soundBtn && e && e.target && soundBtn.contains(e.target)) return;
      if (soundEnabled) ensureAudio();
      if (audioCtx && audioCtx.state === 'running') {
        document.removeEventListener('pointerdown', handleFirstGesture);
        document.removeEventListener('keydown', handleFirstGesture);
      }
    }
    document.addEventListener('pointerdown', handleFirstGesture, { passive: true });
    document.addEventListener('keydown', handleFirstGesture, { passive: true });
    updateSoundUI();
    ensureAudio();

    var fsBtn = document.getElementById('btn-fullscreen');
    if (fsBtn) {
      fsBtn.addEventListener('click', function () {
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(function () {});
        } else {
          document.exitFullscreen().catch(function () {});
        }
      });
    }

    // Event Setup Modal
    var setupBtn = document.getElementById('btn-stage-setup');
    var setupModal = document.getElementById('setup-modal');
    var setupCancel = document.getElementById('setup-cancel');
    var setupForm = document.getElementById('setup-form');
    var inTime = document.getElementById('in-time');
    var inVenue = document.getElementById('in-venue');
    var inBy = document.getElementById('in-by');

    if (setupBtn && setupModal) {
      setupBtn.addEventListener('click', function () {
        if (inTime) inTime.value = config.targetIso;
        if (inVenue) inVenue.value = config.venue;
        if (inBy) inBy.value = config.launchedBy;
        setupModal.classList.add('is-open');
      });
    }
    if (setupCancel && setupModal) {
      setupCancel.addEventListener('click', function () {
        setupModal.classList.remove('is-open');
      });
    }
    if (setupForm && setupModal) {
      setupForm.addEventListener('submit', function (e) {
        e.preventDefault();
        saveConfig({
          targetIso: inTime ? inTime.value : config.targetIso,
          venue: inVenue ? inVenue.value.trim() || defaults.venue : config.venue,
          launchedBy: inBy ? inBy.value.trim() || defaults.launchedBy : config.launchedBy
        });
        updateCountdown();
        setupModal.classList.remove('is-open');
      });
    }

    // Keyboard stage shortcuts (Space = Launch, R = Reset, M = Mute)
    document.addEventListener('keydown', function (e) {
      if (setupModal && setupModal.classList.contains('is-open')) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        triggerLaunchCeremony();
      } else if (e.key === 'r' || e.key === 'R') {
        resetCeremony();
      } else if (e.key === 'm' || e.key === 'M') {
        if (soundBtn) soundBtn.click();
      }
    });

    // Expose safe reference if needed
    window.AUTA_STORE_URL = STORE_URL;
  }

  if (document.readyState !== 'loading') {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init);
  }
})();
