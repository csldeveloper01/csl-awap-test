/**
 * Pure facial landmark quality validator, temporal pose smoother, and
 * baseline-relative calibration evaluator. Kept free of DOM/MediaPipe runtime
 * imports so it runs identically in browser WebAssembly and Node unit tests.
 */

export interface HeadOrientation {
  yaw: number;   // Turning left/right in degrees
  pitch: number; // Tilting up/down in degrees
  roll: number;  // Tilting side-to-side in degrees
}

export interface NormalizedLandmark {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
  presence?: number;
}

export type FaceQualityStatus =
  | 'VALID'
  | 'NO_FACE'
  | 'MULTIPLE_FACES'
  | 'FOREHEAD_ONLY'
  | 'PARTIAL_OCCLUSION'
  | 'OUT_OF_FRAME'
  | 'LOW_CONFIDENCE';

export interface LandmarkQualityResult {
  status: FaceQualityStatus;
  isValidForPose: boolean;
  confidence: number;
  guidance: string;
  essentialLandmarks: {
    leftEye: boolean;
    rightEye: boolean;
    nose: boolean;
    mouth: boolean;
  };
  metrics?: {
    eyeDistance: number;
    eyeToMouthSpan: number;
    faceHeight: number;
    centerX: number;
    centerY: number;
  };
}

export type CalibrationPoseStep =
  | 'LOOK_STRAIGHT'
  | 'TURN_RIGHT'
  | 'TURN_LEFT'
  | 'LOOK_UP'
  | 'LOOK_DOWN'
  | 'RETURN_CENTER';

export const CALIBRATION_THRESHOLDS = {
  straightMaxAbsYaw: 24,
  straightMaxAbsPitch: 24,
  straightMaxAbsRoll: 20,
  maxBaselineSpreadDeg: 12,
  turnMinDeltaYaw: 8,
  turnMaxCrossPitch: 22,
  pitchMinDelta: 6.5,
  pitchMaxCrossYaw: 22,
  returnMaxDiffYaw: 14,
  returnMaxDiffPitch: 14,
  returnMaxDiffRoll: 14,
} as const;

export const MONITORING_THRESHOLDS = {
  enterDeviationDeg: 24,
  exitDeviationDeg: 16,
} as const;

const clampDeg = (val: number): number => Math.round(Math.max(-90, Math.min(90, val)) * 10) / 10;

function isPointInSafeFrame(pt: NormalizedLandmark | undefined, minCoord = 0.01, maxCoord = 0.99): boolean {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  if (typeof pt.visibility === 'number' && pt.visibility < 0.2) return false;
  if (typeof pt.presence === 'number' && pt.presence < 0.2) return false;
  return pt.x >= minCoord && pt.x <= maxCoord && pt.y >= minCoord && pt.y <= maxCoord;
}

function isPointDetected(pt: NormalizedLandmark | undefined): boolean {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  if (typeof pt.visibility === 'number' && pt.visibility < 0.2) return false;
  if (typeof pt.presence === 'number' && pt.presence < 0.2) return false;
  return true;
}

/**
 * Validates that a MediaPipe 468-point mesh contains an intact, properly framed
 * face with visible eyes, nose, and mouth — rejecting forehead-only crops, clipped
 * edges, and collapsed occlusion hallucinations before head-pose math runs.
 */
