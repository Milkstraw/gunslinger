// Two phones in one process: a fake clock, a fake network with lag, and each
// phone's clock set to a different time, so sync and timing get a real test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Duel, TIMING } from '../js/game.js';
import { matchWinner } from '../js/rules.js';

const flush = () => new Promise(r => setImmediate(r));

function rng(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

class World {
  constructor(seed = 1) { this.T = 0; this.q = []; this.n = 0; this.rand = rng(seed); }
  at(t, f) { const e = { t, f, n: ++this.n, dead: false }; this.q.push(e); return e; }
  in(ms, f) { return this.at(this.T + ms, f); }
  async run(ms) {
    const end = this.T + ms;
    for (;;) {
      this.q = this.q.filter(e => !e.dead);
      this.q.sort((a, b) => a.t - b.t || a.n - b.n);
      const e = this.q[0];
      if (!e || e.t > end) break;
      this.q.shift();
      this.T = e.t;
      e.f();
      await flush();
    }
    this.T = end;
  }
  async until(cond, max = 30000) {
    const stop = this.T + max;
    while (!cond()) { if (this.T >= stop) throw new Error('timed out waiting' + (this.debug ? ' ' + this.debug() : '')); await this.run(5); }
  }
}

// Host clock reads 1000 at T=0; guest clock reads 1000 + skew.
function pair({ seed = 7, skew = 4321.5, lag = w => 20 + 60 * w.rand(), zone = 'chest', captureMs = 80, random } = {}) {
  const w = new World(seed);
  const base = { a: 1000, b: 1000 + skew };
  const last = { a: 0, b: 0 };
  const log = [];
  const opts = { lagOverride: null };
  const duels = {};
  const make = (side, role, name) => new Duel({
    role, name,
    now: () => w.T + base[side],
    random: random || w.rand,
    setTimer: (f, ms) => w.in(ms, f),
    clearTimer: e => { e.dead = true; },
    send: m => {
      const to = side === 'a' ? 'b' : 'a', copy = JSON.parse(JSON.stringify(m));
      const extra = opts.lagOverride?.(m) || 0;
      const t = Math.max(w.T + lag(w) + extra, last[side]);   // a reliable link keeps order
      last[side] = t;
      log.push({ from: side, t: m.t });
      w.at(t, () => duels[to].receive(copy));
    },
    hooks: {
      capture: () => new Promise(r => w.in(captureMs, () => r({ zone: duels[side].nextZone || zone, scored: true,
        photo: `data:image/jpeg;base64,${side}` }))),
    },
  });
  duels.a = make('a', 'host', 'Ann');
  duels.b = make('b', 'guest', 'Bo');
  return { w, a: duels.a, b: duels.b, base, skew, log, opts };
}

async function connect(p) {
  p.a.connected(); p.b.connected();
  await p.w.run(300);
  assert.equal(p.a.phase, 'ready'); assert.equal(p.b.phase, 'ready');
  assert.equal(p.a.opp.name, 'Bo'); assert.equal(p.b.opp.name, 'Ann');
}

// Both say ready and holster; resolves once the round is armed on both phones.
async function armRound(p) {
  p.a.tapReady(); p.b.tapReady();
  p.a.setHolstered(true); p.b.setHolstered(true);
  await p.w.until(() => p.a.phase === 'armed' && p.b.phase === 'armed');
}

const trueTime = (p, side, local) => local - p.base[side];

// Fire `ms` after the bell, as that phone hears it.
const fireAfterBell = (p, side, ms) => p.w.at(trueTime(p, side, p[side].drawAt) + ms, () => {
  p[side].setHolstered(false);
  p[side].fire();
});

const settled = p => ['result', 'over'].includes(p.a.phase) && ['result', 'over'].includes(p.b.phase);

test('clock sync lands within its own error bound, and the bell rings together', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  const truth = p.base.a - p.base.b;                // host clock minus guest clock
  assert.ok(Math.abs(p.b.offset - truth) <= p.b.syncErr + 1e-9, `off by ${p.b.offset - truth}, bound ${p.b.syncErr}`);
  assert.ok(p.b.syncErr <= 40);
  const gap = Math.abs(trueTime(p, 'a', p.a.drawAt) - trueTime(p, 'b', p.b.drawAt));
  assert.ok(gap <= p.b.syncErr + 1e-9, `bells ${gap} ms apart`);
  assert.equal(p.a.opp.syncErr, p.b.syncErr);       // the host shows the sync quality too
});

