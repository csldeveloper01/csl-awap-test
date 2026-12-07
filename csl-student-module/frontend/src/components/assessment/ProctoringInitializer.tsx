import React, { useState, useEffect, useRef } from 'react';
import {
  getFaceLandmarker,
  processVideoFrame,
  checkPoseMatch,
  PoseSmoother,
  computeRobustBaseline,
  CALIBRATION_THRESHOLDS,
  CALIBRATION_SEQUENCE,
  type HeadOrientation,
  type FaceQualityStatus,
} from '../../utils/faceLandmarker';
import {
  initProctoringSession,
  updateProctoringCameraStatus,
  submitProctoringCalibration,
  updateProctoringScreenShareStatus,
  uploadProctoringEvidence,
  type ProctoringSessionResponse,
} from '../../api/assessment';
import {
  acquireCameraAndMicrophoneStream,
  cleanupAllProctoringResources,
  getOrInitProctoringSession,
  hasLiveVideoTrack,
  setScreenSharePickerActive,
  stopMediaStream,
} from '../../utils/proctoringStreamStore';
import {
  CheckIcon,
  IntegrityIcon,
  OverviewIcon,
} from '../common/Icons';

export interface ProctoringInitializerProps {
  attemptId: string;
  onSuccess: (session: ProctoringSessionResponse, cameraStream: MediaStream | null, screenStream: MediaStream) => void;
  onCancel?: () => void;
  bypassGranted?: boolean;
}

type StepStatus = 'PENDING' | 'INITIALIZING' | 'SUCCESS' | 'FAILED';

