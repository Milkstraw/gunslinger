// The page: screens, buttons, camera, sounds and the link, wired to the Duel.

import { Duel } from './game.js';
import { ZONE_LABEL, ZONE_POINTS, ROUNDS, WIN_BONUS, matchWinner } from './rules.js';
import { bestHit } from './zones.js';
import { makeCode, cleanCode, hostRoom, joinRoom } from './net.js';
import * as sfx from './audio.js';
import { askMotion, watchHolster } from './motion.js';
import { startCamera, grabFrame, nextFrame } from './camera.js';
import { loadPose, detectPoses, poseReady } from './pose.js';

const GRACE_MS = 2500;            // no motion sensor: time to lower the phone after Ready
const SHOT_DELAY_MS = 0;          // ponytail: calibration knob, raise if photos still look early on some phones
const LOCAL = new URLSearchParams(location.search).has('local');
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const safePhoto = p => (typeof p === 'string' && p.startsWith('data:image/jpeg;base64,') && p.length < 300000 ? p : null);
const ms = v => (v == null ? '–' : `${Math.round(v)} ms`);

const els = {
  home: $('#home'), game: $('#game'), video: $('#cam'), hud: $('#hud'), panel: $('#panel'),
  flash: $('#flash'), name: $('#name'), code: $('#code'), homeMsg: $('#home-msg'),
};

let duel = null, link = null, holster = null, stream = null, bell = null, graceT = null, wake = null;
let state = null, camErr = '', poseErr = '', motionOk = false, roomCode = '';

// ---------- home screen

els.name.value = localStorage.getItem('qd-name') || '';
if (!window.isSecureContext) {
  els.homeMsg.textContent = 'This page needs a secure (https) address for the camera and motion sensor to work.';
}

$('#host-btn').addEventListener('click', () => begin('host'));
$('#join-btn').addEventListener('click', () => {
  const code = cleanCode(els.code.value);
  if (code.length !== 4) { els.homeMsg.textContent = 'Type the 4-letter code from the other phone.'; els.code.focus(); return; }
  begin('guest', code);
});
$('#solo-btn').addEventListener('click', () => begin('solo'));
els.code.addEventListener('input', () => { els.code.value = cleanCode(els.code.value); });

// iPhones offer "Undo Typing" when the phone is shaken, and a draw is a shake.
// Setting a field's value from script drops its typing from the undo list.
// ponytail: not an official switch; if the popup still shows, turn off
// Settings > Accessibility > Touch > Shake to Undo.
function forgetTyping() {
  for (const el of [els.name, els.code]) {
    const v = el.value;
    el.value = '';
    el.value = v;
    el.blur();
  }
}

function playerName() {
  const n = els.name.value.trim().slice(0, 16) || 'Stranger';
  localStorage.setItem('qd-name', n);
  return n;
}

// Runs inside the tap: iPhones only grant motion and sound from a tap.
async function begin(role, code) {
  const motionAsk = askMotion();
  sfx.unlockAudio();
  const name = playerName();
  forgetTyping();
  els.home.hidden = true;
  els.game.hidden = false;
  motionOk = await motionAsk;
  holster = motionOk ? watchHolster((on, t) => duel?.setHolstered(on, t)) : null;
  try { stream = await startCamera(els.video); } catch (e) { camErr = cameraError(e); }
  lockScreenOn();
  loadPose().catch(() => { poseErr = 'Scoring is off: the body-finding model could not load. Shots still count, without zones.'; });

  duel = new Duel({ role, name, send: m => link?.send(m), hooks: {
    onState: s => { state = s; render(); },
    holsterClick: () => sfx.click(),
    chime: () => sfx.chime(),
    scheduleBell: t => { bell = sfx.bellAt(t); },
    cancelBell: () => { bell?.cancel(); bell = null; },
    drawCue: () => { navigator.vibrate?.(80); flash(); },
    bang: () => { sfx.bang(); navigator.vibrate?.(30); flash(true); },
    buzz: () => { sfx.buzz(); navigator.vibrate?.([60, 60, 60]); },
    capture: captureShot,
  } });

  if (role === 'host') { roomCode = makeCode(); link = hostRoom(roomCode, netHandlers(), LOCAL); }
  else if (role === 'guest') { roomCode = code; link = joinRoom(code, netHandlers(), LOCAL); }
  state = duel.snapshot();
  render();
  setInterval(refreshChecks, 1000);
}