export function evaluateLandmarkQuality(
  landmarks: NormalizedLandmark[] | undefined | null,
  faceCount: number
): LandmarkQualityResult {
  if (faceCount === 0 || !landmarks) {
    return {
      status: 'NO_FACE',
      isValidForPose: false,
      confidence: 0,
      guidance: 'No face detected in camera view. Sit directly in front of your webcam with good lighting.',
      essentialLandmarks: { leftEye: false, rightEye: false, nose: false, mouth: false },
    };
  }

  if (faceCount > 1) {
    return {
      status: 'MULTIPLE_FACES',
      isValidForPose: false,
      confidence: 0,
      guidance: 'Multiple faces detected. Only the registered candidate may remain in front of the camera.',
      essentialLandmarks: { leftEye: false, rightEye: false, nose: false, mouth: false },
    };
  }

  if (landmarks.length < 468) {
    return {
      status: 'LOW_CONFIDENCE',
      isValidForPose: false,
      confidence: 0.1,
      guidance: 'Face detection confidence is too low. Improve lighting and face the camera squarely.',
      essentialLandmarks: { leftEye: false, rightEye: false, nose: false, mouth: false },
    };
  }

  const forehead = landmarks[10];
  const leftEyeOuter = landmarks[33];
  const leftEyeInner = landmarks[133];
  const rightEyeInner = landmarks[362];
  const rightEyeOuter = landmarks[263];
  const noseTip = landmarks[1];
  const mouthLeft = landmarks[61];
  const mouthRight = landmarks[291];
  const upperLip = landmarks[13];
  const lowerLip = landmarks[14];
  const chin = landmarks[152];

  const leftEyeVisible = isPointInSafeFrame(leftEyeOuter) && isPointInSafeFrame(leftEyeInner);
  const rightEyeVisible = isPointInSafeFrame(rightEyeOuter) && isPointInSafeFrame(rightEyeInner);
  const noseVisible = isPointInSafeFrame(noseTip);
  const mouthVisible =
    isPointInSafeFrame(mouthLeft) &&
    isPointInSafeFrame(mouthRight) &&
    isPointInSafeFrame(upperLip) &&
    isPointInSafeFrame(lowerLip);

  const essentialLandmarks = {
    leftEye: leftEyeVisible,
    rightEye: rightEyeVisible,
    nose: noseVisible,
    mouth: mouthVisible,
  };

  const leftEyeMid = {
    x: (leftEyeOuter.x + leftEyeInner.x) / 2,
    y: (leftEyeOuter.y + leftEyeInner.y) / 2,
  };
  const rightEyeMid = {
    x: (rightEyeOuter.x + rightEyeInner.x) / 2,
    y: (rightEyeOuter.y + rightEyeInner.y) / 2,
  };
  const eyeMidY = (leftEyeMid.y + rightEyeMid.y) / 2;
  const mouthMidX = (mouthLeft.x + mouthRight.x) / 2;
  const mouthMidY = (upperLip.y + lowerLip.y) / 2;

  const eyeDistance = Math.hypot(rightEyeOuter.x - leftEyeOuter.x, rightEyeOuter.y - leftEyeOuter.y);
  const mouthWidth = Math.hypot(mouthRight.x - mouthLeft.x, mouthRight.y - mouthLeft.y);
  const eyeToMouthSpan = mouthMidY - eyeMidY;
  const faceHeight = Math.hypot(chin.x - forehead.x, chin.y - forehead.y);

  // Detect forehead-only / severely bottom-cropped frame: forehead visible, eyes near bottom & mouth clipped/collapsed
  const foreheadPresent = isPointDetected(forehead) && forehead.y >= 0.005 && forehead.y <= 0.88;
  const mouthOffBottom = !isPointInSafeFrame(upperLip, 0.01, 0.985) || !isPointInSafeFrame(chin, 0.005, 0.998);
  const eyesNearBottom = eyeMidY > 0.72;
  const collapsedLowerFace =
    eyeToMouthSpan < 0.032 || (eyeDistance > 0.04 && eyeToMouthSpan / eyeDistance < 0.22);

  if (foreheadPresent && ((mouthOffBottom && (!mouthVisible || eyesNearBottom)) || collapsedLowerFace)) {
    return {
      status: 'FOREHEAD_ONLY',
      isValidForPose: false,
      confidence: 0.2,
      guidance: 'Keep your full face visible — adjust your screen or sit back slightly so eyes, nose, and mouth are in view.',
      essentialLandmarks,
      metrics: {
        eyeDistance,
        eyeToMouthSpan,
        faceHeight,
        centerX: (leftEyeMid.x + rightEyeMid.x) / 2,
        centerY: eyeMidY,
      },
    };
  }

  // Any essential landmark genuinely outside frame -> OUT_OF_FRAME
  if (!leftEyeVisible || !rightEyeVisible || !noseVisible || !mouthVisible) {
    return {
      status: 'OUT_OF_FRAME',
      isValidForPose: false,
      confidence: 0.25,
      guidance: 'Keep your face visible inside the camera frame.',
      essentialLandmarks,
      metrics: {
        eyeDistance,
        eyeToMouthSpan,
        faceHeight,
        centerX: mouthMidX,
        centerY: eyeMidY,
      },
    };
  }

  // Distance check: tolerate regular desk distances while rejecting tiny far-away background faces
  if (eyeDistance < 0.032 || mouthWidth < 0.018 || faceHeight < 0.075) {
    return {
      status: 'LOW_CONFIDENCE',
      isValidForPose: false,
      confidence: 0.3,
      guidance: 'Move slightly closer to your webcam so your face is clearly visible.',
      essentialLandmarks,
      metrics: {
        eyeDistance,
        eyeToMouthSpan,
        faceHeight,
        centerX: noseTip.x,
        centerY: noseTip.y,
      },
    };
  }

  // Anatomical vertical ordering: eyes above nose, nose above mouth (permissive for upward/downward tilt & expressions)
  const anatomicalOrderValid = noseTip.y > eyeMidY + 0.002 && mouthMidY > noseTip.y + 0.002;
  const aspectRatio = eyeToMouthSpan / eyeDistance;
  const aspectSane = aspectRatio >= 0.22 && aspectRatio <= 2.2;

  if (!anatomicalOrderValid || !aspectSane) {
    return {
      status: 'PARTIAL_OCCLUSION',
      isValidForPose: false,
      confidence: 0.3,
      guidance: 'Keep your face clearly visible without covering your eyes or mouth.',
      essentialLandmarks,
      metrics: {
        eyeDistance,
        eyeToMouthSpan,
        faceHeight,
        centerX: noseTip.x,
        centerY: noseTip.y,
      },
    };
  }

  // Framing quality & confidence computation
  const centerX = (leftEyeMid.x + rightEyeMid.x + noseTip.x) / 3;
  const centerY = (eyeMidY + noseTip.y + mouthMidY) / 3;
  const centerPenalty = Math.min(0.25, Math.hypot(centerX - 0.5, centerY - 0.5) * 0.45);
  const sizeScore = Math.min(1, eyeDistance / 0.14);
  const confidence = Math.round(Math.max(0.55, Math.min(0.99, 0.75 + sizeScore * 0.23 - centerPenalty)) * 100) / 100;

  return {
    status: 'VALID',
    isValidForPose: true,
    confidence,
    guidance: '',
    essentialLandmarks,
    metrics: {
      eyeDistance,
      eyeToMouthSpan,
      faceHeight,
      centerX,
      centerY,
    },
  };
}

