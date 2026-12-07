import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleFrom, bestOffset, hostToLocal } from '../js/sync.js';
import { judgeRound, newMatch, applyRound, matchOver, matchWinner, WIN_BONUS } from '../js/rules.js';
import { buildZones, zoneAt, bestHit, LM } from '../js/zones.js';

test('clock sync picks the fastest ping and bounds the error', () => {
  // Host clock is 1000 ms ahead. Ping 1: 40 ms out, 10 back. Ping 2: 5 and 5.
  const s1 = sampleFrom(0, 1040, 50), s2 = sampleFrom(100, 1105, 110);
  const b = bestOffset([s1, null, s2]);
  assert.equal(b.rtt, 10);
  assert.equal(b.offset, 1000);
  assert.equal(b.error, 5);
  assert.ok(Math.abs(s1.offset - 1000) <= s1.rtt / 2);
  assert.equal(hostToLocal(5000, 1000), 4000);
  assert.equal(bestOffset([]), null);
});

const shot = (o = {}) => ({ foul: null, fired: true, reactionMs: 300, drawMs: 200, zone: 'chest', ...o });

test('rounds: faster hit wins, fouls, dead heat, misses', () => {
  let v = judgeRound(shot({ reactionMs: 280, zone: 'arm' }), shot({ reactionMs: 300, zone: 'head' }));
  assert.deepEqual(v, { winner: 'a', reason: 'faster-hit', points: { a: 40 + WIN_BONUS, b: 100 } });
  v = judgeRound(shot({ zone: 'miss', reactionMs: 200 }), shot({ zone: 'thigh' }));
  assert.deepEqual(v, { winner: 'b', reason: 'only-hit', points: { a: 0, b: 40 + WIN_BONUS } });
  v = judgeRound(shot({ foul: 'early-shot' }), shot({ fired: false, zone: 'miss' }));
  assert.deepEqual(v, { winner: 'b', reason: 'foul', points: { a: 0, b: WIN_BONUS } });
  v = judgeRound(shot({ foul: 'early-draw' }), shot({ foul: 'early-shot' }));
  assert.equal(v.reason, 'both-foul'); assert.equal(v.winner, null);
  v = judgeRound(shot({ reactionMs: 300 }), shot({ reactionMs: 312 }));
  assert.equal(v.reason, 'dead-heat'); assert.deepEqual(v.points, { a: 80, b: 80 });
  v = judgeRound(shot({ zone: 'miss' }), shot({ fired: false, zone: 'miss' }));
  assert.equal(v.reason, 'both-miss');
  v = judgeRound(shot({ zone: 'unscored', reactionMs: 250 }), shot({ zone: 'unscored' }));
  assert.equal(v.winner, 'a'); assert.deepEqual(v.points, { a: WIN_BONUS, b: 0 });
});

test('match: best of 5, ends early when the leader cannot be caught', () => {
  let m = newMatch();
  const win = w => ({ winner: w, reason: 'only-hit', points: { a: w === 'a' ? 120 : 0, b: w === 'b' ? 120 : 0 } });
  m = applyRound(m, win('a')); m = applyRound(m, win('a'));
  assert.equal(matchOver(m), false);
  m = applyRound(m, win('a'));
  assert.equal(matchOver(m), true); assert.equal(matchWinner(m), 'a');
  let n = newMatch();
  for (const w of ['a', 'b', null, 'a', 'b']) n = applyRound(n, w ? win(w) : { winner: null, reason: 'both-miss', points: { a: 0, b: 30 } });
  assert.equal(matchOver(n), true); assert.equal(matchWinner(n), 'b');   // 2-2, b has more points
});