function netHandlers() {
  return {
    onReady: () => render(),
    onConnect: () => duel.connected(),
    onMessage: m => duel.receive(m),
    onClose: () => duel.disconnected(),
    onError: kind => { netError(kind); },
  };
}

function netError(kind) {
  const msg = {
    'peer-unavailable': `No duel found with code ${roomCode}. Check the code on the other phone.`,
    'unavailable-id': 'That code is taken. Go back and start a new duel.',
    busy: 'That duel already has two players.',
    timeout: "The phones couldn't connect. Try both phones on the same Wi-Fi.",
    network: "Can't reach the matchmaking server. Check the internet connection.",
    'server-error': "The matchmaking server isn't answering. Try again in a minute.",
    'socket-error': "Can't reach the matchmaking server. Check the internet connection.",
    'browser-incompatible': "This browser can't link phones. Try Safari on iPhone or Chrome on Android.",
    'no-peerjs': "The linking code didn't load. Check the internet connection and reload.",
  }[kind];
  if (!msg && state?.opp?.connected) return;       // a passing hiccup on a working link
  showError(msg || 'Something went wrong with the connection.');
}

function showError(text) {
  link?.close();
  link = null;
  if (duel) { duel.clearAll(); duel.phase = 'lost'; duel.note = text; duel.emit(); }
}

function cameraError(e) {
  if (e?.name === 'NotAllowedError') return 'Camera access is off. Allow the camera for this site and reload.';
  if (e?.name === 'NotFoundError') return 'No camera found on this device.';
  return "The camera didn't start. Reload and allow the camera.";
}

async function lockScreenOn() {
  try { wake = await navigator.wakeLock?.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && duel) lockScreenOn(); });

// ---------- firing

function shotTime(e) {
  const now = performance.now();
  return e && e.timeStamp > 0 && Math.abs(now - e.timeStamp) < 1000 ? e.timeStamp : now;
}

function tryFire(e) {
  if (!duel || !state) return false;
  if (state.phase !== 'armed' && state.phase !== 'draw') return false;
  // A phone pointing at the ground can't fire, so a stray touch in the holster doesn't count.
  if (holster?.live && duel.me.holstered) return true;
  duel.fire(shotTime(e));
  return true;
}

document.addEventListener('pointerdown', e => { if (!els.game.hidden && tryFire(e)) e.preventDefault(); }, { passive: false });
document.addEventListener('keydown', e => {
  const keys = ['AudioVolumeUp', 'AudioVolumeDown', 'VolumeUp', 'VolumeDown', ' ', 'Enter'];
  if (!els.game.hidden && keys.includes(e.key) && tryFire(e)) e.preventDefault();
});

// The frame is the first one the camera delivers after the tap; finding the body comes after.
// The shot's time is still the tap's, so the delay doesn't slow the shooter.
function captureShot() {
  return (async () => {
    if (SHOT_DELAY_MS) await new Promise(r => setTimeout(r, SHOT_DELAY_MS));
    await nextFrame(els.video);
    const frame = grabFrame(els.video, 720);
    if (!frame) return { zone: 'unscored', scored: false, photo: null };
    let zone = 'unscored', zones = null, scored = false;
    if (poseReady()) {
      try {
        const poses = await detectPoses(frame);
        ({ zone, zones } = bestHit(poses, frame.width, frame.height));
        scored = true;
      } catch { /* scoring failed; the shot still counts */ }
    }
    return { zone, scored, photo: thumbnail(frame, zones, zone) };
  })();
}

const ZONE_COLOR = { head: '#ff5a4e', chest: '#ff8a3d', gut: '#ffb02e', arm: '#ffe066', thigh: '#ffe066', forearm: '#fff3a8', shin: '#fff3a8' };

