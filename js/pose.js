// Finds people in a photo with Google's MediaPipe Pose Landmarker, which runs
// on the phone. Nothing is uploaded: the model file downloads once and the
// photo never leaves the phone for scoring.

const VERSION = '1.2.3';
const BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

let landmarker = null, loading = null;

export function loadPose() {
  if (landmarker) return Promise.resolve(landmarker);
  if (loading) return loading;
  loading = (async () => {
    const { FilesetResolver, PoseLandmarker } = await import(`${BASE}/vision_bundle.mjs`);
    const files = await FilesetResolver.forVisionTasks(`${BASE}/wasm`);
    const opts = delegate => ({
      baseOptions: { modelAssetPath: MODEL, delegate },
      runningMode: 'IMAGE',
      numPoses: 2,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
    });
    try { landmarker = await PoseLandmarker.createFromOptions(files, opts('GPU')); }
    catch { landmarker = await PoseLandmarker.createFromOptions(files, opts('CPU')); }
    return landmarker;
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

export const poseReady = () => !!landmarker;

// Landmarks for every person found, normalized 0..1.
export async function detectPoses(canvas) {
  const lm = landmarker || (await loadPose());
  return lm.detect(canvas).landmarks || [];
}
