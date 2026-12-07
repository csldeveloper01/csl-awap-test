import { FilesetResolver, FaceLandmarker, type FaceLandmarkerResult } from '@mediapipe/tasks-vision';
import {
  evaluateLandmarkQuality,
  checkPoseMatch,
  PoseSmoother,
  averageOrientations,
  computeRobustBaseline,
  evaluateSustainedHeadDeviation,
  CALIBRATION_THRESHOLDS,
  MONITORING_THRESHOLDS,
  type HeadOrientation,
  type FaceQualityStatus,
  type LandmarkQualityResult,
  type CalibrationPoseStep,
} from './facePoseEngine';

export {
  evaluateLandmarkQuality,
  checkPoseMatch,
  PoseSmoother,
  averageOrientations,
  computeRobustBaseline,
  evaluateSustainedHeadDeviation,
  CALIBRATION_THRESHOLDS,
  MONITORING_THRESHOLDS,
  type HeadOrientation,
  type FaceQualityStatus,
  type LandmarkQualityResult,
  type CalibrationPoseStep,
};

let faceLandmarkerInstance: FaceLandmarker | null = null;
let initPromise: Promise<FaceLandmarker> | null = null;

export interface DetectionDiagnostics {
  landmarkCount: number;
  videoReadyState: number;
  videoWidth: number;
  videoHeight: number;
  matrixUsed: boolean;
  eyeDistance: number;
  eyeToMouthSpan: number;
  faceHeight: number;
}

export interface DetectionResult {
  faceCount: number;
  hasFace: boolean;
  poseValid: boolean;
  faceStatus: FaceQualityStatus;
  guidance: string;
  orientation: HeadOrientation;
  confidence: number;
  rawLandmarks?: any;
  essentialLandmarks?: LandmarkQualityResult['essentialLandmarks'];
  diagnostics?: DetectionDiagnostics;
}

const LOCAL_MEDIAPIPE_WASM_ROOT = '/mediapipe/wasm';
const PINNED_MEDIAPIPE_WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm';
const FACE_LANDMARKER_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

async function resolveVisionFileset() {
  try {
    return await FilesetResolver.forVisionTasks(LOCAL_MEDIAPIPE_WASM_ROOT);
  } catch (localErr) {
    console.warn('Local MediaPipe WASM load failed, falling back to pinned CDN:', localErr);
    return FilesetResolver.forVisionTasks(PINNED_MEDIAPIPE_WASM_CDN);
  }
}

/**
 * Initializes and caches the MediaPipe Face Landmarker instance.
 * Uses locally synced WASM assets matched to @mediapipe/tasks-vision@1.2.3 (avoiding @latest LinkError drift).
 */
export async function getFaceLandmarker(): Promise<FaceLandmarker> {
  if (faceLandmarkerInstance) {
    return faceLandmarkerInstance;
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    try {
      const filesetResolver = await resolveVisionFileset();
      try {
        const landmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath: FACE_LANDMARKER_MODEL_URL,
            delegate: 'GPU',
          },
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: true,
          runningMode: 'VIDEO',
          numFaces: 2,
          minFaceDetectionConfidence: 0.45,
          minFacePresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });
        faceLandmarkerInstance = landmarker;
        return landmarker;
      } catch (gpuErr) {
        console.warn('FaceLandmarker GPU initialization fallback to CPU:', gpuErr);
        const landmarker = await FaceLandmarker.createFromOptions(filesetResolver, {
          baseOptions: {
            modelAssetPath: FACE_LANDMARKER_MODEL_URL,
            delegate: 'CPU',
          },
          outputFaceBlendshapes: false,
          outputFacialTransformationMatrixes: true,
          runningMode: 'VIDEO',
          numFaces: 2,
          minFaceDetectionConfidence: 0.45,
          minFacePresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
        });
        faceLandmarkerInstance = landmarker;
        return landmarker;
      }
    } catch (fatalErr) {
      initPromise = null;
      throw fatalErr;
    }
  })();

  return initPromise;
}

