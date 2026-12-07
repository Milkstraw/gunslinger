// The back camera, and a still of exactly what the screen shows, so the red
// dot in the middle of the screen is the middle of the picture.

export async function startCamera(video) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  return stream;
}

export function stopCamera(stream) {
  for (const t of stream?.getTracks?.() || []) t.stop();
}

// Resolves on the first camera frame that arrives after now (or after maxWait ms),
// so a shot grabs what the camera saw at the tap, not an older frame the
// video element was still holding.
export function nextFrame(video, maxWait = 100) {
  return new Promise(done => {
    const t = setTimeout(done, maxWait);
    video.requestVideoFrameCallback?.(() => { clearTimeout(t); done(); });
  });
}

// The part of the camera image the screen shows (object-fit: cover), scaled down.
export function grabFrame(video, maxSide = 720) {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return null;
  const ew = video.clientWidth || vw, eh = video.clientHeight || vh;
  const k = Math.max(ew / vw, eh / vh);
  const sw = ew / k, sh = eh / k;
  const sx = (vw - sw) / 2, sy = (vh - sh) / 2;
  const fit = Math.min(1, maxSide / Math.max(sw, sh));
  const c = document.createElement('canvas');
  c.width = Math.round(sw * fit);
  c.height = Math.round(sh * fit);
  c.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}