// A standing person facing the camera, in a 600x800 photo, normalized.
function person({ cx = 0.5, top = 0.2, sw = 0.2, vis = 1 } = {}) {
  const lm = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
  const set = (i, x, y) => { lm[i] = { x, y, visibility: vis }; };
  set(LM.nose, cx, top);
  set(LM.lEar, cx + 0.04, top - 0.01); set(LM.rEar, cx - 0.04, top - 0.01);
  set(LM.lSh, cx + sw / 2, top + 0.09); set(LM.rSh, cx - sw / 2, top + 0.09);
  set(LM.lEl, cx + sw / 2 + 0.04, top + 0.22); set(LM.rEl, cx - sw / 2 - 0.04, top + 0.22);
  set(LM.lWr, cx + sw / 2 + 0.05, top + 0.33); set(LM.rWr, cx - sw / 2 - 0.05, top + 0.33);
  set(LM.lHip, cx + 0.07, top + 0.32); set(LM.rHip, cx - 0.07, top + 0.32);
  set(LM.lKn, cx + 0.07, top + 0.48); set(LM.rKn, cx - 0.07, top + 0.48);
  set(LM.lAn, cx + 0.07, top + 0.64); set(LM.rAn, cx - 0.07, top + 0.64);
  return lm;
}

test('zones: head, chest, gut, arms, legs and miss', () => {
  const W = 600, H = 800, p = person();
  const z = buildZones(p, W, H);
  const at = (x, y) => zoneAt(z, { x: x * W, y: y * H });
  assert.equal(at(0.5, 0.2), 'head');
  assert.equal(at(0.5, 0.33), 'chest');
  assert.equal(at(0.5, 0.45), 'gut');
  assert.equal(at(0.635, 0.39), 'arm');                 // left upper arm, near the elbow
  assert.equal(at(0.645, 0.48), 'forearm');             // left forearm
  assert.equal(at(0.652, 0.57), 'forearm');            // left hand, past the wrist
  assert.equal(at(0.57, 0.6), 'thigh');
  assert.equal(at(0.57, 0.75), 'shin');
  assert.equal(at(0.57, 0.86), 'shin');                  // foot, past the ankle
  assert.equal(at(0.95, 0.3), 'miss');
  assert.equal(at(0.5, 0.95), 'miss');                    // below the feet
});

test('zones: an arm in front of the chest takes the hit', () => {
  const W = 600, H = 800, z = buildZones(person(), W, H);
  const chest = { x: 0.5 * W, y: 0.33 * H };
  z.limbs.push({ a: { x: 0.3 * W, y: chest.y }, b: { x: 0.7 * W, y: chest.y }, r: 30, kind: 'forearm' });
  assert.equal(zoneAt(z, chest), 'forearm');
  assert.equal(zoneAt(z, { x: chest.x, y: 0.38 * H }), 'chest');   // just below the arm
});

test('zones: the dot in the middle of the photo, and two people', () => {
  const W = 600, H = 800;
  assert.equal(bestHit([person({ top: 0.5 })], W, H).zone, 'head');   // head at center
  assert.equal(bestHit([person({ top: 0.35 })], W, H).zone, 'chest');
  assert.equal(bestHit([person({ cx: 0.85 })], W, H).zone, 'miss');
  // A bystander's arm and the target's chest both under the dot: the better zone counts.
  assert.equal(bestHit([person({ cx: 0.33, top: 0.17 }), person({ top: 0.35 })], W, H).zone, 'chest');
  assert.equal(bestHit([], W, H).zone, 'miss');
  assert.equal(buildZones(person({ vis: 0.1 }), W, H), null);        // nobody clearly visible
});

test('zones: hips out of frame are estimated from the shoulders', () => {
  const W = 600, H = 800, p = person({ top: 0.55 });
  for (const i of [LM.lHip, LM.rHip, LM.lKn, LM.rKn, LM.lAn, LM.rAn]) p[i].visibility = 0.1;
  const z = buildZones(p, W, H);
  assert.equal(zoneAt(z, { x: 0.5 * W, y: 0.8 * H }), 'gut');
  assert.equal(z.limbs.some(l => l.kind === 'thigh' || l.kind === 'shin'), false);
});