/**
 * Releases MediaPipe FaceLandmarker WebAssembly/WebGL resources idempotently.
 */
export function disposeFaceLandmarker(): void {
  if (faceLandmarkerInstance) {
    try {
      faceLandmarkerInstance.close();
    } catch {
      // Ignore already-closed MediaPipe runtime cleanup errors
    }
    faceLandmarkerInstance = null;
  }
  initPromise = null;
}

/**
 * Extracts 3D head rotation angles (Yaw, Pitch, Roll) from the 4x4 facial transformation matrix.
 */
export function extractHeadOrientationFromMatrix(matrix: number[]): HeadOrientation {
  if (!matrix || matrix.length < 16) {
    return { yaw: 0, pitch: 0, roll: 0 };
  }
  // MediaPipe transformation matrix is 4x4 column-major:
  // m0  m4  m8  m12
  // m1  m5  m9  m13
  // m2  m6  m10 m14
  // m3  m7  m11 m15
  const m00 = matrix[0];
  const m10 = matrix[1];
  const m20 = matrix[2];
  const m21 = matrix[6];
  const m22 = matrix[10];

  const pitch = Math.atan2(-m21, m22) * (180 / Math.PI);
  const yaw = Math.atan2(m20, Math.sqrt(m21 * m21 + m22 * m22)) * (180 / Math.PI);
  const roll = Math.atan2(-m10, m00) * (180 / Math.PI);

  return {
    yaw: Math.round(yaw * 10) / 10,
    pitch: Math.round(pitch * 10) / 10,
    roll: Math.round(roll * 10) / 10,
  };
}

/**
 * Geometric fallback estimation from facial landmarks (when matrix is unavailable).
 */
export function estimateOrientationFromLandmarks(landmarks: Array<{ x: number; y: number; z: number }>): HeadOrientation {
  if (!landmarks || landmarks.length < 468) {
    return { yaw: 0, pitch: 0, roll: 0 };
  }
  const nose = landmarks[1];
  const leftEye = landmarks[33];
  const rightEye = landmarks[263];
  const forehead = landmarks[10];
  const chin = landmarks[152];

  const eyeMidX = (leftEye.x + rightEye.x) / 2;
  const eyeDistance = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y) || 0.1;
  const yawOffset = (nose.x - eyeMidX) / eyeDistance;
  const yaw = yawOffset * 65;

  const faceHeight = Math.hypot(chin.x - forehead.x, chin.y - forehead.y) || 0.1;
  const faceMidY = (forehead.y + chin.y) / 2;
  const pitchOffset = (nose.y - faceMidY) / faceHeight;
  const pitch = -pitchOffset * 60;

  const roll = Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x) * (180 / Math.PI);

  return {
    yaw: Math.round(yaw * 10) / 10,
    pitch: Math.round(pitch * 10) / 10,
    roll: Math.round(roll * 10) / 10,
  };
}

/**
 * Performs detection on the active HTMLVideoElement frame.
 */
