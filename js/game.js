// The duel itself: rounds, timing, fouls and results, for one phone.
// No DOM here. The page passes in `send` (to the other phone) and `hooks`
// (sounds, camera, redraw), so the same code runs in tests with fake clocks.
//
// The host phone ('a') runs the match: it arms each round, judges it and sends
// the result. The joining phone ('b') syncs its clock to the host's before
// every round. Each phone plays the bell and times its own shot on its own
// clock, so network lag never touches a shot time.

import { sampleFrom, bestOffset, hostToLocal } from './sync.js';
import { judgeRound, newMatch, applyRound, matchOver, SHOT_WINDOW_MS } from './rules.js';

export const TIMING = {
  leadMin: 2000,      // bell comes 2 to 5 s after the chime
  leadRange: 3000,
  steadyMs: 600,      // both holstered this long before the round arms
  lateMs: 150,        // an arm message that lands later than this is a hiccup
  pings: 12,
  pingGapMs: 60,
  pingTimeoutMs: 400,
  shotWaitMs: 12000,  // host gives up waiting for the other phone's shot
};

const noShot = () => ({ foul: null, fired: false, reactionMs: null, drawMs: null, zone: 'miss', scored: false });
const withoutPhoto = s => { const { photo, ...rest } = s || {}; return rest; };

export class Duel {
  constructor({ role, name, send = () => {}, hooks = {}, now = () => performance.now(), random = Math.random,
    setTimer = (f, ms) => setTimeout(f, ms), clearTimer = id => clearTimeout(id) }) {
    Object.assign(this, { role, name, send, hooks, now, random, setTimer, clearTimer });
    this.side = role === 'guest' ? 'b' : 'a';
    this.offset = 0;                       // host clock minus this phone's clock
    this.syncErr = role === 'guest' ? null : 0;
    this.syncing = false;
    this.phase = role === 'solo' ? 'ready' : 'lobby';
    this.me = { ready: false, holstered: false };
    this.opp = { ready: false, holstered: false, name: '', syncErr: null, connected: false };
    this.match = role === 'solo' ? null : newMatch();
    this.round = 0;
    this.drawAt = null;                    // bell time on this phone's clock
    this.drawMs = null;
    this.myShot = null;
    this.oppShot = null;
    this.verdict = null;
    this.note = '';
    this.shooting = false;
    this.timers = {};
    this.pings = new Map();
    this.pingId = 0;
  }

  // ---- plumbing
  timer(name, ms, fn) {
    this.clear(name);
    this.timers[name] = this.setTimer(() => { delete this.timers[name]; fn(); }, Math.max(0, ms));
  }
  clear(name) {
    if (this.timers[name] != null) { this.clearTimer(this.timers[name]); delete this.timers[name]; }
  }
  clearAll() { for (const k of Object.keys(this.timers)) this.clear(k); }
  hook(name, ...args) {
    try { return this.hooks[name]?.(...args); } catch (e) { console.error(name, e); }
  }
  emit() { this.hook('onState', this.snapshot()); }
  snapshot() {
    const { phase, role, side, round, syncErr, syncing, offset, match, myShot, oppShot, verdict, note, drawAt } = this;
    return { phase, role, side, round, syncErr, syncing, offset, match, myShot, oppShot, verdict, note, drawAt,
      me: { ...this.me }, opp: { ...this.opp } };
  }
  sendStatus() {
    if (this.role === 'solo') return;
    this.send({ t: 'status', ready: this.me.ready, holstered: this.me.holstered, syncErr: this.syncErr });
  }
  live() { return this.phase === 'armed' || this.phase === 'draw'; }
  inRound() { return this.live() || this.phase === 'scoring'; }

  // ---- connection
  connected() {
    this.opp.connected = true;
    if (this.role === 'guest') this.send({ t: 'hello', name: this.name });
    this.emit();
  }
  disconnected() {
    this.opp.connected = false;
    this.clearAll();
    this.hook('cancelBell');
    this.phase = 'lost';
    this.emit();
  }