test('a normal round: the faster hit wins, both phones agree, photos swap', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  p.b.nextZone = 'head';
  fireAfterBell(p, 'a', 340);
  fireAfterBell(p, 'b', 290);
  await p.w.until(() => settled(p));
  for (const d of [p.a, p.b]) {
    assert.equal(d.phase, 'result');
    assert.equal(d.verdict.winner, 'b');
    assert.equal(d.verdict.reason, 'faster-hit');
    assert.deepEqual(d.match.wins, { a: 0, b: 1 });
    assert.deepEqual(d.match.points, { a: 80, b: 150 });
  }
  assert.equal(Math.round(p.a.myShot.reactionMs), 340);
  assert.equal(Math.round(p.b.myShot.reactionMs), 290);
  assert.equal(p.b.oppShot.reactionMs, p.a.myShot.reactionMs);
  assert.equal(p.a.oppShot.photo, 'data:image/jpeg;base64,b');
  assert.equal(p.b.oppShot.photo, 'data:image/jpeg;base64,a');
  assert.equal(p.b.myShot.photo, 'data:image/jpeg;base64,b');
  assert.ok(!p.log.some(m => m.t === 'result' && m.from === 'b'));
});

test('lag on the network does not change who wins', async () => {
  // Bo's shot is 20 ms faster but his messages take 400 ms longer to arrive.
  const p = pair();
  await connect(p);
  await armRound(p);
  p.opts.lagOverride = m => (m.t === 'shot' ? 400 : 0);
  fireAfterBell(p, 'a', 300);
  fireAfterBell(p, 'b', 280);
  await p.w.until(() => settled(p));
  assert.equal(p.a.verdict.winner, 'b');
});

test('firing before the bell is a foul, and the round ends at once', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  const when = trueTime(p, 'a', p.a.drawAt) - 400;
  p.w.at(when, () => p.a.fire());
  await p.w.until(() => settled(p), 6000);
  assert.ok(p.w.T - when < 250, `settled ${p.w.T - when} ms after the foul`);
  assert.equal(p.a.verdict.reason, 'foul');
  assert.equal(p.b.verdict.winner, 'b');
  assert.equal(p.b.myShot.fired, false);
  assert.deepEqual(p.b.match.points, { a: 0, b: 50 });
  assert.equal(p.a.myShot.foul, 'early-shot');
});

test('drawing before the bell is a foul', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  p.w.at(trueTime(p, 'b', p.b.drawAt) - 100, () => p.b.setHolstered(false));
  await p.w.until(() => settled(p), 6000);
  assert.equal(p.a.verdict.winner, 'a');
  assert.equal(p.b.myShot.foul, 'early-draw');
});

test('two hits within 15 ms are a dead heat', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  fireAfterBell(p, 'a', 300);
  fireAfterBell(p, 'b', 310);
  await p.w.until(() => settled(p));
  assert.equal(p.a.verdict.reason, 'dead-heat');
  assert.deepEqual(p.b.match.wins, { a: 0, b: 0 });
  assert.deepEqual(p.b.match.points, { a: 80, b: 80 });
});

test('nobody fires: both miss after 3 seconds', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  const bell = trueTime(p, 'a', p.a.drawAt);
  await p.w.until(() => settled(p), 8000);
  assert.equal(p.a.verdict.reason, 'both-miss');
  assert.ok(p.w.T - bell >= 3000 && p.w.T - bell < 3500);
});

test('a shot that hits nobody loses to a slower hit', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  p.a.nextZone = 'miss';
  fireAfterBell(p, 'a', 200);
  fireAfterBell(p, 'b', 450);
  await p.w.until(() => settled(p));
  assert.equal(p.b.verdict.winner, 'b');
  assert.equal(p.b.verdict.reason, 'only-hit');
});

test('three straight wins end the match early; rematch starts over', async () => {
  const p = pair();
  await connect(p);
  for (let r = 1; r <= 3; r++) {
    await armRound(p);
    fireAfterBell(p, 'a', 400);
    fireAfterBell(p, 'b', 250);
    await p.w.until(() => settled(p));
    if (r < 3) { assert.equal(p.a.phase, 'result'); assert.equal(p.b.phase, 'result'); }
  }
  assert.equal(p.a.phase, 'over'); assert.equal(p.b.phase, 'over');
  assert.equal(matchWinner(p.b.match), 'b');
  assert.equal(p.b.match.history.length, 3);
  p.a.tapReady();                                     // Ready does nothing once the match is over
  assert.equal(p.a.phase, 'over');
  p.b.rematch();
  await p.w.run(500);
  for (const d of [p.a, p.b]) { assert.equal(d.phase, 'ready'); assert.equal(d.match.history.length, 0); }
  await armRound(p);                                  // and a new round can start
  assert.equal(p.a.round, p.b.round);
});

