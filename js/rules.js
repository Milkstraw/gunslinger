// Game rules: points, who wins a round, and the match. Pure functions, no DOM.
// Side 'a' is the host phone, side 'b' is the joining phone.

export const ZONE_POINTS = { head: 100, chest: 80, gut: 60, arm: 40, thigh: 40, forearm: 25, shin: 25, unscored: 0, miss: 0 };
export const ZONE_LABEL = { head: 'Head', chest: 'Chest', gut: 'Gut', arm: 'Upper arm', forearm: 'Forearm', thigh: 'Thigh',
  shin: 'Shin', unscored: 'Hit, not scored', miss: 'Miss' };
export const WIN_BONUS = 50;
export const DEAD_HEAT_MS = 15;     // two hits closer than this are a tie
export const SHOT_WINDOW_MS = 3000; // no shot by then counts as a miss
export const ROUNDS = 5;

// A shot: { foul: null | 'early-shot' | 'early-draw', fired, reactionMs, drawMs, zone }
export const isHit = s => !!s && !s.foul && !!s.fired && s.zone !== 'miss';

export function judgeRound(a, b) {
  const points = { a: 0, b: 0 };
  if (a.foul || b.foul) {
    if (a.foul && b.foul) return { winner: null, reason: 'both-foul', points };
    const winner = a.foul ? 'b' : 'a';
    points[winner] = WIN_BONUS;
    return { winner, reason: 'foul', points };
  }
  const ha = isHit(a), hb = isHit(b);
  if (ha) points.a = ZONE_POINTS[a.zone] ?? 0;
  if (hb) points.b = ZONE_POINTS[b.zone] ?? 0;
  if (!ha && !hb) return { winner: null, reason: 'both-miss', points };
  let winner;
  if (ha && hb) {
    const gap = a.reactionMs - b.reactionMs;
    if (Math.abs(gap) <= DEAD_HEAT_MS) return { winner: null, reason: 'dead-heat', points };
    winner = gap < 0 ? 'a' : 'b';
  } else {
    winner = ha ? 'a' : 'b';
  }
  points[winner] += WIN_BONUS;
  return { winner, reason: ha && hb ? 'faster-hit' : 'only-hit', points };
}

export const newMatch = () => ({ wins: { a: 0, b: 0 }, points: { a: 0, b: 0 }, history: [] });

export function applyRound(m, v) {
  const wins = { ...m.wins };
  if (v.winner) wins[v.winner] += 1;
  return {
    wins,
    points: { a: m.points.a + v.points.a, b: m.points.b + v.points.b },
    history: [...m.history, v],
  };
}

// Over after 5 rounds, or early when the leader can't be caught.
export function matchOver(m) {
  const left = ROUNDS - m.history.length;
  return left <= 0 || Math.abs(m.wins.a - m.wins.b) > left;
}

// 'a', 'b', or null for a dead-even match. Round wins first, then points.
export function matchWinner(m) {
  if (m.wins.a !== m.wins.b) return m.wins.a > m.wins.b ? 'a' : 'b';
  if (m.points.a !== m.points.b) return m.points.a > m.points.b ? 'a' : 'b';
  return null;
}