  receive(m) {
    if (!m || typeof m.t !== 'string') return;
    switch (m.t) {
      case 'hello':
        this.opp.name = String(m.name || '').slice(0, 16);
        if (this.role === 'host') this.send({ t: 'hello', name: this.name });
        if (this.phase === 'lobby') this.phase = 'ready';
        break;
      case 'ping':
        this.send({ t: 'pong', id: m.id, ts: m.ts, th: this.now() });
        return;
      case 'pong': {
        const done = this.pings.get(m.id);
        if (done) { this.pings.delete(m.id); done(sampleFrom(m.ts, m.th, this.now())); }
        return;
      }
      case 'status':
        this.opp.ready = !!m.ready;
        this.opp.holstered = !!m.holstered;
        if (m.syncErr != null) this.opp.syncErr = m.syncErr;
        this.maybeArm();
        break;
      case 'arm': return this.onArm(m);
      case 'late': if (this.role === 'host') this.cancelRound('Connection hiccup. Round restarting.'); return;
      case 'cancel': if (this.role === 'guest') this.cancelRound(m.reason); return;
      case 'shot': return this.onOppShot(m);
      case 'result': return this.onResult(m);
      case 'rematch':
        this.resetMatch();
        if (this.role === 'host') this.send({ t: 'rematch' });
        break;
      default: return;
    }
    this.emit();
  }

  // ---- clock sync (joining phone only)
  async syncClocks() {
    if (this.role !== 'guest') return null;
    const samples = [];
    for (let i = 0; i < TIMING.pings; i++) {
      const id = ++this.pingId;
      const s = await new Promise(res => {
        this.pings.set(id, res);
        this.send({ t: 'ping', id, ts: this.now() });
        this.setTimer(() => { if (this.pings.delete(id)) res(null); }, TIMING.pingTimeoutMs);
      });
      if (s) samples.push(s);
      await new Promise(r => this.setTimer(r, TIMING.pingGapMs));
    }
    const best = bestOffset(samples);
    if (best) { this.offset = best.offset; this.syncErr = best.error; }
    return best;
  }

  // ---- player actions
  async tapReady() {
    if (this.phase === 'result') this.startNextRound();
    if (this.phase !== 'ready' || this.me.ready || this.syncing) return;
    this.note = '';
    if (this.role === 'guest') {
      this.syncing = true; this.emit();
      await this.syncClocks();
      this.syncing = false;
      if (this.phase !== 'ready') return this.emit();
    }
    this.me.ready = true;
    this.sendStatus();
    this.maybeArm();
    this.emit();
  }

  setHolstered(on, t = this.now()) {
    if (this.me.holstered === on) return;
    this.me.holstered = on;
    if (this.live()) {
      if (!on && t < this.drawAt) return this.foul('early-draw');
      if (!on && this.drawMs == null) this.drawMs = t - this.drawAt;
      return;
    }
    if (on && this.phase === 'ready' && this.me.ready) this.hook('holsterClick');
    this.sendStatus();
    this.maybeArm();
    this.emit();
  }

  fire(t = this.now()) {
    if (!this.live() || this.shooting) return;
    if (t < this.drawAt) return this.foul('early-shot');
    if (this.phase === 'armed') this.bell();          // the bell timer ran late; the shot still counts
    this.clear('noShot');
    this.shooting = true;
    const round = this.round, reactionMs = t - this.drawAt;
    const capture = this.hook('capture');             // grabs the frame on screen right now
    this.hook('bang');
    this.phase = 'scoring';
    this.emit();
    Promise.resolve(capture).catch(() => null).then(r => {
      this.shooting = false;
      if (this.round !== round || this.phase !== 'scoring' || this.myShot) return; // round already settled
      this.finishShot({ foul: null, fired: true, reactionMs, drawMs: this.drawMs, zone: r?.zone || 'unscored',
        scored: !!r?.scored, photo: r?.photo || null });
    });
  }

  rematch() {
    if (this.role === 'solo') { this.startNextRound(); return this.emit(); }
    if (this.role === 'host') { this.resetMatch(); this.send({ t: 'rematch' }); }
    else this.send({ t: 'rematch' });
    this.emit();
  }

  // ---- round flow
  maybeArm() {
    if (this.role === 'guest') return;
    const go = this.phase === 'ready' && this.me.ready && this.me.holstered &&
      (this.role === 'solo' || (this.opp.connected && this.opp.ready && this.opp.holstered));
    if (!go) return this.clear('steady');
    if (this.timers.steady == null) this.timer('steady', TIMING.steadyMs, () => this.hostArm());
  }

  hostArm() {
    this.round += 1;
    const drawAt = this.now() + TIMING.leadMin + this.random() * TIMING.leadRange;
    if (this.role === 'host') this.send({ t: 'arm', round: this.round, drawAt });
    this.armLocal(drawAt);
  }

  onArm(m) {
    if (this.phase !== 'ready') return;
    this.round = m.round;
    const local = hostToLocal(m.drawAt, this.offset);
    if (local - this.now() < TIMING.lateMs) { this.send({ t: 'late', round: m.round }); return; }
    this.armLocal(local);
  }

