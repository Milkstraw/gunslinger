// Holster detection from the phone's tilt. beta is the tilt front to back;
// sin(beta) is how far the top edge of the phone points up (+1) or down (-1),
// whichever way the phone is turned. Pointing at the ground = holstered.
// Coming up past about 25 degrees below level = drawn.

const HOLSTER_BELOW = -0.7;   // top edge at least ~45 degrees down
const DRAWN_ABOVE = -0.4;     // top edge up past ~25 degrees down
const HOLD_MS = 300;          // must stay down this long to count as holstered

// iPhones ask permission for motion, and only inside a tap.
export async function askMotion() {
  const D = window.DeviceOrientationEvent;
  if (!D) return false;
  if (typeof D.requestPermission === 'function') {
    try { return (await D.requestPermission()) === 'granted'; } catch { return false; }
  }
  return true;
}

// Calls onChange(true|false, time) when the phone is holstered or drawn.
// `live` turns true once real readings arrive; desktops never send any.
export function watchHolster(onChange) {
  let holstered = false, downSince = null;
  const w = { live: false, up: null, stop };
  function handle(e) {
    if (e.beta == null) return;
    const t = performance.now();
    w.live = true;
    const up = Math.sin((e.beta * Math.PI) / 180);
    w.up = up;
    if (up < HOLSTER_BELOW) {
      if (downSince == null) downSince = t;
      if (!holstered && t - downSince >= HOLD_MS) { holstered = true; onChange(true, t); }
    } else {
      downSince = null;
      if (holstered && up > DRAWN_ABOVE) { holstered = false; onChange(false, t); }
    }
  }
  function stop() { removeEventListener('deviceorientation', handle); }
  addEventListener('deviceorientation', handle);
  return w;
}
