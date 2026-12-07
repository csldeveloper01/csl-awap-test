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

const clampDeg = (val: number): number => Math.round(Math.max(-90, Math.min(90, val)) * 10) / 10;

function isPointInSafeFrame(pt: NormalizedLandmark | undefined, minCoord = 0.03, maxCoord = 0.97): boolean {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  if (typeof pt.visibility === 'number' && pt.visibility < 0.45) return false;
  if (typeof pt.presence === 'number' && pt.presence < 0.45) return false;
  return pt.x >= minCoord && pt.x <= maxCoord && pt.y >= minCoord && pt.y <= maxCoord;
}

function isPointDetected(pt: NormalizedLandmark | undefined): boolean {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return false;
  if (typeof pt.visibility === 'number' && pt.visibility < 0.45) return false;
  if (typeof pt.presence === 'number' && pt.presence < 0.45) return false;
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

  // Detect forehead-only / bottom-cropped frame: forehead visible, mouth/chin clipped near/past bottom or collapsed
  const foreheadPresent = isPointDetected(forehead) && forehead.y >= 0.01 && forehead.y <= 0.85;
  const mouthOffBottom = !isPointInSafeFrame(upperLip, 0.02, 0.96) || !isPointInSafeFrame(chin, 0.02, 0.995);
  const eyesNearBottom = eyeMidY > 0.72;
  const collapsedLowerFace = eyeToMouthSpan < 0.055 || (eyeDistance > 0.04 && eyeToMouthSpan / eyeDistance < 0.36);

  if (foreheadPresent && ((mouthOffBottom && (!mouthVisible || eyesNearBottom)) || collapsedLowerFace)) {
    return {
      status: 'FOREHEAD_ONLY',
      isValidForPose: false,
      confidence: 0.2,
      guidance: 'Only your forehead or upper face is clearly visible. Tilt your camera down or move back slightly so eyes, nose, and mouth are in view.',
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

  // Any essential landmark clipped outside safe interior bounds -> OUT_OF_FRAME
  if (!leftEyeVisible || !rightEyeVisible || !noseVisible || !mouthVisible) {
    return {
      status: 'OUT_OF_FRAME',
      isValidForPose: false,
      confidence: 0.25,
      guidance: 'Part of your face is outside the camera frame. Center your eyes, nose, and mouth inside the oval guide.',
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

  // Size check: too far/small landmarks create extreme angular noise
  if (eyeDistance < 0.055 || mouthWidth < 0.03 || faceHeight < 0.11) {
    return {
      status: 'LOW_CONFIDENCE',
      isValidForPose: false,
      confidence: 0.3,
      guidance: 'Move closer to your webcam or improve front lighting so facial features can be measured accurately.',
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

  // Anatomical vertical ordering: eyes above nose, nose above mouth (accounts for head roll/tilt cleanly)
  const anatomicalOrderValid = noseTip.y > eyeMidY + 0.008 && mouthMidY > noseTip.y + 0.008;
  const aspectRatio = eyeToMouthSpan / eyeDistance;
  const aspectSane = aspectRatio >= 0.36 && aspectRatio <= 1.85;

  if (!anatomicalOrderValid || !aspectSane) {
    return {
      status: 'PARTIAL_OCCLUSION',
      isValidForPose: false,
      confidence: 0.3,
      guidance: 'Face partially occluded or tracking unstable. Remove obstructions and face the camera clearly.',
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

export function averageOrientations(samples: HeadOrientation[]): HeadOrientation {
  if (!samples || samples.length === 0) return { yaw: 0, pitch: 0, roll: 0 };
  const n = samples.length;
  const sum = samples.reduce(
    (acc, s) => ({
      yaw: acc.yaw + s.yaw,
      pitch: acc.pitch + s.pitch,
      roll: acc.roll + s.roll,
    }),
    { yaw: 0, pitch: 0, roll: 0 }
  );
  return {
    yaw: Math.round((sum.yaw / n) * 10) / 10,
    pitch: Math.round((sum.pitch / n) * 10) / 10,
    roll: Math.round((sum.roll / n) * 10) / 10,
  };
}

/**
 * Checks whether the smoothed pose matches the required calibration target strictly
 * relative to the candidate's calibrated neutral baseline, rejecting mixed-axis noise.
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
      // Straight frontal baseline requires balanced natural angles (tight enough to reject head turns, realistic for webcam mounting)
      return Math.abs(current.yaw) <= 13 && Math.abs(current.pitch) <= 13 && Math.abs(current.roll) <= 12;

    case 'TURN_RIGHT': {
      // Must rotate noticeably horizontally relative to baseline while keeping vertical pitch mostly stable
      const axisClear = Math.abs(diffPitch) <= 16;
      if (!axisClear) return false;
      if (detectedSign.yaw === 0) {
        return Math.abs(diffYaw) >= 11;
      }
      return diffYaw * detectedSign.yaw >= 11;
    }

    case 'TURN_LEFT': {
      // Must rotate in the exact opposite horizontal direction from TURN_RIGHT
      const axisClear = Math.abs(diffPitch) <= 16;
      if (!axisClear) return false;
      if (detectedSign.yaw === 0) {
        return Math.abs(diffYaw) >= 11;
      }
      return diffYaw * -detectedSign.yaw >= 11;
    }

    case 'LOOK_UP': {
      const axisClear = Math.abs(diffYaw) <= 16;
      if (!axisClear) return false;
      if (detectedSign.pitch === 0) {
        return Math.abs(diffPitch) >= 8.5;
      }
      return diffPitch * detectedSign.pitch >= 8.5;
    }

    case 'LOOK_DOWN': {
      // Must tilt vertically opposite to LOOK_UP
      const axisClear = Math.abs(diffYaw) <= 16;
      if (!axisClear) return false;
      if (detectedSign.pitch === 0) {
        return Math.abs(diffPitch) >= 8.5;
      }
      return diffPitch * -detectedSign.pitch >= 8.5;
    }

    case 'RETURN_CENTER':
      return Math.abs(diffYaw) <= 9 && Math.abs(diffPitch) <= 9 && Math.abs(diffRoll) <= 10;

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
  const enter = params.enterThresholdDeg ?? 24;
  const exit = params.exitThresholdDeg ?? 16;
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
