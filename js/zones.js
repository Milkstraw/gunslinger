import { ZONE_POINTS } from './rules.js';

// Hit zones from MediaPipe pose landmarks, and which zone holds the aim point.
// Pure functions, no DOM. Landmarks are normalized (0..1) and get turned into
// pixels, so circles stay round on a tall photo. Every size is scaled to the
// person's shoulder width, so distance from the camera doesn't matter.

export const LM = {
  nose: 0, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16,
  lHip: 23, rHip: 24, lKn: 25, rKn: 26, lAn: 27, rAn: 28,
};
const VISIBLE = 0.5;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const along = (p, v, k) => ({ x: p.x + v.x * k, y: p.y + v.y * k });

export function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function inPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function buildZones(lm, w, h) {
  if (!Array.isArray(lm) || lm.length < 29) return null;
  const P = i => ({ x: lm[i].x * w, y: lm[i].y * h, ok: (lm[i].visibility ?? 1) >= VISIBLE });
  const ls = P(LM.lSh), rs = P(LM.rSh), le = P(LM.lEar), re = P(LM.rEar), nose = P(LM.nose);
  const shoulders = ls.ok && rs.ok;
  const scale = shoulders ? dist(ls, rs) : le.ok && re.ok ? dist(le, re) * 2.4 : 0;
  if (scale < 4) return null;

  let head = null;
  if (le.ok && re.ok) {
    const c = mid(le, re);
    head = { x: c.x, y: c.y, r: Math.max(0.8 * dist(le, re), 0.3 * scale) };
  } else if (nose.ok) {
    head = { x: nose.x, y: nose.y, r: 0.33 * scale };
  }

  let torso = null;
  const limbs = [];
  if (shoulders) {
    // "Down" is across the shoulder line, away from the head, so a tilted phone still works.
    const u = { x: (rs.x - ls.x) / scale, y: (rs.y - ls.y) / scale };
    let n = { x: -u.y, y: u.x };
    const sm = mid(ls, rs), up = head ? { x: head.x - sm.x, y: head.y - sm.y } : { x: 0, y: -1 };
    if (n.x * up.x + n.y * up.y > 0) n = { x: -n.x, y: -n.y };
    const lhRaw = P(LM.lHip), rhRaw = P(LM.rHip);
    const hips = lhRaw.ok && rhRaw.ok;
    const lh = hips ? lhRaw : along(ls, n, 1.5 * scale);
    const rh = hips ? rhRaw : along(rs, n, 1.5 * scale);
    const pad = 0.12 * scale, lift = 0.15 * scale;
    const hu = { x: rh.x - lh.x, y: rh.y - lh.y }, hl = Math.hypot(hu.x, hu.y) || 1;
    const tl = along(along(ls, u, -pad), n, -lift), tr = along(along(rs, u, pad), n, -lift);
    const br = { x: rh.x + (hu.x / hl) * pad, y: rh.y + (hu.y / hl) * pad };
    const bl = { x: lh.x - (hu.x / hl) * pad, y: lh.y - (hu.y / hl) * pad };
    const ml = mid(tl, bl), mr = mid(tr, br);      // chest above, gut below
    torso = [{ kind: 'chest', poly: [tl, tr, mr, ml] }, { kind: 'gut', poly: [ml, mr, br, bl] }];

    const add = (ia, ib, r, kind, reach = 0) => {
      const a = P(ia), b = P(ib);
      if (!a.ok || !b.ok) return;
      const len = dist(a, b) || 1;
      const end = reach ? along(b, { x: (b.x - a.x) / len, y: (b.y - a.y) / len }, reach * scale) : b;
      limbs.push({ a: { x: a.x, y: a.y }, b: { x: end.x, y: end.y }, r: r * scale, kind });
    };
    add(LM.lSh, LM.lEl, 0.15, 'arm'); add(LM.lEl, LM.lWr, 0.12, 'forearm', 0.2);   // reach covers the hand
    add(LM.rSh, LM.rEl, 0.15, 'arm'); add(LM.rEl, LM.rWr, 0.12, 'forearm', 0.2);
    if (hips) {
      add(LM.lHip, LM.lKn, 0.2, 'thigh'); add(LM.lKn, LM.lAn, 0.14, 'shin', 0.15);  // reach covers the foot
      add(LM.rHip, LM.rKn, 0.2, 'thigh'); add(LM.rKn, LM.rAn, 0.14, 'shin', 0.15);
    }
  }
  return { head, torso, limbs, scale };
}

// Where zones overlap, the lowest-scoring one takes the hit: a forearm held
// out in front of the chest shields it, like a real arm would.
export function zoneAt(z, p) {
  if (!z) return 'miss';
  const hits = [];
  if (z.head && dist(p, z.head) <= z.head.r) hits.push('head');
  for (const t of z.torso || []) if (inPolygon(p, t.poly)) hits.push(t.kind);
  for (const l of z.limbs) if (segDist(p, l.a, l.b) <= l.r) hits.push(l.kind);
  if (!hits.length) return 'miss';
  return hits.reduce((lo, k) => (ZONE_POINTS[k] < ZONE_POINTS[lo] ? k : lo));
}

// Several people may be in frame: the best zone any of them shows wins.
export function bestHit(poses, w, h, aim = { x: w / 2, y: h / 2 }) {
  let best = { zone: 'miss', zones: null };
  for (const lm of poses || []) {
    const zones = buildZones(lm, w, h);
    if (!zones) continue;
    const zone = zoneAt(zones, aim);
    if (!best.zones || ZONE_POINTS[zone] > ZONE_POINTS[best.zone]) best = { zone, zones };
  }
  return best;
}