/**
 * Exponential Moving Average + single-frame spike clamp smoother for head orientation.
 * Prevents 1-frame MediaPipe jitter from producing fake pose transitions or false violations.
 */
export class PoseSmoother {
  private alpha: number;
  private maxStepDeg: number;
  private current: HeadOrientation | null = null;
  private window: HeadOrientation[] = [];
  private readonly windowSize: number;

  constructor(alpha = 0.32, maxStepDeg = 16, windowSize = 6) {
    this.alpha = alpha;
    this.maxStepDeg = maxStepDeg;
    this.windowSize = windowSize;
  }

  reset(): void {
    this.current = null;
    this.window = [];
  }

  getCurrent(): HeadOrientation {
    return this.current || { yaw: 0, pitch: 0, roll: 0 };
  }

  update(raw: HeadOrientation): { smoothed: HeadOrientation; maxSpreadDeg: number; sampleCount: number } {
    if (!this.current) {
      this.current = {
        yaw: clampDeg(raw.yaw),
        pitch: clampDeg(raw.pitch),
        roll: clampDeg(raw.roll),
      };
    } else {
      const clampDelta = (prev: number, target: number) => {
        const d = target - prev;
        const bounded = Math.max(-this.maxStepDeg, Math.min(this.maxStepDeg, d));
        return clampDeg(prev + this.alpha * bounded);
      };
      this.current = {
        yaw: clampDelta(this.current.yaw, raw.yaw),
        pitch: clampDelta(this.current.pitch, raw.pitch),
        roll: clampDelta(this.current.roll, raw.roll),
      };
    }

    this.window.push(this.current);
    if (this.window.length > this.windowSize) {
      this.window.shift();
    }

    let maxSpreadDeg = 0;
    if (this.window.length >= 2) {
      const yaws = this.window.map((s) => s.yaw);
      const pitches = this.window.map((s) => s.pitch);
      maxSpreadDeg = Math.max(
        Math.max(...yaws) - Math.min(...yaws),
        Math.max(...pitches) - Math.min(...pitches)
      );
    }

    return {
      smoothed: this.current,
      maxSpreadDeg: Math.round(maxSpreadDeg * 10) / 10,
      sampleCount: this.window.length,
    };
  }
}

function computeRobustAxis(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length < 4) {
    const mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) return Math.round(sorted[mid] * 10) / 10;
    return Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10;
  }
  // Trimmed interquartile average rejects outlier frames (blinks, micro-nods) cleanly
  const trim = Math.floor(sorted.length * 0.25);
  const core = sorted.slice(trim, sorted.length - trim);
  const avg = core.reduce((acc, v) => acc + v, 0) / core.length;
  return Math.round(avg * 10) / 10;
}

/**
 * Establishes a neutral head-pose baseline from valid calibration samples
 * using robust interquartile trimmed averaging (resistant to blinks/jitter).
 */
export function computeRobustBaseline(samples: HeadOrientation[]): HeadOrientation {
  if (!samples || samples.length === 0) return { yaw: 0, pitch: 0, roll: 0 };
  return {
    yaw: computeRobustAxis(samples.map((s) => s.yaw)),
    pitch: computeRobustAxis(samples.map((s) => s.pitch)),
    roll: computeRobustAxis(samples.map((s) => s.roll)),
  };
}

export function averageOrientations(samples: HeadOrientation[]): HeadOrientation {
  return computeRobustBaseline(samples);
}

/**
 * Checks whether the smoothed pose matches the required calibration target using
 * practical calibration tolerances anchored to the candidate's neutral baseline.
 */