test('an arm message that arrives too late restarts the round cleanly', async () => {
  const p = pair({ random: () => 0 });                // bell exactly 2 s after arming
  await connect(p);
  let delayed = false;
  p.opts.lagOverride = m => (m.t === 'arm' && !delayed ? ((delayed = true), 1950) : 0);
  p.a.tapReady(); p.b.tapReady();
  p.a.setHolstered(true); p.b.setHolstered(true);
  await p.w.until(() => p.a.phase === 'armed');
  const first = p.a.round;
  await p.w.until(() => p.a.phase === 'ready' && p.a.note);       // host cancels
  assert.equal(p.b.phase, 'ready');
  assert.equal(p.b.round, first);
  await p.w.until(() => p.a.phase === 'armed' && p.b.phase === 'armed');
  assert.equal(p.a.round, first + 1);
  assert.equal(p.b.round, first + 1);
  fireAfterBell(p, 'a', 300);
  fireAfterBell(p, 'b', 350);
  await p.w.until(() => settled(p));
  assert.equal(p.b.verdict.winner, 'a');
  assert.equal(p.a.match.history.length, 1);          // the cancelled round didn't count
});

test('next round needs both phones ready and holstered again', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  fireAfterBell(p, 'a', 300);
  fireAfterBell(p, 'b', 350);
  await p.w.until(() => settled(p));
  p.a.tapReady(); p.a.setHolstered(true);
  await p.w.run(3000);
  assert.equal(p.a.phase, 'ready');                   // Bo hasn't said ready
  p.b.tapReady();
  await p.w.run(3000);
  assert.equal(p.a.phase, 'ready');                   // Bo still has his phone up
  p.b.setHolstered(true);
  await p.w.until(() => p.a.phase === 'armed' && p.b.phase === 'armed');
});

test('losing the link ends the duel on that phone', async () => {
  const p = pair();
  await connect(p);
  await armRound(p);
  p.b.disconnected();
  assert.equal(p.b.phase, 'lost');
  assert.equal(Object.keys(p.b.timers).length, 0);
});

test('practice alone: bell, shot, result, again', async () => {
  const w = new World(3);
  const d = new Duel({ role: 'solo', name: 'Wil', now: () => w.T + 50, random: () => 0.5,
    setTimer: (f, ms) => w.in(ms, f), clearTimer: e => { e.dead = true; },
    hooks: { capture: () => Promise.resolve({ zone: 'head', scored: true, photo: null }) } });
  d.tapReady(); d.setHolstered(true);
  await w.until(() => d.phase === 'armed');
  assert.equal(Math.round(d.drawAt - d.now()), TIMING.leadMin + 1500);
  w.at(d.drawAt - 50 + 333, () => { d.setHolstered(false); d.fire(); });
  await w.until(() => d.phase === 'result');
  assert.equal(Math.round(d.myShot.reactionMs), 333);
  assert.equal(d.myShot.zone, 'head');
  assert.ok(d.verdict.solo);
  d.tapReady();
  assert.equal(d.phase, 'ready');
  assert.equal(d.me.ready, true);
});

test('many random duels: both phones always agree and never hang', async () => {
  for (let seed = 1; seed <= 40; seed++) {
    const p = pair({ seed, skew: (seed * 7919) % 100000 - 50000, lag: w => 5 + 150 * w.rand() ** 2 });
    p.w.debug = () => JSON.stringify({ seed, a: [p.a.phase, p.a.me, p.a.opp, p.a.round, p.a.syncing], b: [p.b.phase, p.b.me, p.b.opp, p.b.round, p.b.syncing] });
    await connect(p);
    while (p.a.phase !== 'over') {
      await armRound(p);
      const planned = [];
      for (const side of ['a', 'b']) {
        const r = p.w.rand();
        p[side].nextZone = ['head', 'chest', 'gut', 'arm', 'forearm', 'thigh', 'shin', 'miss'][Math.floor(p.w.rand() * 8)];
        if (r < 0.1) planned.push(p.w.at(trueTime(p, side, p[side].drawAt) - 300 * p.w.rand() - 1, () => p[side].fire()));
        else if (r < 0.2) planned.push(p.w.at(trueTime(p, side, p[side].drawAt) - 300 * p.w.rand() - 1, () => p[side].setHolstered(false)));
        else if (r < 0.9) planned.push(fireAfterBell(p, side, 150 + 600 * p.w.rand()));
      }
      await p.w.until(() => settled(p), 20000);
      for (const e of planned) e.dead = true;   // a player who hadn't moved yet stays put
      assert.deepEqual(p.b.match, p.a.match, `seed ${seed}`);
      assert.equal(p.b.phase, p.a.phase);
      assert.equal(p.b.round, p.a.round);
    }
    assert.ok(p.a.match.history.length >= 3 && p.a.match.history.length <= 5);
  }
});
