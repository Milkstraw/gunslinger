// Clock sync between two phones (NTP style). Pure functions, no DOM.
//
// The joining phone stamps a ping with its own clock (tSent), the host stamps
// it with the host clock (tHost) and sends it back, and the joining phone
// stamps the reply (tBack). If the trip out and back took equal time, the host
// stamped it at the midpoint, so:
//   offset = tHost - (tSent + tBack) / 2      (host clock minus local clock)
// The worst case error is half the round trip, so the fastest ping wins.

export function sampleFrom(tSent, tHost, tBack) {
  const rtt = tBack - tSent;
  return { rtt, offset: tHost - (tSent + tBack) / 2 };
}

export function bestOffset(samples) {
  const good = samples.filter(s => s && Number.isFinite(s.rtt) && s.rtt >= 0);
  if (!good.length) return null;
  const best = good.reduce((a, b) => (b.rtt < a.rtt ? b : a));
  return { offset: best.offset, error: best.rtt / 2, rtt: best.rtt, n: good.length };
}

// A moment on the host clock, as the local clock reads it.
export const hostToLocal = (hostMs, offset) => hostMs - offset;