function thumbnail(frame, zones, hit) {
  const k = 300 / Math.max(frame.width, frame.height);
  const c = document.createElement('canvas');
  c.width = Math.round(frame.width * k);
  c.height = Math.round(frame.height * k);
  const g = c.getContext('2d');
  g.drawImage(frame, 0, 0, c.width, c.height);
  if (zones) {
    g.save();
    g.scale(k, k);
    const style = kind => { const on = kind === hit; g.globalAlpha = on ? 0.55 : 0.22; return ZONE_COLOR[kind]; };
    // Drawn the way shots are scored: lowest points on top, each shape clipped
    // out of the ones under it, so every spot shows the zone a shot there scores.
    const shapes = [];
    if (zones.head) shapes.push(['head', g => { const h = zones.head; g.moveTo(h.x + h.r, h.y); g.arc(h.x, h.y, h.r, 0, Math.PI * 2); }]);
    for (const t of zones.torso) shapes.push([t.kind, g => t.poly.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)))]);
    for (const l of zones.limbs) shapes.push([l.kind, g => {      // a capsule around the bone
      const a = Math.atan2(l.b.y - l.a.y, l.b.x - l.a.x), q = Math.PI / 2;
      g.moveTo(l.a.x + l.r * Math.cos(a + q), l.a.y + l.r * Math.sin(a + q));
      g.arc(l.a.x, l.a.y, l.r, a + q, a + 3 * q);
      g.arc(l.b.x, l.b.y, l.r, a - q, a + q);
    }]);
    shapes.sort((x, y) => ZONE_POINTS[x[0]] - ZONE_POINTS[y[0]]);
    for (const [kind, trace] of shapes) {
      g.fillStyle = style(kind);
      g.beginPath(); trace(g); g.closePath(); g.fill();
      g.beginPath(); g.rect(0, 0, frame.width, frame.height); trace(g); g.closePath();
      g.clip('evenodd');                          // later shapes stay outside this one
    }
    g.restore();
  }
  g.globalAlpha = 1;
  g.fillStyle = '#ff2b2b'; g.strokeStyle = '#fff'; g.lineWidth = 2;
  g.beginPath(); g.arc(c.width / 2, c.height / 2, 5, 0, Math.PI * 2); g.fill(); g.stroke();
  let q = 0.72, url = c.toDataURL('image/jpeg', q);
  while (url.length > 55000 && q > 0.3) { q -= 0.14; url = c.toDataURL('image/jpeg', q); }
  return url;
}

function flash(white) {
  els.flash.className = white ? 'bang' : 'draw';
  void els.flash.offsetWidth;
  els.flash.classList.add('go');
}

// ---------- buttons inside the panel

els.panel.addEventListener('click', e => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (!act || !duel) return;
  if (act === 'ready') return onReady();
  if (act === 'rematch') return duel.rematch();
  if (act === 'leave') return location.reload();
  if (act === 'copy') return navigator.clipboard?.writeText(roomCode);
});

function onReady() {
  sfx.unlockAudio();
  if (!holster?.live) {
    // No tilt readings: give the player a moment to lower the phone, then start.
    clearTimeout(graceT);
    duel.setHolstered(false);
    graceT = setTimeout(() => duel.setHolstered(true), GRACE_MS);
  }
  duel.tapReady();
}

// ---------- drawing the screen

const sideName = (s, side) => (side === s.side ? 'You' : esc(s.opp.name || 'Opponent'));

function render() {
  if (!state) return;
  const s = state;
  document.body.dataset.phase = s.phase;
  els.hud.innerHTML = hud(s);
  els.panel.innerHTML = panel(s);
}

function hud(s) {
  if (s.role === 'solo') return `<div class="hud-solo">Practice${s.round ? ` · shot ${s.round}` : ''}</div>`;
  if (!s.opp.connected && s.phase !== 'lost') return `<div class="hud-solo">Quick Draw</div>`;
  const m = s.match, me = s.side, them = me === 'a' ? 'b' : 'a';
  const played = m.history.length;
  const roundNo = s.phase === 'result' ? played : played + 1;     // the result screen is still that round
  return `
    <div class="hud-side"><b>You</b><span>${m.wins[me]} won · ${m.points[me]} pts</span></div>
    <div class="hud-round">${s.phase === 'over' ? 'Final' : `Round ${Math.min(Math.max(roundNo, 1), ROUNDS)} of ${ROUNDS}`}</div>
    <div class="hud-side right"><b>${esc(s.opp.name || 'Opponent')}</b><span>${m.wins[them]} won · ${m.points[them]} pts</span></div>`;
}