export function processVideoFrame(
  landmarker: FaceLandmarker,
  videoElement: HTMLVideoElement,
  timestampMs: number
): DetectionResult {
  if (videoElement.readyState < 2 || videoElement.videoWidth === 0 || videoElement.videoHeight === 0) {
    return {
      faceCount: 0,
      hasFace: false,
      poseValid: false,
      faceStatus: 'NO_FACE',
      guidance: 'Camera feed is initializing...',
      orientation: { yaw: 0, pitch: 0, roll: 0 },
      confidence: 0,
      diagnostics: {
        landmarkCount: 0,
        videoReadyState: videoElement.readyState,
        videoWidth: videoElement.videoWidth,
        videoHeight: videoElement.videoHeight,
        matrixUsed: false,
        eyeDistance: 0,
        eyeToMouthSpan: 0,
        faceHeight: 0,
      },
    };
  }

  const result: FaceLandmarkerResult = landmarker.detectForVideo(videoElement, timestampMs);
  const faceCount = result.faceLandmarks ? result.faceLandmarks.length : 0;
  const primaryLandmarks = result.faceLandmarks?.[0];
  const quality = evaluateLandmarkQuality(primaryLandmarks, faceCount);
  const baseDiag: DetectionDiagnostics = {
    landmarkCount: primaryLandmarks ? primaryLandmarks.length : 0,
    videoReadyState: videoElement.readyState,
    videoWidth: videoElement.videoWidth,
    videoHeight: videoElement.videoHeight,
    matrixUsed: Boolean(result.facialTransformationMatrixes && result.facialTransformationMatrixes.length > 0),
    eyeDistance: Number((quality.metrics?.eyeDistance || 0).toFixed(4)),
    eyeToMouthSpan: Number((quality.metrics?.eyeToMouthSpan || 0).toFixed(4)),
    faceHeight: Number((quality.metrics?.faceHeight || 0).toFixed(4)),
  };

  if (faceCount === 0 || !primaryLandmarks) {
    return {
      faceCount: 0,
      hasFace: false,
      poseValid: false,
      faceStatus: quality.status,
      guidance: quality.guidance,
      orientation: { yaw: 0, pitch: 0, roll: 0 },
      confidence: 0,
      essentialLandmarks: quality.essentialLandmarks,
      diagnostics: baseDiag,
    };
  }

  if (!quality.isValidForPose) {
    // Reject incomplete/forehead-only/occluded frames before head-pose calculation runs
    return {
      faceCount,
      hasFace: faceCount === 1,
      poseValid: false,
      faceStatus: quality.status,
      guidance: quality.guidance,
      orientation: { yaw: 0, pitch: 0, roll: 0 },
      confidence: quality.confidence,
      rawLandmarks: primaryLandmarks,
      essentialLandmarks: quality.essentialLandmarks,
      diagnostics: baseDiag,
    };
  }

  let orientation: HeadOrientation = { yaw: 0, pitch: 0, roll: 0 };
  if (result.facialTransformationMatrixes && result.facialTransformationMatrixes.length > 0) {
    const rawMatrix = Array.from(result.facialTransformationMatrixes[0].data);
    orientation = extractHeadOrientationFromMatrix(rawMatrix);
  } else {
    orientation = estimateOrientationFromLandmarks(primaryLandmarks);
  }

  return {
    faceCount,
    hasFace: true,
    poseValid: true,
    faceStatus: 'VALID',
    guidance: '',
    orientation,
    confidence: quality.confidence,
    rawLandmarks: primaryLandmarks,
    essentialLandmarks: quality.essentialLandmarks,
    diagnostics: baseDiag,
  };
}

export interface PoseInstruction {
  step: CalibrationPoseStep;
  title: string;
  instruction: string;
  icon: string;
}

export const CALIBRATION_SEQUENCE: PoseInstruction[] = [
  {
    step: 'LOOK_STRAIGHT',
    title: 'Look Naturally at Your Screen',
    instruction: 'Sit comfortably with your eyes, nose, and mouth clearly visible in the camera view.',
    icon: '👀',
  },
  {
    step: 'TURN_RIGHT',
    title: 'Turn Head Slightly Right',
    instruction: 'Gently rotate your head toward your right shoulder until confirmed.',
    icon: '👉',
  },
  {
    step: 'TURN_LEFT',
    title: 'Turn Head Slightly Left',
    instruction: 'Gently rotate your head toward your left shoulder until confirmed.',
    icon: '👈',
  },
  {
    step: 'LOOK_UP',
    title: 'Tilt Head Slightly Upward',
    instruction: 'Tilt your chin slightly upward while keeping your face visible.',
    icon: '👆',
  },
  {
    step: 'LOOK_DOWN',
    title: 'Tilt Head Slightly Downward',
    instruction: 'Tilt your chin slightly downward while keeping your eyes visible.',
    icon: '👇',
  },
  {
    step: 'RETURN_CENTER',
    title: 'Return to Centre',
    instruction: 'Return your head to the neutral straight position.',
    icon: '🎯',
  },
];