export function checkPoseMatch(
  step: CalibrationPoseStep,
  current: HeadOrientation,
  baseline: HeadOrientation = { yaw: 0, pitch: 0, roll: 0 },
  detectedSign: { yaw: number; pitch: number } = { yaw: 0, pitch: 0 }
): boolean {
  const diffYaw = current.yaw - baseline.yaw;
  const diffPitch = current.pitch - baseline.pitch;
  const diffRoll = current.roll - baseline.roll;

  switch (step) {
    case 'LOOK_STRAIGHT':
      // Permissive neutral framing supports normal laptop webcam tilt and slightly off-center seating
      return (
        Math.abs(current.yaw) <= CALIBRATION_THRESHOLDS.straightMaxAbsYaw &&
        Math.abs(current.pitch) <= CALIBRATION_THRESHOLDS.straightMaxAbsPitch &&
        Math.abs(current.roll) <= CALIBRATION_THRESHOLDS.straightMaxAbsRoll
      );

    case 'TURN_RIGHT': {
      const axisClear = Math.abs(diffPitch) <= CALIBRATION_THRESHOLDS.turnMaxCrossPitch;
      if (!axisClear) return false;
      if (detectedSign.yaw === 0) {
        return Math.abs(diffYaw) >= CALIBRATION_THRESHOLDS.turnMinDeltaYaw;
      }
      return diffYaw * detectedSign.yaw >= CALIBRATION_THRESHOLDS.turnMinDeltaYaw;
    }

    case 'TURN_LEFT': {
      const axisClear = Math.abs(diffPitch) <= CALIBRATION_THRESHOLDS.turnMaxCrossPitch;
      if (!axisClear) return false;
      if (detectedSign.yaw === 0) {
        return Math.abs(diffYaw) >= CALIBRATION_THRESHOLDS.turnMinDeltaYaw;
      }
      return diffYaw * -detectedSign.yaw >= CALIBRATION_THRESHOLDS.turnMinDeltaYaw;
    }

    case 'LOOK_UP': {
      const axisClear = Math.abs(diffYaw) <= CALIBRATION_THRESHOLDS.pitchMaxCrossYaw;
      if (!axisClear) return false;
      if (detectedSign.pitch === 0) {
        return Math.abs(diffPitch) >= CALIBRATION_THRESHOLDS.pitchMinDelta;
      }
      return diffPitch * detectedSign.pitch >= CALIBRATION_THRESHOLDS.pitchMinDelta;
    }

    case 'LOOK_DOWN': {
      const axisClear = Math.abs(diffYaw) <= CALIBRATION_THRESHOLDS.pitchMaxCrossYaw;
      if (!axisClear) return false;
      if (detectedSign.pitch === 0) {
        return Math.abs(diffPitch) >= CALIBRATION_THRESHOLDS.pitchMinDelta;
      }
      return diffPitch * -detectedSign.pitch >= CALIBRATION_THRESHOLDS.pitchMinDelta;
    }

    case 'RETURN_CENTER':
      return (
        Math.abs(diffYaw) <= CALIBRATION_THRESHOLDS.returnMaxDiffYaw &&
        Math.abs(diffPitch) <= CALIBRATION_THRESHOLDS.returnMaxDiffPitch &&
        Math.abs(diffRoll) <= CALIBRATION_THRESHOLDS.returnMaxDiffRoll
      );

    default:
      return false;
  }
}

/**
 * Hysteresis-protected live exam head-pose monitor relative to calibrated baseline.
 * Never flags deviation unless face landmark quality is explicitly VALID.
 */
export function evaluateSustainedHeadDeviation(params: {
  poseValid: boolean;
  orientation: HeadOrientation;
  baseline: HeadOrientation;
  wasDeviated: boolean;
  enterThresholdDeg?: number;
  exitThresholdDeg?: number;
}): { deviated: boolean; diffYaw: number; diffPitch: number } {
  const enter = params.enterThresholdDeg ?? MONITORING_THRESHOLDS.enterDeviationDeg;
  const exit = params.exitThresholdDeg ?? MONITORING_THRESHOLDS.exitDeviationDeg;
  if (!params.poseValid) {
    // Tracking drop / occlusion is handled by absence/positioning tracker — never classified as head rotation
    return { deviated: false, diffYaw: 0, diffPitch: 0 };
  }
  const diffYaw = params.orientation.yaw - (params.baseline?.yaw || 0);
  const diffPitch = params.orientation.pitch - (params.baseline?.pitch || 0);
  const maxAbs = Math.max(Math.abs(diffYaw), Math.abs(diffPitch));
  const deviated = params.wasDeviated ? maxAbs >= exit : maxAbs >= enter;
  return { deviated, diffYaw, diffPitch };
}