  armLocal(drawAt) {
    this.phase = 'armed';
    this.drawAt = drawAt;
    this.drawMs = null;
    this.myShot = this.oppShot = this.verdict = null;
    this.note = '';
    this.hook('chime');
    this.hook('scheduleBell', drawAt);
    this.timer('bell', drawAt - this.now(), () => this.bell());
    this.emit();
  }

  bell() {
    if (this.phase !== 'armed') return;
    this.clear('bell');
    this.phase = 'draw';
    this.hook('drawCue');
    this.timer('noShot', this.drawAt + SHOT_WINDOW_MS - this.now(), () => this.timeUp());
    if (this.role === 'host') this.timer('wait', TIMING.shotWaitMs, () => this.hostTimeout());
    this.emit();
  }

  timeUp() {
    if (this.phase !== 'draw') return;
    this.finishShot(noShot());
  }

  foul(kind) {
    if (!this.live()) return;
    this.clear('bell');
    this.clear('noShot');
    this.hook('cancelBell');
    this.hook('buzz');
    this.finishShot({ ...noShot(), foul: kind, fired: kind === 'early-shot' });
  }

  finishShot(shot) {
    this.myShot = { ...shot, round: this.round };
    this.phase = 'scoring';
    if (this.role !== 'solo') this.send({ t: 'shot', round: this.round, shot: this.myShot });
    if (this.role !== 'guest') this.tryJudge();
    this.emit();
  }

  onOppShot(m) {
    // A shot that lands after the round was settled (even once Next round is tapped) is old news.
    if (m.round !== this.round || !m.shot || !this.inRound()) return;
    this.oppShot = m.shot;
    if (m.shot.foul && this.live()) { this.clearAll(); this.hook('cancelBell'); }
    if (this.role === 'host') this.tryJudge();
    this.emit();
  }

  tryJudge() {
    if (!this.inRound()) return;
    if (this.role === 'solo') return this.myShot && this.settle(this.myShot, null);
    const mine = this.myShot, theirs = this.oppShot;
    if (mine?.foul || theirs?.foul || (mine && theirs)) this.settle(mine || noShot(), theirs || noShot());
  }

  hostTimeout() {
    if (!this.inRound()) return;
    this.settle(this.myShot || noShot(), this.oppShot || noShot());
  }

  settle(a, b) {
    this.clearAll();
    this.hook('cancelBell');
    this.shooting = false;
    this.myShot = a;
    if (this.role === 'solo') {
      this.verdict = { solo: true };
    } else {
      this.verdict = judgeRound(a, b);
      this.match = applyRound(this.match, this.verdict);
      this.oppShot = { ...b, photo: this.oppShot?.photo || null };
      this.send({ t: 'result', round: this.round, verdict: this.verdict,
        shots: { a: withoutPhoto(a), b: withoutPhoto(b) }, match: this.match });
    }
    this.endRound();
  }

  onResult(m) {
    if (this.role !== 'guest' || m.round !== this.round) return;
    this.clearAll();
    this.hook('cancelBell');
    this.shooting = false;
    this.verdict = m.verdict;
    this.match = m.match;
    this.myShot = { ...m.shots.b, photo: this.myShot?.photo || null };
    this.oppShot = { ...m.shots.a, photo: this.oppShot?.photo || null };
    this.endRound();
  }

  endRound() {
    this.phase = this.match && matchOver(this.match) ? 'over' : 'result';
    this.me.ready = false;
    this.opp.ready = false;
    this.emit();
  }

  cancelRound(reason) {
    this.clearAll();
    this.hook('cancelBell');
    this.shooting = false;
    this.phase = 'ready';
    this.note = reason || '';
    this.myShot = this.oppShot = this.verdict = null;
    if (this.role === 'host') {
      this.opp.ready = false;              // the other phone resyncs and says ready again
      this.send({ t: 'cancel', reason: this.note });
      this.maybeArm();
      this.emit();
    } else {
      // Resync, then say ready again; the host re-arms once both are steady.
      this.me.ready = false;
      this.sendStatus();
      this.emit();
      this.tapReady();
    }
  }

  startNextRound() {
    this.phase = 'ready';
    this.myShot = this.oppShot = this.verdict = null;
    this.drawAt = this.drawMs = null;
    this.note = '';
  }

  resetMatch() {
    this.clearAll();
    this.hook('cancelBell');
    this.shooting = false;
    this.match = newMatch();
    this.startNextRound();
    this.me.ready = false;
    this.opp.ready = false;
  }
}