export const ProctoringInitializer: React.FC<ProctoringInitializerProps> = ({
  attemptId,
  onSuccess,
  onCancel,
  bypassGranted = false,
}) => {
  // Step statuses
  const [cameraStatus, setCameraStatus] = useState<StepStatus>('PENDING');
  const [faceEngineStatus, setFaceEngineStatus] = useState<StepStatus>('PENDING');
  const [calibrationStatus, setCalibrationStatus] = useState<StepStatus>('PENDING');
  const [screenShareStatus, setScreenShareStatus] = useState<StepStatus>('PENDING');
  const [browserCheckStatus, setBrowserCheckStatus] = useState<StepStatus>('PENDING');
  const [sessionInitStatus, setSessionInitStatus] = useState<StepStatus>('PENDING');

  // Error messages
  const [cameraError, setCameraError] = useState<string>('');
  const [faceEngineError, setFaceEngineError] = useState<string>('');
  const [calibrationError, setCalibrationError] = useState<string>('');
  const [screenShareError, setScreenShareError] = useState<string>('');
  const [sessionError, setSessionError] = useState<string>('');

  // Streams
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [hasAudioTrack, setHasAudioTrack] = useState<boolean>(false);
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null);

  // Calibration state
  const [calibStepIndex, setCalibStepIndex] = useState<number>(0);
  const [calibProgress, setCalibProgress] = useState<number>(0);
  const [liveOrientation, setLiveOrientation] = useState<HeadOrientation>({ yaw: 0, pitch: 0, roll: 0 });
  const [liveFaceCount, setLiveFaceCount] = useState<number>(0);
  const [liveFaceStatus, setLiveFaceStatus] = useState<FaceQualityStatus>('NO_FACE');
  const [devDiagnostics, setDevDiagnostics] = useState<{
    faceDetected: boolean;
    landmarkCount: number;
    confidence: number;
    regions: { leftEye: boolean; rightEye: boolean; nose: boolean; mouth: boolean };
    rawOrientation: HeadOrientation;
    baselineOrientation: HeadOrientation;
    samplesCollected: number;
    samplesRequired: number;
    stabilitySpreadDeg: number;
    elapsedSeconds: number;
    blockedReason: string;
    matrixUsed: boolean;
    videoReadyState: number;
  } | null>(null);

  // Refs for stable stream and calibration baseline persistence across async closures
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const handedOffRef = useRef<boolean>(false);
  const sessionInitInFlightRef = useRef<boolean>(false);
  const activeSessionRef = useRef<ProctoringSessionResponse | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const calibResultsRef = useRef<any[]>([]);
  const baselinePoseRef = useRef<HeadOrientation>({ yaw: 0, pitch: 0, roll: 0 });
  const detectedSignRef = useRef<{ yaw: number; pitch: number }>({ yaw: 0, pitch: 0 });

  // Overall workflow state
  const [activeStage, setActiveStage] = useState<'WELCOME' | 'CALIBRATION' | 'SCREEN_SHARE' | 'READY'>('WELCOME');

  const stopHeldStreams = () => {
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
      } catch {
        // ignore DOM cleanup failure
      }
    }
    stopMediaStream(cameraStreamRef.current);
    stopMediaStream(screenStreamRef.current);
    cameraStreamRef.current = null;
    screenStreamRef.current = null;
    cleanupAllProctoringResources();
  };

  // Attach camera stream to video element
  useEffect(() => {
    if (cameraStream && videoRef.current) {
      videoRef.current.srcObject = cameraStream;
      videoRef.current.play().catch(console.warn);
    }
  }, [cameraStream, activeStage]);

  // Stop streams if unmounted without handing off to the live exam room
  useEffect(() => {
    return () => {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      if (!handedOffRef.current) {
        stopHeldStreams();
      }
    };
  }, []);

  const handleCancelClick = () => {
    stopHeldStreams();
    onCancel?.();
  };

  const handleBypassToScreenShare = () => {
    setCameraStatus('SUCCESS');
    setFaceEngineStatus('SUCCESS');
    setCalibrationStatus('SUCCESS');
    setActiveStage('SCREEN_SHARE');
  };

  // Step 1: Start Camera & Microphone Hardware (single combined permission request)
  const handleStartCamera = async () => {
    if (cameraStatus === 'INITIALIZING') return;
    if (bypassGranted) {
      handleBypassToScreenShare();
      return;
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    setCameraStatus('INITIALIZING');
    setCameraError('');
    try {
      const existingCam = cameraStreamRef.current;
      let stream: MediaStream;
      let audioOk = false;
      if (hasLiveVideoTrack(existingCam) && existingCam) {
        stream = existingCam;
        audioOk = existingCam.getAudioTracks().some((t) => t.readyState === 'live');
      } else {
        const acquired = await acquireCameraAndMicrophoneStream();
        stream = acquired.stream;
        audioOk = acquired.hasAudio;
      }

      cameraStreamRef.current = stream;
      setCameraStream(stream);
      setHasAudioTrack(audioOk);
      setCameraStatus('SUCCESS');

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.onloadedmetadata = () => {
          videoRef.current?.play().catch(console.warn);
        };
      }

      // Listen for camera disconnection / track ended (ignored once handed off)
      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          if (handedOffRef.current) return;
          setCameraStatus('FAILED');
          setCameraError('Camera stream was unexpectedly disconnected or permission was revoked.');
        };
      }
      const audioTrack = stream.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.onended = () => {
          if (handedOffRef.current) return;
          setHasAudioTrack(false);
        };
      }

      // Automatically initialize Face Detection Engine
      await handleInitFaceEngine(stream);
    } catch (err: any) {
      console.error('Camera/microphone initialization error:', err);
      setCameraStatus('FAILED');
      let msg = 'Camera/microphone permission was denied or hardware is unavailable.';
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        msg = 'Camera/microphone access was blocked. Please allow webcam and microphone permissions in the browser address bar.';
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        msg = 'No compatible webcam device was detected on your computer.';
      } else if (err.name === 'NotReadableError') {
        msg = 'Webcam or microphone is currently occupied by another application (e.g., Zoom, Teams).';
      }
      setCameraError(msg);
    }
  };

  // Step 2: Initialize MediaPipe Face Landmarker Engine
  const handleInitFaceEngine = async (_stream: MediaStream) => {
    setFaceEngineStatus('INITIALIZING');
    setFaceEngineError('');
    try {
      const landmarker = await getFaceLandmarker();
      setFaceEngineStatus('SUCCESS');

      if (bypassGranted) {
        setCalibrationStatus('SUCCESS');
        setActiveStage('SCREEN_SHARE');
      } else {
        setActiveStage('CALIBRATION');
        startCalibrationLoop(landmarker);
      }
    } catch (err: any) {
      console.error('Face landmarker engine load error:', err);
      setFaceEngineStatus('FAILED');
      setFaceEngineError('Failed to initialize local facial detection engine. Please check internet connection.');
    }
  };

  // Step 3: Run Guided 6-Pose Head Calibration with practical tolerances & robust baseline sampling
  const startCalibrationLoop = (landmarker: any) => {
    setCalibrationStatus('INITIALIZING');
    setCalibrationError('');
    let currentStepIdx = 0;
    let holdCount = 0;
    let transientMissCount = 0;
    let invalidStreakCount = 0;
    let unsteadyStreakCount = 0;
    let lastGuidanceShown = '';
    let lastGuidanceAt = 0;
    const loopStartedAtMs = Date.now();
    const baselineRequiredSamples = 14;
    const poseHoldFrames = 10;
    const maxTransientMisses = 8; // absorb blinks, glasses reflections, and brief tracking dips cleanly
    const smoother = new PoseSmoother(0.32, 16, 6);
    const baselineSamples: HeadOrientation[] = [];
    calibResultsRef.current = [];
    baselinePoseRef.current = { yaw: 0, pitch: 0, roll: 0 };
    detectedSignRef.current = { yaw: 0, pitch: 0 };

    const showCalmGuidance = (msg: string) => {
      const nowMs = Date.now();
      if (msg === lastGuidanceShown && nowMs - lastGuidanceAt < 900) return;
      if (lastGuidanceShown && msg !== lastGuidanceShown && nowMs - lastGuidanceAt < 900) return;
      lastGuidanceShown = msg;
      lastGuidanceAt = nowMs;
      setCalibrationError(msg);
    };

    const clearCalmGuidance = () => {
      if (lastGuidanceShown) {
        lastGuidanceShown = '';
        setCalibrationError('');
      }
    };

    const loop = () => {
      try {
        if (videoRef.current && videoRef.current.readyState >= 2) {
          const now = performance.now();
          const detection = processVideoFrame(landmarker, videoRef.current, now);
          const currentTarget = CALIBRATION_SEQUENCE[currentStepIdx]?.step;
          const targetRequiredFrames =
            currentTarget === 'LOOK_STRAIGHT' ? baselineRequiredSamples : poseHoldFrames;

          setLiveFaceCount(detection.faceCount);
          setLiveFaceStatus(detection.faceStatus);

          if (import.meta.env.DEV) {
            setDevDiagnostics({
              faceDetected: detection.faceCount > 0,
              landmarkCount: detection.diagnostics?.landmarkCount ?? 0,
              confidence: detection.confidence,
              regions: detection.essentialLandmarks || {
                leftEye: false,
                rightEye: false,
                nose: false,
                mouth: false,
              },
              rawOrientation: detection.orientation,
              baselineOrientation: baselinePoseRef.current,
              samplesCollected: holdCount,
              samplesRequired: targetRequiredFrames,
              stabilitySpreadDeg: 0,
              elapsedSeconds: Number(((Date.now() - loopStartedAtMs) / 1000).toFixed(1)),
              blockedReason: detection.poseValid
                ? 'EVALUATING_POSE'
                : `${detection.faceStatus} (ready=${detection.diagnostics?.videoReadyState ?? -1}, eyeDist=${detection.diagnostics?.eyeDistance ?? 0})`,
              matrixUsed: Boolean(detection.diagnostics?.matrixUsed),
              videoReadyState: detection.diagnostics?.videoReadyState ?? 0,
            });
          }

          if (!detection.poseValid) {
            setLiveOrientation(smoother.getCurrent());

            if (
              detection.faceStatus === 'FOREHEAD_ONLY' ||
              detection.faceStatus === 'PARTIAL_OCCLUSION' ||
              detection.faceStatus === 'OUT_OF_FRAME' ||
              detection.faceStatus === 'MULTIPLE_FACES'
            ) {
              // Reject invalid frames from contributing samples, while smoothing 1-2 frame flicker cleanly
              transientMissCount = 0;
              invalidStreakCount += 1;
              if (invalidStreakCount >= 3 || detection.faceStatus === 'MULTIPLE_FACES') {
                holdCount = Math.max(0, holdCount - 1);
                if (invalidStreakCount >= 12 && currentStepIdx === 0) {
                  baselineSamples.length = 0;
                  holdCount = 0;
                }
                setCalibProgress(Math.min(100, Math.round((holdCount / targetRequiredFrames) * 100)));
                showCalmGuidance(detection.guidance || 'Keep your full face visible inside the camera frame.');
              }
            } else {
              // Temporary tracking loss / lighting dip: tolerate up to maxTransientMisses without losing progress
              invalidStreakCount = 0;
              transientMissCount += 1;
              if (transientMissCount > maxTransientMisses) {
                holdCount = Math.max(0, holdCount - 1);
                if (transientMissCount > maxTransientMisses + 10 && currentStepIdx === 0) {
                  baselineSamples.length = 0;
                  holdCount = 0;
                }
                setCalibProgress(Math.min(100, Math.round((holdCount / targetRequiredFrames) * 100)));
                showCalmGuidance(detection.guidance || 'Keep your face visible in front of the camera.');
              }
            }
          } else {
            transientMissCount = 0;
            invalidStreakCount = 0;
            const { smoothed, maxSpreadDeg } = smoother.update(detection.orientation);
            setLiveOrientation(smoothed);

            if (currentTarget) {
              const matches = checkPoseMatch(
                currentTarget,
                smoothed,
                baselinePoseRef.current,
                detectedSignRef.current
              );

              // Neutral baseline permits minor natural movement/blinking without rejecting candidates
              const baselineStable =
                currentTarget !== 'LOOK_STRAIGHT' ||
                maxSpreadDeg <= CALIBRATION_THRESHOLDS.maxBaselineSpreadDeg;

              if (import.meta.env.DEV) {
                const blockedReason = matches && baselineStable
                  ? 'NONE (COLLECTING)'
                  : !matches
                    ? `POSE_MISMATCH (${currentTarget}: yaw=${smoothed.yaw}, pitch=${smoothed.pitch}, roll=${smoothed.roll})`
                    : `SPREAD_EXCEEDED (${maxSpreadDeg} > ${CALIBRATION_THRESHOLDS.maxBaselineSpreadDeg})`;
                setDevDiagnostics({
                  faceDetected: true,
                  landmarkCount: detection.diagnostics?.landmarkCount ?? 0,
                  confidence: detection.confidence,
                  regions: detection.essentialLandmarks || {
                    leftEye: false,
                    rightEye: false,
                    nose: false,
                    mouth: false,
                  },
                  rawOrientation: detection.orientation,
                  baselineOrientation: baselinePoseRef.current,
                  samplesCollected: holdCount,
                  samplesRequired: targetRequiredFrames,
                  stabilitySpreadDeg: maxSpreadDeg,
                  elapsedSeconds: Number(((Date.now() - loopStartedAtMs) / 1000).toFixed(1)),
                  blockedReason,
                  matrixUsed: Boolean(detection.diagnostics?.matrixUsed),
                  videoReadyState: detection.diagnostics?.videoReadyState ?? 0,
                });
              }

              if (matches && baselineStable) {
                unsteadyStreakCount = 0;
                clearCalmGuidance();
                holdCount += 1;
                if (currentTarget === 'LOOK_STRAIGHT') {
                  baselineSamples.push(smoothed);
                }
                const pct = Math.min(100, Math.round((holdCount / targetRequiredFrames) * 100));
                setCalibProgress(pct);

                if (holdCount >= targetRequiredFrames) {
                  const poseForRecord =
                    currentTarget === 'LOOK_STRAIGHT' && baselineSamples.length > 0
                      ? computeRobustBaseline(baselineSamples)
                      : smoothed;

                  if (currentTarget === 'LOOK_STRAIGHT') {
                    baselinePoseRef.current = poseForRecord;
                  } else if (currentTarget === 'TURN_RIGHT') {
                    const diffY = poseForRecord.yaw - baselinePoseRef.current.yaw;
                    detectedSignRef.current.yaw = diffY >= 0 ? 1 : -1;
                  } else if (currentTarget === 'LOOK_UP') {
                    const diffP = poseForRecord.pitch - baselinePoseRef.current.pitch;
                    detectedSignRef.current.pitch = diffP >= 0 ? 1 : -1;
                  }

                  const stepRecord = {
                    pose: currentTarget,
                    passed: true,
                    yaw: poseForRecord.yaw,
                    pitch: poseForRecord.pitch,
                    confidence: detection.confidence,
                    timestamp: Date.now(),
                  };
                  calibResultsRef.current.push(stepRecord);

                  currentStepIdx += 1;
                  setCalibStepIndex(currentStepIdx);
                  holdCount = 0;
                  setCalibProgress(0);

                  if (currentStepIdx >= CALIBRATION_SEQUENCE.length) {
                    setCalibrationStatus('SUCCESS');
                    setActiveStage('SCREEN_SHARE');
                    return; // Exit calibration animation loop cleanly
                  }
                }
              } else {
                // Hold progress smoothly on brief jitter/natural adjustments instead of resetting baseline
                if (currentTarget === 'LOOK_STRAIGHT' && !baselineStable && matches) {
                  unsteadyStreakCount += 1;
                  if (unsteadyStreakCount >= 8) {
                    showCalmGuidance('Look naturally toward your screen to finish baseline sampling.');
                  }
                } else {
                  unsteadyStreakCount = 0;
                  holdCount = Math.max(0, holdCount - 1);
                  setCalibProgress(Math.min(100, Math.round((holdCount / targetRequiredFrames) * 100)));
                }
              }
            }
          }
        }
      } catch (err: any) {
        setCalibrationError(err?.message || 'Error tracking facial landmarks');
      }

      animFrameRef.current = requestAnimationFrame(loop);
    };

    animFrameRef.current = requestAnimationFrame(loop);
  };

  // Step 4: Request & Initialize Display Capture (Screen Sharing)
  const handleStartScreenShare = async () => {
    setScreenShareStatus('INITIALIZING');
    setScreenShareError('');
    setScreenSharePickerActive(true);
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
        throw new Error('Screen sharing API is not supported in this browser.');
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          displaySurface: 'monitor',
        } as any,
        audio: false,
      });

      const videoTracks = stream.getVideoTracks();
      if (!videoTracks || videoTracks.length === 0 || videoTracks[0].readyState !== 'live') {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('Please select Entire Screen and start screen sharing to continue.');
      }

      const trackSettings = videoTracks[0].getSettings?.();
      if (trackSettings?.displaySurface && trackSettings.displaySurface !== 'monitor') {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('Please select Entire Screen and start screen sharing to continue.');
      }

      screenStreamRef.current = stream;
      setScreenStream(stream);
      setScreenShareStatus('SUCCESS');

      videoTracks[0].onended = () => {
        if (handedOffRef.current) return;
        setScreenShareStatus('FAILED');
        setScreenShareError('Please select Entire Screen and start screen sharing to continue.');
      };

      // Step 5: Browser Integrity checks (Fullscreen & visibility)
      handleCheckBrowserIntegrity(stream);
    } catch (err: any) {
      console.error('Screen sharing permission error:', err);
      setScreenShareStatus('FAILED');
      setScreenShareError(
        err?.name === 'NotAllowedError'
          ? 'Please select Entire Screen and start screen sharing to continue.'
          : err?.message || 'Please select Entire Screen and start screen sharing to continue.'
      );
    } finally {
      setScreenSharePickerActive(false);
    }
  };

  // Step 5 & 6: Browser Checks & Security Session Init
  const handleCheckBrowserIntegrity = async (_scStream: MediaStream) => {
    if (sessionInitInFlightRef.current) return;
    sessionInitInFlightRef.current = true;
    setBrowserCheckStatus('INITIALIZING');
    setSessionError('');
    setScreenShareError('');
    try {
      if (!document.fullscreenEnabled) {
        throw new Error('Your browser does not permit fullscreen mode. Please update or unblock fullscreen.');
      }
      setBrowserCheckStatus('SUCCESS');

      // Step 6: Create or Retrieve Proctoring Session idempotently on Django Backend
      setSessionInitStatus('INITIALIZING');
      const session =
        activeSessionRef.current?.assessment_session === attemptId
          ? activeSessionRef.current
          : await getOrInitProctoringSession(attemptId, initProctoringSession);
      activeSessionRef.current = session;

      // Update hardware statuses accurately (never fabricate camera ACTIVE during bypass without webcam)
      if (!bypassGranted && cameraStreamRef.current) {
        await updateProctoringCameraStatus(session.id, 'ACTIVE');
      }
      await updateProctoringScreenShareStatus(session.id, 'ACTIVE');

      // Submit calibration baseline when real calibration completed
      if (!bypassGranted && calibResultsRef.current.length > 0) {
        const calibPayload = {
          baseline_orientation: baselinePoseRef.current,
          calibration_results: calibResultsRef.current,
          calibration_completed: true,
        };
        await submitProctoringCalibration(session.id, calibPayload);
        activeSessionRef.current = {
          ...session,
          face_calibration_status: 'COMPLETED',
          calibration: calibPayload,
        };
      }

      // Upload initial calibration snapshot frame
      if (!bypassGranted && videoRef.current && videoRef.current.readyState >= 2) {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 320;
          canvas.height = 240;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(videoRef.current, 0, 0, 320, 240);
            const b64 = canvas.toDataURL('image/jpeg', 0.8);
            await uploadProctoringEvidence(session.id, b64, 'CALIBRATION_FRAME', undefined, {
              baseline: baselinePoseRef.current,
            });
          }
        } catch (snapErr) {
          console.warn('Initial snapshot capture non-fatal warning:', snapErr);
        }
      }

      setSessionInitStatus('SUCCESS');
      setActiveStage('READY');
    } catch (err: any) {
      console.error('Session initialization error:', err);
      setSessionInitStatus('FAILED');
      const msg =
        err?.response?.data?.detail ||
        err?.message ||
        'Could not complete Sentinel security handshake with the server. Please retry.';
      setSessionError(msg);
      setScreenShareError(msg);
    } finally {
      sessionInitInFlightRef.current = false;
    }
  };

  // Step 7: Launch Exam cleanly handing over active tracks without stopping
  const handleAuthorizeAndEnter = () => {
    const cam = cameraStreamRef.current || cameraStream;
    const sc = screenStreamRef.current || screenStream;
    if (activeSessionRef.current && sc && (cam || bypassGranted)) {
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
      if (videoRef.current) {
        try {
          videoRef.current.pause();
          videoRef.current.srcObject = null;
        } catch {
          // ignore
        }
      }
      handedOffRef.current = true;
      onSuccess(activeSessionRef.current, cam || null, sc);
    }
  };

  const currentPoseInstruction = CALIBRATION_SEQUENCE[calibStepIndex];

  return (
    <div
      style={{
        maxWidth: '760px',
        width: '100%',
        backgroundColor: '#FFFFFF',
        borderRadius: '20px',
        border: '1px solid #E2E8F0',
        boxShadow: '0 20px 40px -15px rgba(11, 46, 111, 0.12)',
        overflow: 'hidden',
        fontFamily: "'Plus Jakarta Sans', system-ui, sans-serif",
      }}
    >
      {/* Header Banner */}
      <div
        style={{
          padding: '24px 32px',
          background: 'linear-gradient(135deg, #0B2E6F 0%, #1455B8 100%)',
          color: '#FFFFFF',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
            <span
              style={{
                backgroundColor: 'rgba(255, 255, 255, 0.2)',
                color: '#FFFFFF',
                fontSize: '11px',
                fontWeight: 800,
                padding: '2px 8px',
                borderRadius: '4px',
                letterSpacing: '0.05em',
              }}
            >
              CSL SENTINEL
            </span>
            <span style={{ fontSize: '13px', opacity: 0.9 }}>AI-Assisted Examination Integrity System</span>
          </div>
          <h2 style={{ fontSize: '20px', fontWeight: 800, margin: 0 }}>Security Initialization Gate</h2>
        </div>
        <IntegrityIcon size={26} color="#FFFFFF" />
      </div>

      {/* Main Content Area */}
      <div style={{ padding: '32px' }}>
        {/* Persistent hidden video element after calibration so active camera tracks & snapshot evidence remain live */}
        {cameraStream && activeStage !== 'CALIBRATION' && (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            aria-hidden="true"
            style={{
              position: 'fixed',
              width: '1px',
              height: '1px',
              opacity: 0.001,
              pointerEvents: 'none',
              bottom: 0,
              right: 0,
            }}
          />
        )}

        {/* Stage 1: Welcome & Camera Launch */}
        {activeStage === 'WELCOME' && (
          <div>
            <h3 style={{ fontSize: '17px', fontWeight: 700, color: '#0F172A', marginBottom: '8px' }}>
              {bypassGranted ? 'Step 1: Admin Camera Bypass Verified' : 'Step 1: Camera & Microphone Initialization'}
            </h3>
            <p style={{ fontSize: '14px', color: '#64748B', lineHeight: 1.6, marginBottom: '24px' }}>
              {bypassGranted
                ? 'An administrator has granted you a camera calibration waiver for this assessment. Proceed directly to mandatory entire-screen sharing and Sentinel session binding.'
                : 'CSL Sentinel maintains continuous webcam and microphone supervision throughout the assessment. Grant permission once now to complete the 6-pose head calibration and reuse the same live stream into the exam with no second prompt.'}
            </p>

            {(cameraError || faceEngineError) && (
              <div
                style={{
                  padding: '12px 16px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FCA5A5',
                  borderRadius: '10px',
                  color: '#991B1B',
                  fontSize: '13px',
                  marginBottom: '20px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                }}
              >
                <IntegrityIcon size={16} color="#991B1B" />
                <span>{cameraError || faceEngineError}</span>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
              {onCancel && (
                <button
                  type="button"
                  onClick={handleCancelClick}
                  style={{
                    padding: '10px 18px',
                    borderRadius: '8px',
                    border: '1px solid #CBD5E1',
                    backgroundColor: '#FFFFFF',
                    color: '#475569',
                    fontSize: '14px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={handleStartCamera}
                disabled={cameraStatus === 'INITIALIZING' || faceEngineStatus === 'INITIALIZING'}
                style={{
                  padding: '10px 24px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#0B2E6F',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor:
                    cameraStatus === 'INITIALIZING' || faceEngineStatus === 'INITIALIZING'
                      ? 'wait'
                      : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                {bypassGranted
                  ? 'Continue to Screen Share →'
                  : cameraStatus === 'INITIALIZING'
                  ? 'Connecting Webcam...'
                  : faceEngineStatus === 'INITIALIZING'
                  ? 'Loading Face Engine...'
                  : 'Enable Camera & Start Calibration →'}
              </button>
            </div>
          </div>
        )}

        {/* Stage 2: MediaPipe Head Movement Calibration */}
        {activeStage === 'CALIBRATION' && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ fontSize: '17px', fontWeight: 700, color: '#0F172A', margin: 0 }}>
                  Step 2: Head Movement Calibration ({calibStepIndex + 1}/6)
                </h3>
                <p style={{ fontSize: '13px', color: '#64748B', margin: '4px 0 0 0' }}>
                  Guided head movement establishes your baseline posture to eliminate false cheating alerts.
                </p>
              </div>
              <span
                style={{
                  fontSize: '12px',
                  fontWeight: 700,
                  backgroundColor: liveFaceCount === 1 && liveFaceStatus === 'VALID' ? '#DCFCE7' : '#FEF3C7',
                  color: liveFaceCount === 1 && liveFaceStatus === 'VALID' ? '#15803D' : '#B45309',
                  padding: '4px 10px',
                  borderRadius: '999px',
                }}
              >
                {liveFaceCount === 1 && liveFaceStatus === 'VALID'
                  ? 'Face Locked'
                  : liveFaceStatus === 'FOREHEAD_ONLY'
                    ? 'Show Full Face'
                    : liveFaceStatus === 'OUT_OF_FRAME' || liveFaceStatus === 'PARTIAL_OCCLUSION'
                      ? 'Adjust Position'
                      : liveFaceCount === 0
                        ? 'Searching Face...'
                        : 'Multiple Faces!'}
              </span>
            </div>

            {/* Video Preview and Pose Direction Overlay */}
            <div
              style={{
                position: 'relative',
                width: '100%',
                height: '320px',
                backgroundColor: '#0F172A',
                borderRadius: '16px',
                overflow: 'hidden',
                marginBottom: '20px',
                display: 'flex',
                justifyContent: 'center',
                alignItems: 'center',
              }}
            >
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'cover',
                  transform: 'scaleX(-1)', // Mirrored selfie view
                }}
              />

              {/* Oval Face Guide Overlay */}
              <div
                style={{
                  position: 'absolute',
                  width: '190px',
                  height: '240px',
                  borderRadius: '50%',
                  border: `3px dashed ${liveFaceCount === 1 ? '#10B981' : '#F59E0B'}`,
                  boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.45)',
                  pointerEvents: 'none',
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                }}
              />

              {/* Active Pose Directive Badge */}
              {currentPoseInstruction && (
                <div
                  style={{
                    position: 'absolute',
                    bottom: '16px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    backgroundColor: 'rgba(15, 23, 42, 0.9)',
                    backdropFilter: 'blur(6px)',
                    color: '#FFFFFF',
                    padding: '10px 20px',
                    borderRadius: '12px',
                    border: '1px solid rgba(255, 255, 255, 0.15)',
                    textAlign: 'center',
                    maxWidth: '85%',
                  }}
                >
                  <div style={{ fontSize: '15px', fontWeight: 800, marginBottom: '2px' }}>
                    {currentPoseInstruction.icon} {currentPoseInstruction.title}
                  </div>
                  <div style={{ fontSize: '12px', color: '#94A3B8' }}>{currentPoseInstruction.instruction}</div>
                  <div style={{ fontSize: '10px', color: '#38BDF8', marginTop: '4px' }}>
                    Live Pose: Yaw {liveOrientation.yaw.toFixed(1)}° • Pitch {liveOrientation.pitch.toFixed(1)}° • Roll {liveOrientation.roll.toFixed(1)}°
                  </div>
                  {/* Progress Bar for Current Step */}
                  <div
                    style={{
                      marginTop: '8px',
                      width: '100%',
                      height: '5px',
                      backgroundColor: 'rgba(255, 255, 255, 0.2)',
                      borderRadius: '3px',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        width: `${calibProgress}%`,
                        backgroundColor: '#10B981',
                        transition: 'width 0.1s linear',
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Pose Steps Tracker */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '8px' }}>
              {CALIBRATION_SEQUENCE.map((p, idx) => {
                const isPassed = idx < calibStepIndex;
                const isCurrent = idx === calibStepIndex;
                return (
                  <div
                    key={p.step}
                    style={{
                      padding: '8px 4px',
                      borderRadius: '8px',
                      backgroundColor: isPassed ? '#DCFCE7' : isCurrent ? '#EFF6FF' : '#F1F5F9',
                      border: `1px solid ${isPassed ? '#86EFAC' : isCurrent ? '#3B82F6' : '#E2E8F0'}`,
                      textAlign: 'center',
                      fontSize: '11px',
                      fontWeight: 700,
                      color: isPassed ? '#166534' : isCurrent ? '#1D4ED8' : '#64748B',
                    }}
                  >
                    <div>{isPassed ? '✓' : p.icon}</div>
                    <div style={{ marginTop: '2px', fontSize: '10px' }}>{p.step.replace('LOOK_', '').replace('TURN_', '')}</div>
                  </div>
                );
              })}
            </div>

            {(faceEngineError || calibrationError) && (
              <div
                style={{
                  marginTop: '12px',
                  padding: '10px 14px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FCA5A5',
                  color: '#DC2626',
                  borderRadius: '8px',
                  fontSize: '12px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <IntegrityIcon size={14} color="#DC2626" />
                <span>{faceEngineError || calibrationError}</span>
              </div>
            )}

            {import.meta.env.DEV && devDiagnostics && (
              <div
                data-testid="calibration-dev-diagnostics"
                style={{
                  marginTop: '12px',
                  padding: '10px 12px',
                  backgroundColor: '#0F172A',
                  color: '#E2E8F0',
                  borderRadius: '8px',
                  fontSize: '11px',
                  fontFamily: 'monospace',
                  lineHeight: 1.5,
                }}
              >
                <div><strong>[DEV CALIBRATION DIAGNOSTICS]</strong> Elapsed: {devDiagnostics.elapsedSeconds}s | Video readyState: {devDiagnostics.videoReadyState} | Matrix: {devDiagnostics.matrixUsed ? '4x4' : 'landmark-fallback'}</div>
                <div>Face: {String(devDiagnostics.faceDetected)} | Landmarks: {devDiagnostics.landmarkCount} | Conf: {devDiagnostics.confidence} | Regions(E/E/N/M): {Number(devDiagnostics.regions.leftEye)}/{Number(devDiagnostics.regions.rightEye)}/{Number(devDiagnostics.regions.nose)}/{Number(devDiagnostics.regions.mouth)}</div>
                <div>Raw Y/P/R: {devDiagnostics.rawOrientation.yaw}° / {devDiagnostics.rawOrientation.pitch}° / {devDiagnostics.rawOrientation.roll}° | Baseline Y/P/R: {devDiagnostics.baselineOrientation.yaw}° / {devDiagnostics.baselineOrientation.pitch}° / {devDiagnostics.baselineOrientation.roll}°</div>
                <div>Samples: {devDiagnostics.samplesCollected}/{devDiagnostics.samplesRequired} | Spread: {devDiagnostics.stabilitySpreadDeg}° | Blocked: {devDiagnostics.blockedReason}</div>
              </div>
            )}
          </div>
        )}

        {/* Stage 3: Mandatory Screen Sharing */}
        {activeStage === 'SCREEN_SHARE' && (
          <div>
            <h3 style={{ fontSize: '17px', fontWeight: 700, color: '#0F172A', marginBottom: '8px' }}>
              Step 3: Mandatory Display Capture (Screen Sharing)
            </h3>
            <p style={{ fontSize: '14px', color: '#64748B', lineHeight: 1.6, marginBottom: '20px' }}>
              To ensure integrity, please share your entire desktop screen. The exam browser detects interruptions, tab
              switching, and unauthorized applications in real time.
            </p>

            {(sessionError || screenShareError) && (
              <div
                style={{
                  padding: '12px 16px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FCA5A5',
                  borderRadius: '10px',
                  color: '#991B1B',
                  fontSize: '13px',
                  marginBottom: '20px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                <IntegrityIcon size={16} color="#991B1B" />
                <span>{sessionError || screenShareError}</span>
              </div>
            )}

            <div
              style={{
                padding: '16px',
                backgroundColor: '#F8FAFC',
                borderRadius: '12px',
                border: '1px solid #E2E8F0',
                marginBottom: '24px',
              }}
            >
              <div style={{ fontWeight: 700, fontSize: '13px', color: '#0F172A', marginBottom: '6px' }}>
                Instructions for Screen Share:
              </div>
              <ul style={{ margin: 0, paddingLeft: '20px', fontSize: '13px', color: '#475569', lineHeight: 1.6 }}>
                <li>Select <strong>Entire Screen</strong> when prompted by the browser.</li>
                <li>Do NOT click "Stop sharing" during the exam, as this records an integrity violation.</li>
                <li>Ensure all private tabs or messengers are closed beforehand.</li>
              </ul>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={handleCancelClick}
                style={{
                  padding: '10px 18px',
                  borderRadius: '8px',
                  border: '1px solid #E2E8F0',
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginLeft: 'auto' }}>
                {sessionInitStatus === 'FAILED' &&
                  screenStreamRef.current &&
                  screenStreamRef.current.getVideoTracks().some((t) => t.readyState === 'live') && (
                    <button
                      type="button"
                      onClick={() => handleCheckBrowserIntegrity(screenStreamRef.current!)}
                      disabled={browserCheckStatus === 'INITIALIZING'}
                      style={{
                        padding: '12px 24px',
                        borderRadius: '8px',
                        border: 'none',
                        backgroundColor: '#059669',
                        color: '#FFFFFF',
                        fontSize: '14px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                      }}
                    >
                      🔄 Retry Sentinel Handshake
                    </button>
                  )}
                <button
                  type="button"
                  onClick={handleStartScreenShare}
                  disabled={screenShareStatus === 'INITIALIZING' || sessionInitStatus === 'INITIALIZING'}
                  style={{
                    padding: '12px 28px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: '#0B2E6F',
                    color: '#FFFFFF',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor:
                      screenShareStatus === 'INITIALIZING' || sessionInitStatus === 'INITIALIZING'
                        ? 'wait'
                        : 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <OverviewIcon size={16} color="#FFFFFF" />
                  <span>
                    {screenShareStatus === 'INITIALIZING'
                      ? 'Starting Screen Share...'
                      : sessionInitStatus === 'INITIALIZING'
                      ? 'Completing Sentinel Handshake...'
                      : screenShareStatus === 'SUCCESS' && sessionInitStatus === 'FAILED'
                      ? 'Re-select Entire Screen & Retry'
                      : 'Share Entire Screen & Verify'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Stage 4: Ready to Enter Assessment */}
        {activeStage === 'READY' && (
          <div style={{ textAlign: 'center', padding: '16px 0' }}>
            <div
              style={{
                width: '64px',
                height: '64px',
                borderRadius: '50%',
                backgroundColor: '#DCFCE7',
                color: '#15803D',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 16px',
              }}
            >
              <CheckIcon size={30} color="#15803D" />
            </div>
            <h3 style={{ fontSize: '20px', fontWeight: 800, color: '#0F172A', marginBottom: '8px' }}>
              CSL Sentinel Integrity Checks Passed
            </h3>
            <p style={{ fontSize: '14px', color: '#64748B', maxWidth: '480px', margin: '0 auto 24px', lineHeight: 1.6 }}>
              {bypassGranted
                ? 'Screen capture and browser monitoring have been initialized and bound to your assessment attempt (camera calibration waived by administrator).'
                : 'Webcam stream, facial baseline orientation, screen capture, and browser monitoring have all been successfully initialized and bound to your assessment attempt.'}
            </p>

            <button
              type="button"
              onClick={handleAuthorizeAndEnter}
              style={{
                padding: '14px 36px',
                borderRadius: '10px',
                border: 'none',
                backgroundColor: '#059669',
                color: '#FFFFFF',
                fontSize: '15px',
                fontWeight: 800,
                cursor: 'pointer',
                boxShadow: '0 10px 20px -5px rgba(5, 150, 105, 0.4)',
              }}
            >
              Launch Secure Assessment →
            </button>
          </div>
        )}

        {/* Step Status Strip */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            fontSize: '11px',
            color: '#94A3B8',
            marginTop: '20px',
            justifyContent: 'center',
            borderTop: '1px solid #F1F5F9',
            paddingTop: '14px',
          }}
        >
          <span>Camera: {cameraStatus}</span> •
          <span>Mic: {bypassGranted ? 'Waived' : hasAudioTrack ? 'Active' : cameraStatus === 'SUCCESS' ? 'Unavailable' : 'PENDING'}</span> •
          <span>Engine: {faceEngineStatus}</span> •
          <span>Calibration: {calibrationStatus}</span> •
          <span>Screen: {screenShareStatus}</span> •
          <span>Browser: {browserCheckStatus}</span> •
          <span>Session: {sessionInitStatus}</span>
        </div>
      </div>
    </div>
  );
};
