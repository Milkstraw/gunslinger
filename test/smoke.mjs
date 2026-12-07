// End-to-end screen test: two "phones", each a jsdom page in its own worker
// thread, linked by the ?local BroadcastChannel mode. Plays one round by
// tapping the real buttons, with real timers (about 15 seconds).
// Needs jsdom:  npm install jsdom  then  node test/smoke.mjs
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

if (isMainThread) {
  const result = {};
  const start = who => new Promise((resolve, reject) => {
    const w = new Worker(fileURLToPath(import.meta.url), { workerData: who });
    w.on('message', m => {
      if (m.code) guest.postMessage({ code: m.code });
      if (m.log) console.log(`[${who.role}]`, m.log);
      if (m.done) { result[who.role] = m.done; resolve(); w.terminate(); }
    });
    w.on('error', reject);
    return w;
  });
  let guest;
  const hostP = start({ role: 'host', name: 'Ann', fireAfter: 320 });
  guest = new Worker(fileURLToPath(import.meta.url), { workerData: { role: 'guest', name: 'Bo', fireAfter: 180 } });
  const guestP = new Promise((resolve, reject) => {
    guest.on('message', m => { if (m.log) console.log('[guest]', m.log); if (m.done) { result.guest = m.done; resolve(); guest.terminate(); } });
    guest.on('error', reject);
  });
  const timeout = setTimeout(() => { console.error('FAIL: timed out', result); process.exit(1); }, 40000);
  await Promise.all([hostP, guestP]);
  clearTimeout(timeout);
  console.log('\nHOST SCREEN:', result.host.hud, '|', result.host.panel);
  console.log('GUEST SCREEN:', result.guest.hud, '|', result.guest.panel);
  const ok = /Bo wins the round/.test(result.host.panel) && /You win the round/.test(result.guest.panel)
    && /1 won/.test(result.guest.hud) && !result.host.errors.length && !result.guest.errors.length;
  if (!ok) { console.error('FAIL', JSON.stringify(result, null, 1)); process.exit(1); }
  console.log('\nPASS: two pages linked, synced, played a round and agreed on the result.');
  process.exit(0);
} else {
  const { role, name, fireAfter } = workerData;
  const { JSDOM } = await import('jsdom');
  const html = readFileSync(path.join(root, 'index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const dom = new JSDOM(html, { url: 'https://quickdraw.test/?local', pretendToBeVisual: true });
  const win = dom.window;
  const errors = [];
  const log = s => parentPort.postMessage({ log: s });

  // A browser just good enough for the page: no real camera, sound or sensors.
  const node = () => new Proxy(function () {}, {
    get: (t, k) => (k === 'connect' ? () => node() : k === 'frequency' || k === 'gain' ? param() : k === 'then' ? undefined : () => {}),
  });
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  class FakeAudio {
    state = 'running'; sampleRate = 48000; destination = {};
    get currentTime() { return performance.now() / 1000; }
    resume() {} getOutputTimestamp() { return { contextTime: this.currentTime, performanceTime: performance.now() }; }
    createBuffer(c, n) { return { getChannelData: () => new Float32Array(n) }; }
    createBufferSource() { return node(); } createOscillator() { return node(); } createGain() { return node(); }
    createBiquadFilter() { return node(); }
  }
  win.AudioContext = FakeAudio;
  win.HTMLMediaElement.prototype.play = async () => {};
  Object.defineProperty(win.navigator, 'mediaDevices', { value: { getUserMedia: async () => ({ getTracks: () => [] }) } });
  win.addEventListener('error', e => errors.push(String(e.error || e.message)));
  for (const k of ['window', 'document', 'navigator', 'location', 'localStorage', 'HTMLElement'])
    Object.defineProperty(globalThis, k, { value: k === 'window' ? win : win[k], configurable: true, writable: true });
  globalThis.addEventListener = win.addEventListener.bind(win);
  globalThis.removeEventListener = win.removeEventListener.bind(win);
  const origError = console.error;
  console.error = (...a) => { errors.push(a.map(String).join(' ')); origError(...a); };

  await import(pathToFileURL(path.join(root, 'js/main.js')).href);
  const $ = s => win.document.querySelector(s);
  const phase = () => win.document.body.dataset.phase;
  const text = s => ($(s)?.textContent || '').replace(/\s+/g, ' ').trim();
  const until = async (cond, what, ms = 20000) => {
    const end = Date.now() + ms;
    while (!cond()) { if (Date.now() > end) throw new Error(`${role}: timed out waiting for ${what}; phase ${phase()}; panel: ${text('#panel')}`); await new Promise(r => setTimeout(r, 20)); }
  };

  $('#name').value = name;
  if (role === 'host') {
    $('#host-btn').click();
    await until(() => $('.code')?.textContent?.length === 4, 'a duel code');
    log(`showing code ${$('.code').textContent}`);
    parentPort.postMessage({ code: $('.code').textContent });
  } else {
    const code = await new Promise(r => parentPort.once('message', m => r(m.code)));
    $('#code').value = code;
    $('#join-btn').click();
    log(`joining ${code}`);
  }
  await until(() => $('[data-act="ready"]'), 'the Ready button');
  log(`connected: ${text('#hud')}`);
  $('[data-act="ready"]').click();
  await until(() => phase() === 'armed', 'the round to arm');
  log('armed: waiting for the bell');
  await until(() => phase() === 'draw', 'the bell');
  await new Promise(r => setTimeout(r, fireAfter));
  win.document.body.dispatchEvent(new win.Event('pointerdown', { bubbles: true, cancelable: true }));
  log(`fired ${fireAfter} ms after the bell`);
  await until(() => phase() === 'result', 'the result');
  parentPort.postMessage({ done: { hud: text('#hud'), panel: text('#panel'), errors } });
}