function panel(s) {
  switch (s.phase) {
    case 'lobby': return lobby(s);
    case 'ready': return readyPanel(s);
    case 'armed': return `<h2 class="big">Steady…</h2><p>Hand at your side. Wait for the bell.</p>`;
    case 'draw': return `<h2 class="big draw">Draw!</h2>`;
    case 'scoring': return `<h2 class="big">Bang!</h2><p>${s.myShot ? `Waiting for ${esc(s.opp.name || 'the other phone')}…` : 'Scoring your shot…'}</p>`;
    case 'result': return resultPanel(s);
    case 'over': return overPanel(s);
    case 'lost': return `<h2>Duel over</h2><p>${esc(s.note || 'The other phone disconnected.')}</p>
      <button class="btn" data-act="leave">Back to start</button>`;
    default: return '';
  }
}

function lobby(s) {
  if (s.role === 'host') {
    return `<h2>Your duel code</h2><div class="code">${esc(roomCode)}</div>
      <p>On the other phone, open this page, tap <b>Join a duel</b> and type this code.</p>
      <p class="muted">Waiting for them to join…</p>${checks()}`;
  }
  return `<h2>Joining ${esc(roomCode)}…</h2><p class="muted">Finding the other phone.</p>${checks()}`;
}

function readyPanel(s) {
  const opp = esc(s.opp.name || 'Opponent');
  if (s.syncing) return `<h2>Syncing clocks…</h2><p class="muted">Lining up both phones' clocks so the bell rings on both at once.</p>`;
  const how = holster?.live
    ? 'Then hold your phone at your side, pointing at the ground. It clicks when you’re set.'
    : `Then lower your phone to your side. The round starts ${GRACE_MS / 1000} seconds after you tap.`;
  const note = s.note ? `<p class="note">${esc(s.note)}</p>` : '';
  if (!s.me.ready) {
    return `${note}<h2>${s.role === 'solo' ? 'Practice' : `Facing ${opp}`}</h2>
      <p>Tap <b>Ready</b>. ${how}</p>
      <p class="muted">When the bell rings, draw, put the red dot on ${s.role === 'solo' ? 'your target' : opp}, and tap anywhere to fire.</p>
      <button class="btn big-btn" data-act="ready">Ready</button>${checks()}`;
  }
  const rows = [['You', s.me.holstered]];
  if (s.role !== 'solo') rows.push([opp, s.opp.ready && s.opp.holstered]);
  return `${note}<h2>${s.me.holstered ? 'Holstered' : 'Holster your phone'}</h2>
    <ul class="ready-list">${rows.map(([n, ok]) => `<li class="${ok ? 'ok' : ''}">${n}: ${ok ? 'set' : 'not set'}</li>`).join('')}</ul>
    <p class="muted">The chime means the round is on. The bell comes 2 to 5 seconds later.</p>${checks()}`;
}

function shotLine(shot) {
  if (!shot) return 'No shot';
  if (shot.foul === 'early-draw') return 'Foul: drew before the bell';
  if (shot.foul === 'early-shot') return 'Foul: fired before the bell';
  if (!shot.fired) return 'Too slow: no shot';
  const zone = ZONE_LABEL[shot.zone] || 'Hit';
  const pts = ZONE_POINTS[shot.zone] ?? 0;
  return `${zone}${pts ? ` (${pts})` : ''} · ${ms(shot.reactionMs)}`;
}

function shotCard(label, shot) {
  const photo = safePhoto(shot?.photo);
  return `<figure class="shot">${photo ? `<img alt="" src="${photo}">` : '<div class="nophoto">No photo</div>'}
    <figcaption><b>${label}</b><span>${esc(shotLine(shot))}</span>
    ${shot?.drawMs != null && !shot.foul ? `<span class="muted">Draw ${ms(shot.drawMs)}</span>` : ''}</figcaption></figure>`;
}

