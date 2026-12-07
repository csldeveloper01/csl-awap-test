import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateLandmarkQuality,
  PoseSmoother,
  averageOrientations,
  checkPoseMatch,
  evaluateSustainedHeadDeviation,
} from '../facePoseEngine.ts';

function buildFullFaceLandmarks(overrides = {}) {
  const pts = Array.from({ length: 468 }, () => ({
    x: 0.5,
    y: 0.5,
    z: 0,
    visibility: 0.99,
    presence: 0.99,
  }));

  // Standard centered upright face landmarks (MediaPipe indices)
  pts[10] = { x: 0.5, y: 0.18, z: 0, visibility: 0.99, presence: 0.99 };   // forehead
  pts[33] = { x: 0.38, y: 0.40, z: 0, visibility: 0.99, presence: 0.99 };  // left eye outer
  pts[133] = { x: 0.44, y: 0.40, z: 0, visibility: 0.99, presence: 0.99 }; // left eye inner
  pts[362] = { x: 0.56, y: 0.40, z: 0, visibility: 0.99, presence: 0.99 }; // right eye inner
  pts[263] = { x: 0.62, y: 0.40, z: 0, visibility: 0.99, presence: 0.99 }; // right eye outer
  pts[1] = { x: 0.50, y: 0.52, z: -0.04, visibility: 0.99, presence: 0.99 }; // nose tip
  pts[61] = { x: 0.43, y: 0.64, z: 0, visibility: 0.99, presence: 0.99 };  // mouth left
  pts[291] = { x: 0.57, y: 0.64, z: 0, visibility: 0.99, presence: 0.99 }; // mouth right
  pts[13] = { x: 0.50, y: 0.63, z: 0, visibility: 0.99, presence: 0.99 };  // upper lip
  pts[14] = { x: 0.50, y: 0.66, z: 0, visibility: 0.99, presence: 0.99 };  // lower lip
  pts[152] = { x: 0.50, y: 0.78, z: 0, visibility: 0.99, presence: 0.99 }; // chin

  for (const [idx, val] of Object.entries(overrides)) {
    pts[Number(idx)] = val;
  }
  return pts;
}

test('evaluateLandmarkQuality accepts well-framed frontal face with visible eyes, nose, mouth', () => {
  const landmarks = buildFullFaceLandmarks();
  const q = evaluateLandmarkQuality(landmarks, 1);

  assert.equal(q.status, 'VALID');
  assert.equal(q.isValidForPose, true);
  assert.ok(q.confidence >= 0.7);
  assert.deepEqual(q.essentialLandmarks, {
    leftEye: true,
    rightEye: true,
    nose: true,
    mouth: true,
  });
});

test('evaluateLandmarkQuality rejects forehead-only view and refuses to compute pose', () => {
  // Forehead high in view, eyes low near bottom edge, mouth & chin pushed past bottom frame
  const landmarks = buildFullFaceLandmarks({
    10: { x: 0.5, y: 0.42, z: 0, visibility: 0.95, presence: 0.95 },
    33: { x: 0.38, y: 0.76, z: 0, visibility: 0.9, presence: 0.9 },
    133: { x: 0.44, y: 0.76, z: 0, visibility: 0.9, presence: 0.9 },
    362: { x: 0.56, y: 0.76, z: 0, visibility: 0.9, presence: 0.9 },
    263: { x: 0.62, y: 0.76, z: 0, visibility: 0.9, presence: 0.9 },
    1: { x: 0.50, y: 0.88, z: 0, visibility: 0.5, presence: 0.5 },
    13: { x: 0.50, y: 0.985, z: 0, visibility: 0.2, presence: 0.2 },
    14: { x: 0.50, y: 1.02, z: 0, visibility: 0.1, presence: 0.1 },
    152: { x: 0.50, y: 1.12, z: 0, visibility: 0.1, presence: 0.1 },
  });

  const q = evaluateLandmarkQuality(landmarks, 1);
  assert.equal(q.status, 'FOREHEAD_ONLY');
  assert.equal(q.isValidForPose, false);
  assert.match(q.guidance, /forehead|eyes, nose, and mouth/i);
});

