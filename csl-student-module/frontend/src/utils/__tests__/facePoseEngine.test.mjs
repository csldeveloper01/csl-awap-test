import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateLandmarkQuality,
  PoseSmoother,
  averageOrientations,
  computeRobustBaseline,
  checkPoseMatch,
  evaluateSustainedHeadDeviation,
} from '../facePoseEngine.ts';

function buildFullFaceLandmarks(overrides = {}, scale = 1, offsetX = 0, offsetY = 0, visibility = 0.99) {
  const pts = Array.from({ length: 468 }, () => ({
    x: 0.5 + offsetX,
    y: 0.5 + offsetY,
    z: 0,
    visibility,
    presence: visibility,
  }));

  const p = (x, y, z = 0, vis = visibility) => ({
    x: 0.5 + offsetX + (x - 0.5) * scale,
    y: 0.5 + offsetY + (y - 0.5) * scale,
    z,
    visibility: vis,
    presence: vis,
  });

  pts[10] = p(0.5, 0.18);
  pts[33] = p(0.38, 0.40);
  pts[133] = p(0.44, 0.40);
  pts[362] = p(0.56, 0.40);
  pts[263] = p(0.62, 0.40);
  pts[1] = p(0.50, 0.52, -0.04);
  pts[61] = p(0.43, 0.64);
  pts[291] = p(0.57, 0.64);
  pts[13] = p(0.50, 0.63);
  pts[14] = p(0.50, 0.66);
  pts[152] = p(0.50, 0.78);

  for (const [idx, val] of Object.entries(overrides)) {
    pts[Number(idx)] = val;
  }
  return pts;
}

test('evaluateLandmarkQuality accepts normal laptop distance, glasses/mild lighting, and slightly off-centre seating', () => {
  // Normal laptop distance (slightly smaller scale ~0.48 -> eyeDistance ~0.115, scale ~0.22 -> ~0.053)
  const laptopDist = buildFullFaceLandmarks({}, 0.22, 0.14, 0.05, 0.85);
  assert.equal(evaluateLandmarkQuality(laptopDist, 1).status, 'VALID');

  // Glasses + mild dim lighting (eye landmark visibility ~0.30, well above 0.20 floor)
  const glassesDim = buildFullFaceLandmarks(
    {
      33: { x: 0.38, y: 0.40, z: 0, visibility: 0.31, presence: 0.34 },
      263: { x: 0.62, y: 0.40, z: 0, visibility: 0.29, presence: 0.32 },
    },
    0.85,
    -0.18,
    0.04,
    0.72
  );
  assert.equal(evaluateLandmarkQuality(glassesDim, 1).status, 'VALID');

  // Slightly off-centre near frame margin (0.015..0.985 safe interior)
  const offCentre = buildFullFaceLandmarks({}, 0.6, 0.28, 0.02, 0.9);
  const qOff = evaluateLandmarkQuality(offCentre, 1);
  assert.equal(qOff.status, 'VALID');
  assert.equal(qOff.isValidForPose, true);
});

test('evaluateLandmarkQuality still rejects forehead-only view and severe edge/occlusion crops', () => {
  const foreheadOnly = buildFullFaceLandmarks({
    10: { x: 0.5, y: 0.42, z: 0, visibility: 0.95, presence: 0.95 },
    33: { x: 0.38, y: 0.76, z: 0, visibility: 0.9, presence: 0.9 },
    133: { x: 0.44, y: 0.76, z: 0, visibility: 0.9, presence: 0.9 },
    362: { x: 0.56, y: 0.76, z: 0, visibility: 0.9, presence: 0.9 },
    263: { x: 0.62, y: 0.76, z: 0, visibility: 0.9, presence: 0.9 },
    1: { x: 0.50, y: 0.88, z: 0, visibility: 0.5, presence: 0.5 },
    13: { x: 0.50, y: 0.992, z: 0, visibility: 0.2, presence: 0.2 },
    14: { x: 0.50, y: 1.03, z: 0, visibility: 0.1, presence: 0.1 },
    152: { x: 0.50, y: 1.12, z: 0, visibility: 0.1, presence: 0.1 },
  });

  const q = evaluateLandmarkQuality(foreheadOnly, 1);
  assert.equal(q.status, 'FOREHEAD_ONLY');
  assert.equal(q.isValidForPose, false);
  assert.match(q.guidance, /full face visible/i);

  const edgeClipped = buildFullFaceLandmarks({
    33: { x: 0.002, y: 0.4, z: 0, visibility: 0.99, presence: 0.99 },
  });
  assert.equal(evaluateLandmarkQuality(edgeClipped, 1).status, 'OUT_OF_FRAME');

  const corrupted = buildFullFaceLandmarks({
    1: { x: 0.50, y: 0.68, z: 0, visibility: 0.99, presence: 0.99 },
    13: { x: 0.50, y: 0.52, z: 0, visibility: 0.99, presence: 0.99 },
    14: { x: 0.50, y: 0.54, z: 0, visibility: 0.99, presence: 0.99 },
  });
  assert.equal(evaluateLandmarkQuality(corrupted, 1).status, 'PARTIAL_OCCLUSION');
});