function verdictText(s) {
  const v = s.verdict;
  if (!v) return '';
  if (v.solo) {
    const sh = s.myShot;
    if (sh?.foul) return 'Foul';
    if (!sh?.fired) return 'Too slow';
    return sh.zone === 'miss' ? 'Missed' : `${ZONE_LABEL[sh.zone]} shot`;
  }
  if (v.reason === 'both-foul') return 'Both fouled. No winner.';
  if (v.reason === 'both-miss') return 'Both missed. No winner.';
  if (v.reason === 'dead-heat') return 'Dead heat! No winner.';
  const who = v.winner === s.side ? 'You win' : `${esc(s.opp.name || 'Opponent')} wins`;
  const why = { foul: 'the other side fouled', 'faster-hit': 'faster hit', 'only-hit': 'only hit' }[v.reason];
  return `${who} the round${why ? ` (${why})` : ''}`;
}

function resultPanel(s) {
  const pts = s.verdict?.points;
  const mine = pts ? pts[s.side] : null;
  const cards = s.role === 'solo'
    ? shotCard('Your shot', s.myShot)
    : shotCard('You', s.myShot) + shotCard(esc(s.opp.name || 'Opponent'), s.oppShot);
  return `<h2>${verdictText(s)}</h2>
    ${mine != null ? `<p class="muted">You scored ${mine} this round${s.verdict.winner === s.side ? `, with the ${WIN_BONUS} win bonus` : ''}.</p>` : ''}
    <div class="shots">${cards}</div>
    <button class="btn big-btn" data-act="ready">${s.role === 'solo' ? 'Again' : 'Next round'}</button>`;
}

function overPanel(s) {
  const m = s.match, w = matchWinner(m);
  const title = !w ? 'A draw. Dead even.' : w === s.side ? 'You win the duel!' : `${esc(s.opp.name || 'Opponent')} wins the duel`;
  const rows = m.history.map((v, i) => {
    const who = !v.winner ? '–' : v.winner === s.side ? 'You' : esc(s.opp.name || 'Opponent');
    return `<tr><td>${i + 1}</td><td>${who}</td><td>${v.points[s.side]}</td><td>${v.points[s.side === 'a' ? 'b' : 'a']}</td></tr>`;
  }).join('');
  return `<h2>${title}</h2>
    <div class="shots">${shotCard('You', s.myShot)}${shotCard(esc(s.opp.name || 'Opponent'), s.oppShot)}</div>
    <table class="history"><tr><th>Round</th><th>Won by</th><th>You</th><th>${esc(s.opp.name || 'Them')}</th></tr>${rows}</table>
    <div class="row"><button class="btn" data-act="rematch">Rematch</button><button class="btn ghost" data-act="leave">Leave</button></div>`;
}

// Setup checks, refreshed every second on their own so buttons don't flicker.
function checks() {
  return `<ul id="checks" class="checks">${checkItems()}</ul>`;
}

function checkItems() {
  const items = [];
  items.push(camErr ? ['bad', camErr] : stream ? ['ok', 'Camera on'] : ['wait', 'Starting camera…']);
  if (holster?.live) items.push(['ok', 'Motion sensor on']);
  else if (motionOk) items.push(['wait', 'Waiting for the motion sensor…']);
  else items.push(['warn', `No motion sensor: rounds start ${GRACE_MS / 1000} s after Ready, and early draws can't be caught.`]);
  items.push(poseErr ? ['warn', poseErr] : poseReady() ? ['ok', 'Scoring ready'] : ['wait', 'Loading scoring…']);
  if (state?.role === 'guest' && state.syncErr != null) items.push(['ok', `Clocks synced to within ${Math.max(1, Math.round(state.syncErr))} ms`]);
  if (state?.role === 'host' && state.opp.syncErr != null) items.push(['ok', `Clocks synced to within ${Math.max(1, Math.round(state.opp.syncErr))} ms`]);
  return items.map(([k, t]) => `<li class="${k}">${esc(t)}</li>`).join('');
}

function refreshChecks() {
  const el = document.getElementById('checks');
  if (el) el.innerHTML = checkItems();
}