test('evaluateLandmarkQuality rejects out-of-frame edges and anatomical occlusion hallucinations', () => {
  const edgeClipped = buildFullFaceLandmarks({
    33: { x: 0.01, y: 0.4, z: 0, visibility: 0.99, presence: 0.99 },
  });
  const qEdge = evaluateLandmarkQuality(edgeClipped, 1);
  assert.equal(qEdge.status, 'OUT_OF_FRAME');
  assert.equal(qEdge.isValidForPose, false);

  // Collapsed anatomical order (nose below mouth)
  const corrupted = buildFullFaceLandmarks({
    1: { x: 0.50, y: 0.68, z: 0, visibility: 0.99, presence: 0.99 },
    13: { x: 0.50, y: 0.52, z: 0, visibility: 0.99, presence: 0.99 },
    14: { x: 0.50, y: 0.54, z: 0, visibility: 0.99, presence: 0.99 },
  });
  const qOcc = evaluateLandmarkQuality(corrupted, 1);
  assert.equal(qOcc.status, 'PARTIAL_OCCLUSION');
  assert.equal(qOcc.isValidForPose, false);
});

test('PoseSmoother dampens 1-frame spike and averageOrientations establishes stable baseline', () => {
  const smoother = new PoseSmoother(0.32, 16, 6);
  smoother.update({ yaw: 2, pitch: -1, roll: 0 });
  smoother.update({ yaw: 3, pitch: 0, roll: 0 });
  // Single transient outlier spike should be clamped rather than jumping straight to +40
  const spike = smoother.update({ yaw: 40, pitch: 0, roll: 0 });
  assert.ok(spike.smoothed.yaw < 12, `Expected clamped smoothed yaw < 12, got ${spike.smoothed.yaw}`);

  const baseline = averageOrientations([
    { yaw: 2, pitch: -2, roll: 1 },
    { yaw: 4, pitch: 0, roll: -1 },
    { yaw: 3, pitch: -1, roll: 0 },
  ]);
  assert.deepEqual(baseline, { yaw: 3, pitch: -1, roll: 0 });
});

test('checkPoseMatch and evaluateSustainedHeadDeviation validate calibration steps & prevent false deviation when invalid', () => {
  const baseline = { yaw: 2, pitch: -1, roll: 0 };

  assert.equal(checkPoseMatch('LOOK_STRAIGHT', baseline, baseline), true);
  assert.equal(checkPoseMatch('LOOK_STRAIGHT', { yaw: 22, pitch: 0, roll: 0 }, baseline), false);

  assert.equal(
    checkPoseMatch('TURN_RIGHT', { yaw: 16, pitch: 0, roll: 0 }, baseline, { yaw: 1, pitch: 1 }),
    true
  );
  // Mixed pitch turn shouldn't satisfy horizontal turn
  assert.equal(
    checkPoseMatch('TURN_RIGHT', { yaw: 16, pitch: 25, roll: 0 }, baseline, { yaw: 1, pitch: 1 }),
    false
  );
  // Opposite turn satisfies TURN_LEFT
  assert.equal(
    checkPoseMatch('TURN_LEFT', { yaw: -14, pitch: 0, roll: 0 }, baseline, { yaw: 1, pitch: 1 }),
    true
  );

  // Small natural jitter stays below threshold
  assert.deepEqual(
    evaluateSustainedHeadDeviation({
      poseValid: true,
      orientation: { yaw: 6, pitch: 2, roll: 0 },
      baseline,
      wasDeviated: false,
    }),
    { deviated: false, diffYaw: 4, diffPitch: 3 }
  );

  // Large invalid frame (e.g. forehead crop) NEVER emits false head deviation
  assert.deepEqual(
    evaluateSustainedHeadDeviation({
      poseValid: false,
      orientation: { yaw: 45, pitch: 30, roll: 0 },
      baseline,
      wasDeviated: false,
    }),
    { deviated: false, diffYaw: 0, diffPitch: 0 }
  );

  // Genuine sustained head turn triggers deviation cleanly
  const turned = evaluateSustainedHeadDeviation({
    poseValid: true,
    orientation: { yaw: 30, pitch: 0, roll: 0 },
    baseline,
    wasDeviated: false,
  });
  assert.equal(turned.deviated, true);
  assert.equal(turned.diffYaw, 28);
});