test('computeRobustBaseline resists outlier blink spikes and establishes neutral pose', () => {
  const smoother = new PoseSmoother(0.32, 16, 6);
  smoother.update({ yaw: 2, pitch: -1, roll: 0 });
  smoother.update({ yaw: 3, pitch: 0, roll: 0 });
  const spike = smoother.update({ yaw: 40, pitch: 0, roll: 0 });
  assert.ok(spike.smoothed.yaw < 12, `Expected clamped smoothed yaw < 12, got ${spike.smoothed.yaw}`);

  // Samples containing two sudden outlier frames should still yield ~3, -15, 0 neutral baseline
  const robust = computeRobustBaseline([
    { yaw: 2, pitch: -15, roll: 0 },
    { yaw: 3, pitch: -14, roll: 1 },
    { yaw: 4, pitch: -16, roll: -1 },
    { yaw: 3, pitch: -15, roll: 0 },
    { yaw: 18, pitch: -3, roll: 9 }, // outlier spike
    { yaw: -12, pitch: -28, roll: -8 }, // outlier spike
  ]);
  assert.equal(robust.yaw, 3);
  assert.equal(robust.pitch, -15);
  assert.equal(robust.roll, 0);

  // Backwards-compatible averageOrientations delegates identically
  assert.deepEqual(
    averageOrientations([
      { yaw: 2, pitch: -2, roll: 1 },
      { yaw: 4, pitch: 0, roll: -1 },
      { yaw: 3, pitch: -1, roll: 0 },
    ]),
    { yaw: 3, pitch: -1, roll: 0 }
  );
});

test('calibration tolerates tilted laptop camera & off-centre baseline while monitoring stays baseline-relative', () => {
  // Student sits naturally with laptop webcam tilted up (-16 deg pitch) and slightly off-centre (+15 deg yaw)
  const laptopBaseline = { yaw: 15, pitch: -16, roll: 2 };

  // Calibration neutral step comfortably accepts natural laptop posture (would have failed 13 deg cap)
  assert.equal(checkPoseMatch('LOOK_STRAIGHT', laptopBaseline, laptopBaseline), true);
  // Calibration still rejects looking far away during baseline step
  assert.equal(checkPoseMatch('LOOK_STRAIGHT', { yaw: 38, pitch: -16, roll: 0 }, laptopBaseline), false);

  // Comfortable gentle turns & tilts match cleanly relative to laptopBaseline
  assert.equal(
    checkPoseMatch('TURN_RIGHT', { yaw: 24, pitch: -14, roll: 2 }, laptopBaseline, { yaw: 1, pitch: 1 }),
    true
  );
  assert.equal(
    checkPoseMatch('TURN_LEFT', { yaw: 6, pitch: -15, roll: 1 }, laptopBaseline, { yaw: 1, pitch: 1 }),
    true
  );
  assert.equal(
    checkPoseMatch('LOOK_UP', { yaw: 15, pitch: -9, roll: 2 }, laptopBaseline, { yaw: 1, pitch: 1 }),
    true
  );
  assert.equal(
    checkPoseMatch('LOOK_DOWN', { yaw: 16, pitch: -23, roll: 2 }, laptopBaseline, { yaw: 1, pitch: 1 }),
    true
  );
  assert.equal(
    checkPoseMatch('RETURN_CENTER', { yaw: 19, pitch: -13, roll: 3 }, laptopBaseline),
    true
  );

  // During exam: sitting naturally at calibrated laptopBaseline + small movements stays clean (no false alarm!)
  assert.deepEqual(
    evaluateSustainedHeadDeviation({
      poseValid: true,
      orientation: { yaw: 20, pitch: -12, roll: 1 },
      baseline: laptopBaseline,
      wasDeviated: false,
    }),
    { deviated: false, diffYaw: 5, diffPitch: 4 }
  );

  // Substantial rotation away from personal baseline (yaw 42 => diff +27 deg) triggers deviation reliably
  const turned = evaluateSustainedHeadDeviation({
    poseValid: true,
    orientation: { yaw: 42, pitch: -16, roll: 0 },
    baseline: laptopBaseline,
    wasDeviated: false,
  });
  assert.equal(turned.deviated, true);
  assert.equal(turned.diffYaw, 27);

  // Invalid/forehead frames never emit fake head deviation
  assert.equal(
    evaluateSustainedHeadDeviation({
      poseValid: false,
      orientation: { yaw: 50, pitch: 35, roll: 0 },
      baseline: laptopBaseline,
      wasDeviated: false,
    }).deviated,
    false
  );
});
