// Sounds, made on the fly with Web Audio so there are no files to load.
// The bell is scheduled ahead on the audio clock, so it plays on time even if
// the page is busy, and it's lined up with performance.now() so the shot timer
// starts when the sound actually comes out of the speaker.

let ctx = null, noise = null;

export function unlockAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!ctx) ctx = new AC({ latencyHint: 'interactive' });
  if (ctx.state !== 'running') ctx.resume();
  const s = ctx.createBufferSource();                 // iOS needs a sound inside the tap
  s.buffer = ctx.createBuffer(1, 1, 22050);
  s.connect(ctx.destination);
  s.start(0);
  return ctx;
}

export const outputLatencyMs = () => (ctx ? ((ctx.outputLatency || 0) + (ctx.baseLatency || 0)) * 1000 : 0);

// The audio-clock time at which a sound must start to be heard at perfMs.
function ctxTimeFor(perfMs) {
  const ts = ctx.getOutputTimestamp?.();
  if (ts && ts.performanceTime > 0) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
  return ctx.currentTime + (perfMs - performance.now()) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
}

function noiseBuffer() {
  if (noise) return noise;
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return noise;
}

function tone(freq, at, dur, { type = 'sine', gain = 0.3, attack = 0.004 } = {}) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(gain, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(ctx.destination);
  o.start(at);
  o.stop(at + dur + 0.05);
  return o;
}

const ready = () => ctx && ctx.state === 'running';

export function click() {
  if (!ready()) return;
  tone(1800, ctx.currentTime, 0.03, { type: 'square', gain: 0.12, attack: 0.001 });
}

export function chime() {
  if (!ready()) return;
  const t = ctx.currentTime;
  tone(660, t, 0.18, { gain: 0.18 });
  tone(880, t + 0.16, 0.25, { gain: 0.18 });
}

// The draw signal: a bright bell. Returns a handle that can still stop it
// if it hasn't started (an early draw or a cancelled round).
export function bellAt(perfMs) {
  if (!ready()) return { cancel() {} };
  const at = Math.max(ctx.currentTime, ctxTimeFor(perfMs));
  const parts = [[1320, 0.35, 1.2], [3640, 0.12, 0.5], [7130, 0.06, 0.25]]
    .map(([f, g, d]) => tone(f, at, d, { gain: g, attack: 0.002 }));
  return {
    at,
    cancel() {
      if (ctx.currentTime >= at) return;                // already ringing
      for (const o of parts) { try { o.stop(0); o.disconnect(); } catch {} }
    },
  };
}

export function bang() {
  if (!ready()) return;
  const t = ctx.currentTime;
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noiseBuffer();
  f.type = 'lowpass';
  f.frequency.setValueAtTime(4000, t);
  f.frequency.exponentialRampToValueAtTime(300, t + 0.25);
  g.gain.setValueAtTime(0.9, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
  s.connect(f).connect(g).connect(ctx.destination);
  s.start(t);
  s.stop(t + 0.4);
  tone(70, t, 0.25, { gain: 0.5, attack: 0.001 });
}

export function buzz() {
  if (!ready()) return;
  tone(110, ctx.currentTime, 0.45, { type: 'sawtooth', gain: 0.25 });
}
