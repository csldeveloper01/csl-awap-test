import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import cslTypographyLogo from '../../assets/CSL-TYPOGRAPHY.png';
import { SecurePdfViewer } from '../../components/assessment/SecurePdfViewer';
import { CodingPlaygroundPane } from '../../components/assessment/CodingPlaygroundPane';
import { ProctoringStatusPanel } from '../../components/assessment/ProctoringStatusPanel';
import { DeviceCompatibilityGate } from '../../components/assessment/DeviceCompatibilityGate';
import {
  CheckIcon,
  ClockIcon,
  CloseIcon,
  EyeIcon,
  IntegrityIcon,
  OverviewIcon,
  TargetIcon,
} from '../../components/common/Icons';
import { clearAttemptCodingDrafts } from '../../utils/codeExecution/draftStorage';
import {
  normalizeCanonicalLanguage,
  sharedBrowserExecutionAdapter,
} from '../../utils/codeExecution/BrowserCodeExecutionAdapter';
import { evaluateDevToolsSignals } from '../../utils/proctoringSignals';
import {
  evaluateFullscreenState,
  readWindowFullscreenMetrics,
} from '../../utils/fullscreenMonitor';
import {
  getProctoringStreams,
  updateCachedCameraStream,
  updateCachedScreenStream,
  clearProctoringStreams,
  cleanupAllProctoringResources,
  getOrInitProctoringSession,
  acquireCameraAndMicrophoneStream,
  getMediaPermissionState,
  hasLiveVideoTrack,
  isScreenSharePickerActive,
} from '../../utils/proctoringStreamStore';
import {
  getAttemptState,
  saveAnswer,
  sendAttemptHeartbeat,
  syncAnswers,
  recordIntegrityEvent,
  finalizeAssessment,
  fetchAttemptPdfBlob,
  initProctoringSession,
  endProctoringSession,
  recordProctoringEvent,
  type AttemptDetailResponse,
  type QuestionSnapshot,
  type ProctoringSessionResponse,
} from '../../api/assessment';

interface PendingAnswerRecord {
  questionOrder: number;
  selectedOption: string;
  timestamp: number;
}

function AssessmentExamPageContent() {
  const { attemptId } = useParams<{ attemptId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const isSimulationMode = searchParams.get('simulation') === 'true';

  useEffect(() => {
    const urlToken = searchParams.get('token');
    if (urlToken) {
      sessionStorage.setItem('csl_assessment_token', urlToken);
      if (!isSimulationMode) {
        localStorage.setItem('csl_assessment_token', urlToken);
      }
    }
  }, [searchParams, isSimulationMode]);

  const [attempt, setAttempt] = useState<AttemptDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');

  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [markedForLater, setMarkedForLater] = useState<Record<number, boolean>>({});
  const [saveStatus, setSaveStatus] = useState<Record<number, 'saved' | 'saving' | 'failed'>>({});

  // Active section tab for navigation filtering (dynamic section code)
  const [activeSectionTab, setActiveSectionTab] = useState<string>('');
  const [codingPaletteOpen, setCodingPaletteOpen] = useState<boolean>(false);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const isCompactExamLayout = viewportWidth < 1100;

  // Network & Disconnection Grace State
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [isOffline, setIsOffline] = useState<boolean>(!navigator.onLine);

  // Derive dynamic sections from attempt questions or configured sections
  const sectionsList = useMemo(() => {
    if (attempt && attempt.sections && attempt.sections.length > 0) {
      return attempt.sections.map((s) => ({
        code: s.code,
        name: s.name,
        count: s.question_count,
      }));
    }
    if (!attempt || !attempt.questions) return [];
    const map = new Map<string, { code: string; name: string; count: number }>();
    attempt.questions.forEach((q) => {
      const secCode = q.section_type || 'GENERAL';
      const existing = map.get(secCode);
      if (existing) {
        existing.count += 1;
      } else {
        const displayName = secCode === 'APTITUDE' ? 'Aptitude' : secCode === 'CODING' ? 'Coding Fundamentals' : secCode.replace(/_/g, ' ');
        map.set(secCode, { code: secCode, name: displayName, count: 1 });
      }
    });
    return Array.from(map.values());
  }, [attempt]);

  useEffect(() => {
    if (!activeSectionTab && sectionsList.length > 0) {
      setActiveSectionTab(sectionsList[0].code);
    }
  }, [sectionsList, activeSectionTab]);

  // Keep activeSectionTab synced when navigating across section boundaries via Prev / Next
  const activeQuestionForSectionSync = attempt?.questions?.[currentIndex];
  useEffect(() => {
    if (activeQuestionForSectionSync?.section_type && activeQuestionForSectionSync.section_type !== activeSectionTab) {
      setActiveSectionTab(activeQuestionForSectionSync.section_type);
    }
  }, [activeQuestionForSectionSync?.question_order, activeQuestionForSectionSync?.section_type, activeSectionTab]);

  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [targetEndTimeMs, setTargetEndTimeMs] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [showSubmitModal, setShowSubmitModal] = useState<boolean>(false);

  // Proctoring & Integrity States
  const [tabWarning, setTabWarning] = useState<string>('');
  const [fullscreenWarning, setFullscreenWarning] = useState<string>('');
  const [securityWarning, setSecurityWarning] = useState<string>('');
  const [terminalNotice, setTerminalNotice] = useState<string>('');
  const [showLeaveConfirmModal, setShowLeaveConfirmModal] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => evaluateFullscreenState(readWindowFullscreenMetrics()).isFullscreen
  );

  const allowNavigationRef = useRef<boolean>(false);
  const lastFullscreenExitRecordedAtRef = useRef<number>(0);
  const lastUnloadAttemptRecordedAtRef = useRef<number>(0);

  const releaseExamResourcesAndUnlockNavigation = useCallback(() => {
    allowNavigationRef.current = true;
    sharedBrowserExecutionAdapter.cancelCurrentRun();
    void cleanupAllProctoringResources({ expectedAttemptId: attemptId });
  }, [attemptId]);

  // PDF Assessment Mode State
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const [pdfLoading, setPdfLoading] = useState<boolean>(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  // CSL Sentinel Proctoring Session State (managed cleanly inside ProctoringStatusPanel)
  const [proctoringSession, setProctoringSession] = useState<ProctoringSessionResponse | null>(null);
  const [proctoringCamStream, setProctoringCamStream] = useState<MediaStream | null>(null);
  const [proctoringScStream, setProctoringScStream] = useState<MediaStream | null>(null);

  const [cameraBypassed, setCameraBypassed] = useState<boolean>(false);
  const [cameraRecoveryReason, setCameraRecoveryReason] = useState<string>('');

  // Stop cached Sentinel media tracks, FaceLandmarker, and WASM execution on tab close or unmount
  useEffect(() => {
    const handlePageHide = () => {
      sharedBrowserExecutionAdapter.cancelCurrentRun();
      void cleanupAllProctoringResources({ expectedAttemptId: attemptId });
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      sharedBrowserExecutionAdapter.cancelCurrentRun();
      void cleanupAllProctoringResources({ expectedAttemptId: attemptId });
    };
  }, [attemptId]);

  useEffect(() => {
    if (!attemptId) return;
    if (isSimulationMode) {
      clearProctoringStreams();
      setProctoringSession(null);
      setProctoringCamStream(null);
      setProctoringScStream(null);
      setCameraBypassed(false);
      setCameraRecoveryReason('');
      return;
    }

    let cancelled = false;

    const initializeExamProctoring = async () => {
      const cached = getProctoringStreams();

      if (hasLiveVideoTrack(cached.screenStream)) {
        setProctoringScStream(cached.screenStream);
      } else {
        setProctoringScStream(null);
      }

      try {
        const sess = cached.session ?? (await getOrInitProctoringSession(attemptId, initProctoringSession));
        if (cancelled) return;

        setProctoringSession(sess);
        sessionStorage.setItem('csl_proctoring_session_id', sess.id);

        if (sess.face_calibration_status === 'SKIPPED_BY_ADMIN') {
          setCameraBypassed(true);
          setProctoringCamStream(null);
          setCameraRecoveryReason('');
          return;
        }

        setCameraBypassed(false);
        const latestCached = getProctoringStreams();
        if (hasLiveVideoTrack(latestCached.cameraStream)) {
          setProctoringCamStream(latestCached.cameraStream);
          setCameraRecoveryReason('');
          return;
        }

        // Only auto-reacquire without a prompt if browser permission is already granted (e.g. page reload).
        const camPermission = await getMediaPermissionState('camera');
        if (cancelled) return;

        if (camPermission === 'granted') {
          try {
            const { stream } = await acquireCameraAndMicrophoneStream();
            if (cancelled) return;
            setProctoringCamStream(stream);
            setCameraRecoveryReason('');
          } catch (err: any) {
            if (cancelled) return;
            setProctoringCamStream(null);
            setCameraRecoveryReason(
              err?.name === 'NotAllowedError'
                ? 'Camera/microphone permission is required to continue. Please restore permissions and click Restore Camera & Microphone.'
                : 'Your camera/microphone stream could not be resumed automatically. Click below to reconnect.'
            );
          }
        } else {
          setProctoringCamStream(null);
          setCameraRecoveryReason(
            camPermission === 'denied'
              ? 'Camera or microphone permission is blocked in your browser. Enable permissions in your browser site settings, then click Restore Camera & Microphone.'
              : 'Camera and microphone proctoring needs to be reconnected after reloading or opening this exam directly.'
          );
        }
      } catch (err) {
        if (!cancelled) {
          console.warn('Proctoring initialization failed in exam view:', err);
        }
      }
    };

    initializeExamProctoring();

    return () => {
      cancelled = true;
    };
  }, [attemptId, isSimulationMode]);

  const isPageHiddenRef = useRef<boolean>(false);

  // Local Storage Answer Queue Helper
  const getPendingQueue = useCallback((): Record<number, PendingAnswerRecord> => {
    if (!attemptId) return {};
    try {
      const raw = localStorage.getItem(`csl_pending_answers_${attemptId}`);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }, [attemptId]);

  const saveToPendingQueue = useCallback((qOrder: number, optionKey: string) => {
    if (!attemptId) return;
    try {
      const key = `csl_pending_answers_${attemptId}`;
      const map = getPendingQueue();
      map[qOrder] = { questionOrder: qOrder, selectedOption: optionKey, timestamp: Date.now() };
      localStorage.setItem(key, JSON.stringify(map));
    } catch (e) {
      console.warn('Failed to record pending answer in local storage:', e);
    }
  }, [attemptId, getPendingQueue, attempt?.delivery_mode, attempt?.has_pdf]);

  const removeFromPendingQueue = useCallback((qOrder: number) => {
    if (!attemptId) return;
    try {
      const key = `csl_pending_answers_${attemptId}`;
      const map = getPendingQueue();
      if (map[qOrder]) {
        delete map[qOrder];
        localStorage.setItem(key, JSON.stringify(map));
      }
    } catch (e) {
      console.warn('Failed to remove pending answer from local storage:', e);
    }
  }, [attemptId, getPendingQueue, attempt?.delivery_mode, attempt?.has_pdf]);

  // Flush pending answers with bulk sync API
  const flushPendingQueue = useCallback(async () => {
    if (!attemptId) return;
    const isPdf = attempt?.delivery_mode === 'PDF_CODING' || Boolean(attempt?.has_pdf);
    if (isPdf) {
      localStorage.removeItem(`csl_pending_answers_${attemptId}`);
      return;
    }
    const map = getPendingQueue();
    const items = Object.values(map);
    if (items.length === 0) return;

    try {
      const payload = items.map((it) => ({
        question_order: it.questionOrder,
        selected_option: it.selectedOption,
      }));
      const res = await syncAnswers(attemptId, payload);
      // Clean up successfully synced answers from local storage
      localStorage.removeItem(`csl_pending_answers_${attemptId}`);

      setSaveStatus((prev) => {
        const next = { ...prev };
        items.forEach((it) => {
          next[it.questionOrder] = 'saved';
        });
        return next;
      });

      if (typeof res.is_paused === 'boolean') {
        setIsPaused(res.is_paused);
      }
      if (typeof res.remaining_seconds === 'number' && !res.is_paused) {
        setRemainingSeconds(res.remaining_seconds);
        setTargetEndTimeMs(Date.now() + res.remaining_seconds * 1000);
      }
      setIsOffline(false);
    } catch (err) {
      console.warn('Pending answers flush failed, will retry automatically:', err);
    }
  }, [attemptId, getPendingQueue, attempt?.delivery_mode, attempt?.has_pdf]);

  // 1. Fetch initial attempt state
  const loadAttempt = useCallback(async () => {
    if (!attemptId) return;
    try {
      setLoading(true);
      setError('');
      const data = await getAttemptState(attemptId);
      if (
        data.state === 'SUBMITTED' ||
        data.state === 'TIMED_OUT' ||
        data.state === 'FLAGGED_FOR_REVIEW' ||
        data.state === 'COMPLETED_PENDING_MANUAL_EVALUATION'
      ) {
        releaseExamResourcesAndUnlockNavigation();
        navigate(`/assessment/results/${data?.id || attemptId}`, { replace: true });
        return;
      }
      setAttempt(data);
      if (data.is_paused !== undefined) {
        setIsPaused(data.is_paused);
      }
      if (data.questions && data.questions.length > 0) {
        const firstSec = data.questions[0].section_type || 'GENERAL';
        setActiveSectionTab(firstSec);

        // Staggered background WASM warmup for active coding tracks so compilers are ready before student reaches coding section
        const neededRuntimes = new Set<'python' | 'java'>();
        data.questions.forEach((q) => {
          const pd = q.programming_details;
          if (!pd) return;
          const langs: string[] = Array.isArray(pd.allowed_languages) ? pd.allowed_languages : [];
          langs.forEach((l) => {
            const c = normalizeCanonicalLanguage(l);
            if (c === 'python' || c === 'java') {
              neededRuntimes.add(c);
            }
          });
        });
        Array.from(neededRuntimes).forEach((lang, idx) => {
          window.setTimeout(() => {
            sharedBrowserExecutionAdapter.warmup(lang);
          }, 1000 + idx * 1800);
        });
      }

      // Hydrate answers and save states
      const initialAns: Record<number, string> = {};
      const initialSave: Record<number, 'saved' | 'saving' | 'failed'> = {};
      (data.questions || []).forEach((q) => {
        if (q.selected_option && q.selected_option.trim()) {
          initialAns[q.question_order] = q.selected_option;
          initialSave[q.question_order] = 'saved';
        }
      });

      // Hydrate any locally queued unsaved answers
      const pendingMap = getPendingQueue();
      Object.values(pendingMap).forEach((p) => {
        initialAns[p.questionOrder] = p.selectedOption;
        initialSave[p.questionOrder] = 'saving';
      });

      setAnswers(initialAns);
      setSaveStatus(initialSave);

      // Restore bookmarks from local storage if existing for this attempt
      try {
        const savedMarks = localStorage.getItem(`csl_marked_${data.id}`);
        if (savedMarks) {
          setMarkedForLater(JSON.parse(savedMarks));
        }
      } catch {
        // ignore
      }

      // Authoritative timer synchronization using server remaining_seconds
      const serverRemaining = Math.max(0, data.remaining_seconds ?? 0);
      setRemainingSeconds(serverRemaining);
      setTargetEndTimeMs(Date.now() + serverRemaining * 1000);

      // Flush queued answers if any exist
      if (Object.keys(pendingMap).length > 0) {
        flushPendingQueue();
      }
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'response' in err) {
        const axErr = err as { response?: { status?: number; data?: { detail?: string } } };
        if (axErr.response?.status === 403 || axErr.response?.status === 401) {
          setError('Session expired or unauthorized. Please re-register.');
        } else {
          setError(axErr.response?.data?.detail || 'Failed to load attempt.');
        }
      } else {
        setError('Network error loading test.');
      }
    } finally {
      setLoading(false);
    }
  }, [attemptId, navigate, getPendingQueue, flushPendingQueue]);

  useEffect(() => {
    loadAttempt();
  }, [loadAttempt]);

  // Load PDF for PDF Coding assessments
  const loadPdf = useCallback(() => {
    const isPdf = attempt?.delivery_mode === 'PDF_CODING' || Boolean(attempt?.has_pdf);
    if (!attemptId || !isPdf) return undefined;
    let isMounted = true;
    setPdfLoading(true);
    setPdfError(null);

    fetchAttemptPdfBlob(attemptId)
      .then((blob) => {
        if (!isMounted) return;
        setPdfBlob(blob);
      })
      .catch(async (err: any) => {
        if (!isMounted) return;
        let msg = 'Unable to load assessment question paper PDF. Please notify your test invigilator.';
        if (err?.response?.data instanceof Blob) {
          try {
            const text = await err.response.data.text();
            const parsed = JSON.parse(text);
            if (parsed.detail) msg = parsed.detail;
          } catch {
            // retain fallback
          }
        } else if (err?.response?.data?.detail) {
          msg = err.response.data.detail;
        }
        setPdfError(msg);
      })
      .finally(() => {
        if (isMounted) setPdfLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [attemptId, attempt?.delivery_mode, attempt?.has_pdf]);

  useEffect(() => {
    const cleanup = loadPdf();
    return () => {
      if (cleanup) cleanup();
    };
  }, [loadPdf]);

  // Keep active section tab synchronized with current question section
  useEffect(() => {
    if (attempt && attempt.questions && attempt.questions[currentIndex]) {
      const qSection = attempt.questions[currentIndex].section_type;
      if (qSection && qSection !== activeSectionTab) {
        setActiveSectionTab(qSection);
      }
    }
  }, [currentIndex, attempt, activeSectionTab]);

  // Network online/offline event listeners
  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      flushPendingQueue();
    };
    const handleOffline = () => {
      setIsOffline(true);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [flushPendingQueue]);

  // Periodic heartbeat every ~31 seconds (with +/- 3.5s jitter to avoid synchronized spikes well inside 90s server stale window)
  useEffect(() => {
    if (!attemptId || submitting) return;

    const jitteredIntervalMs = 28000 + Math.floor(Math.random() * 7000);
    const interval = setInterval(async () => {
      if (!navigator.onLine) {
        setIsOffline(true);
        return;
      }

      const pendingMap = getPendingQueue();
      if (Object.keys(pendingMap).length > 0) {
        await flushPendingQueue();
        return;
      }

      try {
        const hb = await sendAttemptHeartbeat(attemptId);
        setIsOffline(false);
        setIsPaused(hb.is_paused);
        if (!hb.is_paused && typeof hb.remaining_seconds === 'number') {
          setRemainingSeconds(hb.remaining_seconds);
          setTargetEndTimeMs(Date.now() + hb.remaining_seconds * 1000);
        }
        if (
          hb.state === 'SUBMITTED' ||
          hb.state === 'TIMED_OUT' ||
          hb.state === 'FLAGGED_FOR_REVIEW' ||
          hb.state === 'COMPLETED_PENDING_MANUAL_EVALUATION'
        ) {
          releaseExamResourcesAndUnlockNavigation();
          navigate(`/assessment/results/${hb.attempt_id || attemptId}`, { replace: true });
        }
      } catch (err: any) {
        if (!navigator.onLine || !err?.response) {
          setIsOffline(true);
        } else {
          console.warn('Heartbeat check warning:', err?.response?.status);
        }
      }
    }, jitteredIntervalMs);

    return () => clearInterval(interval);
  }, [attemptId, submitting, getPendingQueue, flushPendingQueue, navigate, releaseExamResourcesAndUnlockNavigation]);

  // Final Submission Handlers
  const handleConfirmSubmit = useCallback(async () => {
    if (!attemptId || submitting) return;
    setShowLeaveConfirmModal(false);
    setSubmitting(true);
    try {
      // Guaranteed sync of all local pending answers before finalization
      await flushPendingQueue();
      const res = await finalizeAssessment(attemptId);
      if (proctoringSession) {
        endProctoringSession(proctoringSession.id).catch(console.warn);
      }
      releaseExamResourcesAndUnlockNavigation();
      localStorage.removeItem(`csl_pending_answers_${attemptId}`);
      clearAttemptCodingDrafts(attemptId);
      navigate(`/assessment/results/${res.id || attemptId}`, { replace: true });
    } catch (err: any) {
      console.error('Finalize error:', err);
      const errMsg = err?.response?.data?.detail || err?.message || '';
      if (err?.response?.status === 400 && (errMsg.includes('already') || errMsg.includes('expired') || errMsg.includes('finalized'))) {
        releaseExamResourcesAndUnlockNavigation();
        navigate(`/assessment/results/${attemptId}`, { replace: true });
        return;
      }
      alert(`Error submitting assessment: ${errMsg || 'Please notify your test invigilator.'}`);
      setSubmitting(false);
    }
  }, [attemptId, submitting, navigate, flushPendingQueue, proctoringSession, releaseExamResourcesAndUnlockNavigation]);

  const handleAutoSubmitOnTimeout = useCallback(async () => {
    if (!attemptId || submitting) return;
    setShowLeaveConfirmModal(false);
    setSubmitting(true);
    setTerminalNotice(
      'Assessment duration elapsed. Your test is being automatically submitted...'
    );
    try {
      await flushPendingQueue();
      const res = await finalizeAssessment(attemptId);
      if (proctoringSession) {
        endProctoringSession(proctoringSession.id).catch(console.warn);
      }
      releaseExamResourcesAndUnlockNavigation();
      localStorage.removeItem(`csl_pending_answers_${attemptId}`);
      clearAttemptCodingDrafts(attemptId);
      navigate(`/assessment/results/${res?.id || attemptId}`, { replace: true });
    } catch {
      releaseExamResourcesAndUnlockNavigation();
      navigate(`/assessment/results/${attemptId}`, { replace: true });
    }
  }, [attemptId, submitting, navigate, flushPendingQueue, proctoringSession, releaseExamResourcesAndUnlockNavigation]);

  const handlePolicyViolationAutoSubmit = useCallback(
    async (reason: string) => {
      if (!attemptId || submitting || policyAutoSubmittedRef.current) return;
      policyAutoSubmittedRef.current = true;
      setShowLeaveConfirmModal(false);
      sharedBrowserExecutionAdapter.cancelCurrentRun();
      setSubmitting(true);
      setTerminalNotice(`Assessment Auto-Submitted: ${reason || 'Proctoring violation threshold exceeded.'}`);
      try {
        await flushPendingQueue();
        await finalizeAssessment(attemptId);
      } catch {
        // Attempt may already have been finalized server-side by the violation policy engine
      } finally {
        if (proctoringSession) {
          endProctoringSession(proctoringSession.id).catch(console.warn);
        }
        releaseExamResourcesAndUnlockNavigation();
        localStorage.removeItem(`csl_pending_answers_${attemptId}`);
        clearAttemptCodingDrafts(attemptId);
        navigate(`/assessment/results/${attemptId}`, { replace: true });
      }
    },
    [attemptId, submitting, flushPendingQueue, proctoringSession, navigate, releaseExamResourcesAndUnlockNavigation]
  );

  // Corroborated Multi-Signal DevTools Detection (Two-Strike Policy; bypassed in Admin Simulation)
  const devToolsStrikeCountRef = useRef<number>(0);
  const lastDevToolsShortcutAtRef = useRef<number>(0);
  const lastDevToolsReportAtRef = useRef<number>(0);
  const consecutiveDevToolsSamplesRef = useRef<number>(0);
  const policyAutoSubmittedRef = useRef<boolean>(false);

  useEffect(() => {
    if (!attemptId || submitting || isSimulationMode) return;
    const onShortcutCapture = (e: KeyboardEvent) => {
      const isF12 = e.key === 'F12';
      const isInspect = (e.ctrlKey || e.metaKey) && e.shiftKey && ['I', 'J', 'C', 'i', 'j', 'c'].includes(e.key);
      if (isF12 || isInspect) {
        lastDevToolsShortcutAtRef.current = Date.now();
      }
    };
    window.addEventListener('keydown', onShortcutCapture, true);

    const checkDevTools = () => {
      if (policyAutoSubmittedRef.current) return;
      let consoleProbeTriggered = false;
      try {
        const probeObj = new Image();
        Object.defineProperty(probeObj, 'id', {
          get() {
            consoleProbeTriggered = true;
            return 'csl-sentinel-probe';
          },
        });
        console.debug(probeObj);
      } catch {
        // Ignore browser getter blocks
      }

      const evalResult = evaluateDevToolsSignals({
        outerWidth: window.outerWidth,
        innerWidth: window.innerWidth,
        outerHeight: window.outerHeight,
        innerHeight: window.innerHeight,
        screenWidth: window.screen?.width || window.innerWidth,
        screenHeight: window.screen?.height || window.innerHeight,
        recentShortcutTriggered: Date.now() - lastDevToolsShortcutAtRef.current <= 10000,
        consoleProbeTriggered,
      });

      if (evalResult.detected) {
        consecutiveDevToolsSamplesRef.current += 1;
      } else {
        consecutiveDevToolsSamplesRef.current = 0;
      }

      // Require sustained confirmation across samples or high-confidence multi-signal with cooldown
      if (evalResult.detected && consecutiveDevToolsSamplesRef.current >= 1) {
        const now = Date.now();
        if (now - lastDevToolsReportAtRef.current < 8000) return;
        lastDevToolsReportAtRef.current = now;
        devToolsStrikeCountRef.current += 1;
        const strike = devToolsStrikeCountRef.current;
        const maxPermitted = Math.max(1, proctoringSession?.proctoring_policy?.max_devtools_incidents ?? 1);

        if (proctoringSession?.id) {
          recordProctoringEvent(proctoringSession.id, {
            event_type: 'DEVTOOLS_DETECTED',
            severity: 'CRITICAL',
            event_id: `devtools_${attemptId}_${strike}_${now}`,
            metadata: {
              signals: evalResult.signals,
              width_delta: evalResult.widthDelta,
              height_delta: evalResult.heightDelta,
              strike,
            },
          })
            .then((res) => {
              if (res?.auto_submitted) {
                handlePolicyViolationAutoSubmit(
                  res.auto_submitted_reason || 'Developer Tools violation limit exceeded.'
                );
              }
            })
            .catch(() => {});
        }

        if (strike <= maxPermitted) {
          setSecurityWarning(
            `Security Alert (Strike ${strike} of ${maxPermitted + 1}): Developer Tools inspection detected (${evalResult.signals.join(', ')}). Close DevTools immediately — another confirmed detection will auto-submit your test.`
          );
        } else if (proctoringSession?.proctoring_policy?.proctoring_auto_submit_enabled ?? true) {
          handlePolicyViolationAutoSubmit('Developer Tools opened beyond permitted warning limit.');
        }
      }
    };

    const intervalId = window.setInterval(checkDevTools, 2500);
    return () => {
      window.removeEventListener('keydown', onShortcutCapture, true);
      window.clearInterval(intervalId);
    };
  }, [attemptId, submitting, isSimulationMode, proctoringSession, handlePolicyViolationAutoSubmit]);

  // 2. Countdown Timer derived from authoritative server deadline
  useEffect(() => {
    if (!targetEndTimeMs || submitting) return;

    const tick = () => {
      // Freeze timer countdown if disconnected grace policy is paused
      if (isPaused) return;

      const remaining = Math.max(0, Math.ceil((targetEndTimeMs - Date.now()) / 1000));
      setRemainingSeconds(remaining);

      if (remaining <= 0) {
        clearInterval(timer);
        handleAutoSubmitOnTimeout();
      }
    };

    tick();
    const timer = setInterval(tick, 1000);

    return () => clearInterval(timer);
  }, [targetEndTimeMs, submitting, isPaused, handleAutoSubmitOnTimeout]);

  const syncFullscreenState = useCallback(
    async (options?: { suppressViolation?: boolean }) => {
      if (isSimulationMode) {
        setIsFullscreen(true);
        setFullscreenWarning('');
        return;
      }

      const evaluation = evaluateFullscreenState(readWindowFullscreenMetrics());
      setIsFullscreen(evaluation.isFullscreen);

      if (evaluation.isFullscreen) {
        setFullscreenWarning('');
        return;
      }

      if (
        options?.suppressViolation ||
        submitting ||
        allowNavigationRef.current ||
        isScreenSharePickerActive() ||
        !attemptId
      ) {
        return;
      }

      const now = Date.now();
      if (now - lastFullscreenExitRecordedAtRef.current < 2500) {
        return;
      }
      lastFullscreenExitRecordedAtRef.current = now;

      const eventId = `${attemptId}_fs_${now}_${Math.random().toString(36).slice(2, 8)}`;
      setFullscreenWarning(
        'Fullscreen mode exited. Please return to fullscreen mode during the examination.'
      );
      try {
        await recordIntegrityEvent(attemptId, 'FULLSCREEN_EXIT', eventId, {
          mode: evaluation.mode,
        });
      } catch (err) {
        console.error('Fullscreen exit event error:', err);
      }
    },
    [attemptId, isSimulationMode, submitting]
  );

  // Browser Back/Forward/Unload Navigation Guard while exam attempt is active
  useEffect(() => {
    if (!attemptId || loading || Boolean(error) || submitting || Boolean(terminalNotice) || isSimulationMode) {
      return;
    }

    const pushGuardState = () => {
      try {
        window.history.pushState({ cslExamGuard: true, attemptId }, '', window.location.href);
      } catch {
        // Ignore restricted history API calls
      }
    };

    if (!window.history.state?.cslExamGuard || window.history.state?.attemptId !== attemptId) {
      pushGuardState();
    }

    const handlePopState = (e: PopStateEvent) => {
      if (allowNavigationRef.current || submitting) {
        return;
      }
      if (!e.state?.cslExamGuard) {
        pushGuardState();
      }
      setShowLeaveConfirmModal(true);
    };

    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (allowNavigationRef.current || submitting || isScreenSharePickerActive()) {
        return;
      }
      e.preventDefault();
      e.returnValue = '';

      const now = Date.now();
      if (now - lastUnloadAttemptRecordedAtRef.current >= 3000) {
        lastUnloadAttemptRecordedAtRef.current = now;
        const eventId = `${attemptId}_unload_${now}_${Math.random().toString(36).slice(2, 8)}`;
        recordIntegrityEvent(attemptId, 'PAGE_UNLOAD_ATTEMPT', eventId).catch(() => {});
      }
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [attemptId, loading, error, submitting, terminalNotice, isSimulationMode]);

  // 3. Tab switch, Fullscreen API + F11 + Shortcut enforcement (skipped in admin simulation)
  useEffect(() => {
    if (!attemptId || submitting || isSimulationMode) return;

    let resizeDebounceTimer: number | null = null;
    let escapeCheckTimer: number | null = null;

    const handleVisibilityChange = async () => {
      if (isScreenSharePickerActive() || allowNavigationRef.current) return;
      if (document.hidden) {
        if (isPageHiddenRef.current) return;
        isPageHiddenRef.current = true;

        const eventId = `${attemptId}_tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        try {
          const res = await recordIntegrityEvent(attemptId, 'TAB_HIDDEN', eventId);

          if (res.is_finalized || res.state === 'FLAGGED_FOR_REVIEW') {
            releaseExamResourcesAndUnlockNavigation();
            setSubmitting(true);
            setTerminalNotice(
              'The assessment was automatically submitted because the tab-switch limit was reached.'
            );
            setTimeout(() => {
              navigate(`/assessment/results/${attemptId}`, { replace: true });
            }, 2500);
            return;
          }

          // Switches 1 and 2: Concise warning only, no remaining counter displayed
          setTabWarning('Warning: Switching tabs is not permitted during the assessment.');
        } catch (err) {
          console.error('Integrity event network error:', err);
          setTabWarning('Warning: Switching tabs is not permitted during the assessment.');
        }
      } else {
        if (!isPageHiddenRef.current) return;
        isPageHiddenRef.current = false;
        try {
          const eventId = `${attemptId}_vis_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          await recordIntegrityEvent(attemptId, 'TAB_VISIBLE', eventId);
        } catch (err) {
          console.error('Visibility restore event error:', err);
        }
      }
    };

    const handleFullscreenChange = () => {
      void syncFullscreenState();
    };

    const handleWindowResize = () => {
      if (resizeDebounceTimer !== null) {
        window.clearTimeout(resizeDebounceTimer);
      }
      resizeDebounceTimer = window.setTimeout(() => {
        void syncFullscreenState();
      }, 150);
    };

    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      setSecurityWarning('Right-click context menu is disabled for assessment integrity.');
      if (attemptId && !submitting) {
        const eventId = `${attemptId}_ctx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        recordIntegrityEvent(attemptId, 'CONTEXT_MENU_BLOCKED', eventId, {
          target: (e.target as HTMLElement)?.tagName || 'DOCUMENT',
        }).catch(() => {});
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const isHistoryNavShortcut =
        (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) ||
        e.key === 'BrowserBack' ||
        e.key === 'BrowserForward';
      if (isHistoryNavShortcut) {
        e.preventDefault();
        e.stopPropagation();
        setShowLeaveConfirmModal(true);
        return;
      }

      if (e.key === 'Escape') {
        if (escapeCheckTimer !== null) {
          window.clearTimeout(escapeCheckTimer);
        }
        escapeCheckTimer = window.setTimeout(() => {
          void syncFullscreenState();
        }, 120);
      }

      const isF12 = e.key === 'F12';
      const isInspect = (e.ctrlKey || e.metaKey) && e.shiftKey && ['I', 'J', 'C', 'i', 'j', 'c'].includes(e.key);
      const isViewSource = (e.ctrlKey || e.metaKey) && ['U', 'u'].includes(e.key);

      if (isF12 || isInspect || isViewSource) {
        e.preventDefault();
        e.stopPropagation();
        const shortcutName = isF12 ? 'F12 Developer Tools' : isInspect ? 'Inspect Shortcut' : 'Page Source Shortcut';
        setSecurityWarning(`${shortcutName} is disabled during the assessment.`);
        if (attemptId && !submitting) {
          const eventId = `${attemptId}_dt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          recordIntegrityEvent(attemptId, 'DEVTOOLS_SHORTCUT', eventId, {
            key: e.key,
            code: e.code,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            shiftKey: e.shiftKey,
          }).catch(() => {});
        }
      }
    };

    let displayModeMql: MediaQueryList | null = null;
    const handleDisplayModeChange = () => {
      void syncFullscreenState();
    };
    try {
      if (typeof window.matchMedia === 'function') {
        displayModeMql = window.matchMedia('(display-mode: fullscreen)');
        displayModeMql.addEventListener?.('change', handleDisplayModeChange);
      }
    } catch {
      displayModeMql = null;
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('mozfullscreenchange', handleFullscreenChange);
    document.addEventListener('MSFullscreenChange', handleFullscreenChange);
    window.addEventListener('resize', handleWindowResize);
    document.addEventListener('contextmenu', handleContextMenu);
    window.addEventListener('keydown', handleKeyDown, true);

    return () => {
      if (resizeDebounceTimer !== null) window.clearTimeout(resizeDebounceTimer);
      if (escapeCheckTimer !== null) window.clearTimeout(escapeCheckTimer);
      displayModeMql?.removeEventListener?.('change', handleDisplayModeChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('mozfullscreenchange', handleFullscreenChange);
      document.removeEventListener('MSFullscreenChange', handleFullscreenChange);
      window.removeEventListener('resize', handleWindowResize);
      document.removeEventListener('contextmenu', handleContextMenu);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [
    attemptId,
    submitting,
    isSimulationMode,
    navigate,
    syncFullscreenState,
    releaseExamResourcesAndUnlockNavigation,
  ]);

  useEffect(() => {
    if (!securityWarning) return;
    const timer = setTimeout(() => setSecurityWarning(''), 4500);
    return () => clearTimeout(timer);
  }, [securityWarning]);

  // Action to re-enter fullscreen
  const handleReenterFullscreen = async () => {
    try {
      const docEl = document.documentElement as any;
      if (docEl.requestFullscreen) {
        await docEl.requestFullscreen();
      } else if (docEl.webkitRequestFullscreen) {
        await docEl.webkitRequestFullscreen();
      } else if (docEl.msRequestFullscreen) {
        await docEl.msRequestFullscreen();
      }
      await syncFullscreenState({ suppressViolation: true });
    } catch (err) {
      console.warn('Fullscreen entry rejected or restricted:', err);
      await syncFullscreenState({ suppressViolation: true });
    }
  };

  // 4. Answer Selection
  const handleSelectOption = async (questionOrder: number, optionKey: string) => {
    if (!attemptId || submitting) return;

    setAnswers((prev) => ({ ...prev, [questionOrder]: optionKey }));
    setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'saving' }));
    saveToPendingQueue(questionOrder, optionKey);

    try {
      await saveAnswer(attemptId, questionOrder, optionKey);
      removeFromPendingQueue(questionOrder);
      setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'saved' }));
      setIsOffline(false);
    } catch {
      setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'failed' }));
      setIsOffline(!navigator.onLine);
    }
  };

  // 5. Clear Answer
  const handleClearAnswer = async (questionOrder: number) => {
    if (!attemptId || submitting) return;

    setAnswers((prev) => {
      const copy = { ...prev };
      delete copy[questionOrder];
      return copy;
    });
    setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'saving' }));
    saveToPendingQueue(questionOrder, '');

    try {
      await saveAnswer(attemptId, questionOrder, '');
      removeFromPendingQueue(questionOrder);
      setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'saved' }));
      setIsOffline(false);
    } catch {
      setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'failed' }));
      setIsOffline(!navigator.onLine);
    }
  };

  // 6. Toggle Mark for Later
  const handleToggleMarkForLater = (questionOrder: number) => {
    setMarkedForLater((prev) => {
      const next = { ...prev, [questionOrder]: !prev[questionOrder] };
      if (attempt) {
        try {
          localStorage.setItem(`csl_marked_${attempt.id}`, JSON.stringify(next));
        } catch {
          // ignore
        }
      }
      return next;
    });
  };

  // Retry save
  const handleRetrySave = async (questionOrder: number) => {
    const selected = answers[questionOrder] ?? '';
    if (!attemptId || submitting) return;
    setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'saving' }));
    saveToPendingQueue(questionOrder, selected);
    try {
      await saveAnswer(attemptId, questionOrder, selected);
      removeFromPendingQueue(questionOrder);
      setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'saved' }));
      setIsOffline(false);
    } catch {
      setSaveStatus((prev) => ({ ...prev, [questionOrder]: 'failed' }));
      setIsOffline(!navigator.onLine);
    }
  };

  if (loading) {
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          minHeight: '100vh',
          backgroundColor: '#F5F7FA',
          fontFamily: "'Inter', system-ui, sans-serif",
        }}
      >
        <div style={{ textAlign: 'center' }}>
          <div
            style={{
              width: '40px',
              height: '40px',
              border: '3px solid #E2E8F0',
              borderTopColor: '#1455D9',
              borderRadius: '50%',
              animation: 'spin 1s linear infinite',
              margin: '0 auto 16px',
            }}
          />
          <p style={{ fontSize: '15px', color: '#0F172A', fontWeight: 600 }}>
            Initializing exam environment...
          </p>
        </div>
      </div>
    );
  }

  const isPdfCoding =
    attempt?.delivery_mode === 'PDF_CODING' ||
    String(attempt?.delivery_mode).toUpperCase() === 'PDF_CODING' ||
    Boolean(attempt?.has_pdf);

  if (error || !attempt || (!isPdfCoding && (!attempt.questions || attempt.questions.length === 0))) {
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          alignItems: 'center',
          minHeight: '100vh',
          backgroundColor: '#F5F7FA',
          padding: '16px',
          fontFamily: "'Inter', system-ui, sans-serif",
        }}
      >
        <div
          style={{
            maxWidth: '460px',
            width: '100%',
            backgroundColor: '#FFFFFF',
            padding: '32px',
            borderRadius: '14px',
            border: '1px solid #E2E8F0',
            boxShadow: '0 10px 25px -5px rgba(15, 23, 42, 0.08)',
            textAlign: 'center',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '12px' }}>
            <IntegrityIcon size={32} color="#DC2626" />
          </div>
          <h2 style={{ color: '#DC2626', fontSize: '18px', fontWeight: 700, marginBottom: '8px' }}>
            {error ? 'Unable to Access Assessment' : 'No Questions Available'}
          </h2>
          <p style={{ fontSize: '14px', color: '#6B7280', marginBottom: '20px' }}>
            {error || 'This assessment does not currently have any questions assigned. Please contact your test administrator.'}
          </p>
          <button
            onClick={() => navigate('/assessment/register')}
            style={{
              padding: '10px 20px',
              background: 'linear-gradient(135deg, #0B2E6F 0%, #1455B8 100%)',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '8px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Return to Registration
          </button>
        </div>
      </div>
    );
  }

  const currentQ: QuestionSnapshot = (attempt.questions && attempt.questions.length > 0)
    ? (attempt.questions[currentIndex] || attempt.questions[0])
    : ({} as QuestionSnapshot);
  const answeredCount = Object.keys(answers).filter((k) => !!answers[Number(k)]).length;

  // Filter questions for active section tab
  const sectionQuestions = (attempt.questions || []).filter((q) => q.section_type === activeSectionTab);
  const effectiveSectionQuestions = sectionQuestions.length > 0 ? sectionQuestions : (attempt.questions || []);
  const sectionAnsweredCount = effectiveSectionQuestions.filter(
    (q) => !!answers[q.question_order]
  ).length;

  // Position within section (1-indexed, e.g. "Question 1 of 25")
  const currentSectionIndex = currentQ && currentQ.question_order !== undefined
    ? effectiveSectionQuestions.findIndex((q) => q.question_order === currentQ.question_order) + 1
    : 0;
  const questionNumberInSection = currentSectionIndex > 0 ? currentSectionIndex : (currentQ?.question_order || 0);
  const totalQuestionsCount = (attempt.questions || []).length;
  const globalQuestionNumber = totalQuestionsCount > 0 ? Math.min(currentIndex + 1, totalQuestionsCount) : 0;
  const questionMarks = Math.max(1, Number(currentQ?.marks) || 1);
  const questionMarksLabel = `${questionMarks} ${questionMarks === 1 ? 'Mark' : 'Marks'}`;
  const questionDifficulty = (currentQ?.difficulty || '').trim().toUpperCase();
  const isCodingQuestion = Boolean(
    currentQ &&
      (currentQ.programming_details ||
        (currentQ.section_type === 'CODING' && (!currentQ.options || currentQ.options.length === 0)))
  );

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const timerDisplay = formatTime(remainingSeconds);
  const isUrgent = remainingSeconds < 300; // < 5 mins
  const isCritical = remainingSeconds < 60; // < 1 min

  const renderProctoringPanel = (layout: 'sidebar' | 'strip') => {
    if (isSimulationMode || !proctoringSession) return null;
    return (
      <ProctoringStatusPanel
        session={proctoringSession}
        cameraStream={proctoringCamStream}
        screenStream={proctoringScStream}
        cameraBypassed={cameraBypassed}
        cameraRecoveryReason={cameraRecoveryReason}
        layout={layout}
        onCameraReconnected={(newStream) => {
          setProctoringCamStream(newStream);
          setCameraRecoveryReason('');
          updateCachedCameraStream(newStream);
        }}
        onScreenShareReconnected={(newStream) => {
          setProctoringScStream(newStream);
          updateCachedScreenStream(newStream);
        }}
        onScreenSharePickerSettled={() => {
          void syncFullscreenState({ suppressViolation: true });
        }}
        onViolationThresholdExceeded={(reason) => handlePolicyViolationAutoSubmit(reason)}
      />
    );
  };

  return (
    <div
      style={{
        height: '100vh',
        maxHeight: '100vh',
        overflow: 'hidden',
        backgroundColor: '#F5F7FA',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: "'Inter', system-ui, sans-serif",
        boxSizing: 'border-box',
      }}
    >
      {isSimulationMode && (
        <div
          style={{
            backgroundColor: '#FEF3C7',
            borderBottom: '1px solid #F59E0B',
            color: '#92400E',
            padding: '8px 24px',
            fontSize: '13px',
            fontWeight: 700,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>ADMIN SIMULATION / TEST RUN MODE — Proctoring, Sentinel telemetry, and fullscreen enforcement are bypassed.</span>
          <span style={{ fontSize: '12px', fontWeight: 600 }}>Isolated Sandbox Attempt</span>
        </div>
      )}

      {/* ─── 1. TOP HEADER ─────────────────── */}
      <header
        style={{
          minHeight: '60px',
          backgroundColor: '#FFFFFF',
          borderBottom: '1px solid #E2E8F0',
          padding: isCompactExamLayout ? '8px 14px' : '8px 20px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px',
          boxSizing: 'border-box',
          zIndex: 20,
        }}
      >
        {/* Left: CSL Typography Logo & Title */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0, flex: '1 1 260px' }}>
          <img
            src={cslTypographyLogo}
            alt="CSL Creator Space Lab"
            style={{ height: isCompactExamLayout ? '30px' : '34px', width: 'auto', objectFit: 'contain', flexShrink: 0 }}
          />
          <div
            style={{
              height: '28px',
              width: '1px',
              backgroundColor: '#E5E7EB',
              flexShrink: 0,
            }}
          />
          <div style={{ minWidth: 0, flex: 1 }}>
            <h1
              data-testid="exam-assessment-title"
              style={{
                fontSize: isCompactExamLayout ? '15px' : '16px',
                fontWeight: 800,
                color: '#0B2E6F',
                margin: 0,
                lineHeight: 1.25,
                whiteSpace: 'normal',
                overflowWrap: 'break-word',
                wordBreak: 'break-word',
              }}
            >
              {attempt?.assessment_title || 'Initial Assessment'}
            </h1>
            <p
              style={{
                fontSize: '11.5px',
                color: '#6B7280',
                margin: '2px 0 0 0',
                fontWeight: 500,
              }}
            >
              {attempt?.assessment_code ? `${attempt.assessment_code} • ` : ''}{isPdfCoding ? 'PDF Assessment Mode' : `Total ${attempt?.questions?.length || attempt?.total_questions || 0} Questions`}
            </p>
          </div>
        </div>

        {/* Center: Proctoring Status Badges (Mockup Shields) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: isCompactExamLayout ? '10px' : '16px', flexWrap: 'wrap', flexShrink: 0 }}>
          {/* Secure Mode */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div
              style={{
                width: '20px',
                height: '20px',
                borderRadius: '50%',
                backgroundColor: '#DCFCE7',
                color: '#16A34A',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '11px',
                fontWeight: 800,
              }}
            >
              <IntegrityIcon size={12} color="#16A34A" />
            </div>
            <div>
              <div style={{ fontSize: '11px', fontWeight: 600, color: '#374151', lineHeight: 1.1 }}>
                Secure Mode
              </div>
              <div style={{ fontSize: '11px', fontWeight: 700, color: '#16A34A' }}>Active</div>
            </div>
          </div>

          {/* Fullscreen Mode */}
          <div
            onClick={!isFullscreen ? handleReenterFullscreen : undefined}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              cursor: !isFullscreen ? 'pointer' : 'default',
            }}
          >
            <div
              style={{
                width: '20px',
                height: '20px',
                borderRadius: '50%',
                backgroundColor: isFullscreen ? '#DCFCE7' : '#FEF3C7',
                color: isFullscreen ? '#16A34A' : '#D97706',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '11px',
                fontWeight: 800,
              }}
            >
              {isFullscreen ? <CheckIcon size={12} color="#16A34A" /> : '!'}
            </div>
            <div>
              <div style={{ fontSize: '11px', fontWeight: 600, color: '#374151', lineHeight: 1.1 }}>
                Fullscreen
              </div>
              <div
                style={{
                  fontSize: '11px',
                  fontWeight: 700,
                  color: isFullscreen ? '#16A34A' : '#D97706',
                }}
              >
                {isFullscreen ? 'Enabled' : 'Click to Re-enter'}
              </div>
            </div>
          </div>

          {/* Monitoring Active */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div
              style={{
                width: '20px',
                height: '20px',
                borderRadius: '50%',
                backgroundColor: '#DCFCE7',
                color: '#16A34A',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '11px',
                fontWeight: 800,
              }}
            >
              <EyeIcon size={12} color="#16A34A" />
            </div>
            <div>
              <div style={{ fontSize: '11px', fontWeight: 600, color: '#374151', lineHeight: 1.1 }}>
                Monitoring
              </div>
              <div style={{ fontSize: '11px', fontWeight: 700, color: '#16A34A' }}>Active</div>
            </div>
          </div>
        </div>

        {/* Right: Time Remaining Card (Exact Mockup Box) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '12px',
              backgroundColor: '#FFFDF9',
              border: `1.5px solid ${isCritical ? '#FCA5A5' : 'rgba(245, 184, 61, 0.45)'}`,
              borderRadius: '12px',
              padding: '6px 18px',
              boxShadow: '0 2px 8px -2px rgba(11, 46, 111, 0.05)',
            }}
          >
            {/* Clock Icon Circle */}
            <div
              style={{
                width: '32px',
                height: '32px',
                borderRadius: '50%',
                border: `2px solid ${isCritical ? '#DC2626' : '#F5B83D'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '15px',
                color: isCritical ? '#DC2626' : '#B45309',
              }}
            >
              <ClockIcon size={16} color={isCritical ? '#DC2626' : '#B45309'} />
            </div>
            <div>
              <div
                style={{
                  fontSize: '10px',
                  fontWeight: 600,
                  color: isCritical ? '#DC2626' : '#6B7280',
                  textTransform: 'capitalize',
                  letterSpacing: '0.02em',
                  lineHeight: 1.1,
                }}
              >
                Time Remaining
              </div>
              <div
                style={{
                  fontSize: '20px',
                  fontWeight: 800,
                  fontFamily: 'monospace',
                  color: isPaused ? '#D97706' : isCritical ? '#DC2626' : isUrgent ? '#D97706' : '#0B2E6F',
                  lineHeight: 1.2,
                }}
              >
                {isPaused ? 'PAUSED' : timerDisplay}
              </div>
            </div>
          </div>

          <button
            onClick={() => setShowSubmitModal(true)}
            style={{
              padding: '8px 18px',
              backgroundColor: isPdfCoding ? '#7C3AED' : '#16A34A',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '8px',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
              boxShadow: isPdfCoding ? '0 2px 6px rgba(124, 58, 237, 0.25)' : '0 2px 6px rgba(22, 163, 74, 0.25)',
              transition: 'background-color 0.15s ease',
            }}
          >
            {isPdfCoding ? 'Finish Assessment' : 'Submit Test'}
          </button>
        </div>
      </header>

      {/* Network Disconnection Grace & Offline Banners */}
      {isPaused && (
        <div
          style={{
            backgroundColor: '#FEF3C7',
            borderBottom: '1px solid #F59E0B',
            color: '#92400E',
            padding: '8px 24px',
            fontSize: '13px',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            zIndex: 15,
          }}
        >
          <span>⏸️</span>
          <span>
            <strong>Assessment Paused:</strong> Network outage grace policy active. Your remaining time has been frozen. It will resume once the network reconnects.
          </span>
        </div>
      )}
      {isOffline && !isPaused && (
        <div
          style={{
            backgroundColor: '#FEE2E2',
            borderBottom: '1px solid #EF4444',
            color: '#B91C1C',
            padding: '8px 24px',
            fontSize: '13px',
            fontWeight: 600,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            zIndex: 15,
          }}
        >
          <IntegrityIcon size={16} color="#92400E" />
          <span>
            <strong>Network Disconnected:</strong> You are currently offline. Answers are safely preserved locally on your device and will synchronize automatically.
          </span>
        </div>
      )}

      {/* Warnings & Integrity Notices */}
      {tabWarning && (
        <div
          style={{
            backgroundColor: '#FEF3C7',
            borderBottom: '1px solid #FDE68A',
            color: '#92400E',
            padding: '8px 24px',
            fontSize: '13px',
            fontWeight: 600,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            boxSizing: 'border-box',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <IntegrityIcon size={14} color="#92400E" />
            <span>{tabWarning}</span>
          </span>
          <button
            onClick={() => setTabWarning('')}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: '#92400E',
              fontWeight: 700,
              fontSize: '12px',
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {fullscreenWarning && (
        <div
          style={{
            backgroundColor: '#FFFBEB',
            borderBottom: '1px solid #FDE68A',
            color: '#B45309',
            padding: '8px 24px',
            fontSize: '13px',
            fontWeight: 600,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            boxSizing: 'border-box',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <IntegrityIcon size={14} color="#B45309" />
            <span>{fullscreenWarning}</span>
          </span>
          <button
            onClick={handleReenterFullscreen}
            style={{
              padding: '4px 12px',
              background: '#0B2E6F',
              color: '#FFFFFF',
              border: 'none',
              borderRadius: '6px',
              fontWeight: 700,
              fontSize: '12px',
              cursor: 'pointer',
            }}
          >
            Re-enter Fullscreen
          </button>
        </div>
      )}

      {securityWarning && (
        <div
          style={{
            backgroundColor: '#FEF2F2',
            borderBottom: '1px solid #FECACA',
            color: '#B91C1C',
            padding: '8px 24px',
            fontSize: '13px',
            fontWeight: 700,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            boxSizing: 'border-box',
          }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <IntegrityIcon size={14} color="#B91C1C" />
            <span>Security Alert: {securityWarning}</span>
          </span>
          <button
            onClick={() => setSecurityWarning('')}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: '#B91C1C',
              fontWeight: 700,
              fontSize: '12px',
            }}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ─── 2. MAIN WORKSPACE (PDF CODING OR 3-COLUMN MCQ) ─────────── */}
      {isPdfCoding ? (
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            padding: '12px 24px 16px',
            overflow: 'hidden',
            boxSizing: 'border-box',
          }}
        >
          {/* Docked Sentinel Strip for PDF Mode */}
          {!isSimulationMode && proctoringSession && (
            <div style={{ marginBottom: '10px' }}>
              {renderProctoringPanel('strip')}
            </div>
          )}

          {/* PDF Mode Info Bar */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '10px',
              border: '1.5px solid #DDD6FE',
              padding: '10px 16px',
              marginBottom: '12px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '12px',
              boxShadow: '0 2px 8px rgba(124, 58, 237, 0.05)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <span
                style={{
                  backgroundColor: '#EDE9FE',
                  color: '#6D28D9',
                  padding: '4px 10px',
                  borderRadius: '6px',
                  fontWeight: 800,
                  fontSize: '12px',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <OverviewIcon size={13} color="#6D28D9" />
                <span>PDF Coding Assessment Mode</span>
              </span>
              <span style={{ fontSize: '13px', color: '#4B5563' }}>
                Write all solutions on your physical answer paper. No digital code submission is collected.
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  fontSize: '12px',
                  color: '#059669',
                  fontWeight: 700,
                  backgroundColor: '#ECFDF5',
                  padding: '4px 10px',
                  borderRadius: '6px',
                  border: '1px solid #A7F3D0',
                }}
              >
                <IntegrityIcon size={13} color="#059669" />
                <span>Read-Only Question Paper</span>
              </span>
            </div>
          </div>

          {/* Secure Custom PDF.js Viewer */}
          {pdfLoading ? (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                backgroundColor: '#1E293B',
                borderRadius: '12px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                color: '#FFFFFF',
                gap: '12px',
              }}
            >
              <div
                style={{
                  width: '36px',
                  height: '36px',
                  border: '3px solid rgba(255,255,255,0.3)',
                  borderTopColor: '#FFD45C',
                  borderRadius: '50%',
                  animation: 'spin 1s linear infinite',
                }}
              />
              <span style={{ fontSize: '14px', fontWeight: 600 }}>Loading Question Paper PDF...</span>
            </div>
          ) : pdfError ? (
            <div
              style={{
                flex: 1,
                minHeight: 0,
                backgroundColor: '#FFFFFF',
                borderRadius: '12px',
                border: '1px solid #E2E8F0',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                alignItems: 'center',
                padding: '32px',
                textAlign: 'center',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '12px' }}>
                <IntegrityIcon size={32} color="#DC2626" />
              </div>
              <h3 style={{ color: '#DC2626', fontSize: '18px', fontWeight: 800, margin: '0 0 8px' }}>
                Unable to Load Question Paper
              </h3>
              <p style={{ color: '#64748B', fontSize: '13px', maxWidth: '420px', margin: '0 0 16px' }}>
                {pdfError}
              </p>
              <button
                type="button"
                onClick={() => loadPdf()}
                style={{
                  padding: '8px 18px',
                  backgroundColor: '#0B2E6F',
                  color: '#FFFFFF',
                  borderRadius: '8px',
                  border: 'none',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Retry Loading
              </button>
            </div>
          ) : (
            <SecurePdfViewer
              pdfBlob={pdfBlob}
              candidateName={attempt.candidate_name || 'Candidate'}
              candidateIdentifier={attempt.candidate_register_number || attempt.college || ''}
              assessmentCode={attempt.assessment_code}
              attemptId={attempt.id}
              onLoadError={(err) => setPdfError(err)}
            />
          )}
        </div>
      ) : isCodingQuestion ? (
      <div
        data-testid="coding-exam-workbench"
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          padding: isCompactExamLayout ? '8px 10px 10px' : '10px 16px 14px',
          overflow: isCompactExamLayout ? 'auto' : 'hidden',
          boxSizing: 'border-box',
        }}
      >
        {/* Top Coding Navigation Strip (Replaces dual sidebars so coding workspace gets full width & height) */}
        <div
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '10px',
            border: '1px solid #E2E8F0',
            boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
            padding: '7px 12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            position: 'relative',
            flexShrink: 0,
          }}
        >
          {/* Left: Sections, Inline Question Pills, Progress */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
            {sectionsList.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                {sectionsList.map((sec) => {
                  const isActive = activeSectionTab === sec.code;
                  const isCodingSec = sec.code.toUpperCase() === 'CODING';
                  return (
                    <button
                      key={sec.code}
                      type="button"
                      onClick={() => {
                        setActiveSectionTab(sec.code);
                        const firstIdx = attempt.questions.findIndex((q) => q.section_type === sec.code);
                        if (firstIdx !== -1 && currentQ.section_type !== sec.code) {
                          setCurrentIndex(firstIdx);
                        }
                      }}
                      style={{
                        padding: '5px 10px',
                        borderRadius: '7px',
                        border: isActive ? 'none' : '1px solid #CBD5E1',
                        backgroundColor: isActive ? '#1455D9' : '#F8FAFC',
                        color: isActive ? '#FFFFFF' : '#334155',
                        fontSize: '11.5px',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                      }}
                    >
                      <span>{isCodingSec ? '</>' : '◎'}</span>
                      <span>{sec.code}</span>
                      <span style={{ opacity: 0.85, fontSize: '10.5px' }}>({sec.count})</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div style={{ width: '1px', height: '20px', backgroundColor: '#E2E8F0' }} />

            {/* Inline Question Switcher Pills */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                overflowX: 'auto',
                maxWidth: isCompactExamLayout ? '100%' : '420px',
                padding: '1px 0',
              }}
            >
              {effectiveSectionQuestions.map((q, secIdx) => {
                const fullIndex = attempt.questions.findIndex((item) => item.question_order === q.question_order);
                const isSelected = fullIndex === currentIndex;
                const hasAnswer = !!answers[q.question_order];
                const isMarked = !!markedForLater[q.question_order];
                return (
                  <button
                    key={q.question_order}
                    type="button"
                    onClick={() => setCurrentIndex(fullIndex)}
                    title={sectionsList.find((s) => s.code === q.section_type)?.name || `Question ${secIdx + 1}`}
                    style={{
                      padding: '4px 10px',
                      borderRadius: '7px',
                      fontSize: '12px',
                      fontWeight: isSelected ? 700 : 600,
                      border: isSelected
                        ? '1.5px solid #1455D9'
                        : hasAnswer
                        ? '1px solid #86EFAC'
                        : isMarked
                        ? '1px solid #FDE68A'
                        : '1px solid #E2E8F0',
                      backgroundColor: isSelected
                        ? '#EFF6FF'
                        : hasAnswer
                        ? '#ECFDF5'
                        : isMarked
                        ? '#FFFBEB'
                        : '#FFFFFF',
                      color: isSelected
                        ? '#0B2E6F'
                        : hasAnswer
                        ? '#15803D'
                        : isMarked
                        ? '#B45309'
                        : '#475569',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <span>Q{secIdx + 1}</span>
                    {hasAnswer && <CheckIcon size={10} color="#166534" />}
                    {!hasAnswer && isMarked && <span style={{ fontSize: '10px' }}>🔖</span>}
                  </button>
                );
              })}
            </div>

            <span
              data-testid="coding-progress-summary"
              style={{
                fontSize: '11.5px',
                color: '#64748B',
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              Progress: <strong style={{ color: '#0B2E6F' }}>{sectionAnsweredCount}/{effectiveSectionQuestions.length}</strong>
              {sectionsList.length > 1 && (
                <span>
                  {' '}• Overall: <strong style={{ color: '#0B2E6F' }}>{answeredCount}/{totalQuestionsCount}</strong>
                </span>
              )}
            </span>
          </div>

          {/* Right: Question Meta, Save Status, Mark, Overview Popover, Prev / Next */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span data-testid="coding-question-counter" style={{ fontSize: '12px', fontWeight: 700, color: '#0B2E6F' }}>
              Question {questionNumberInSection} of {effectiveSectionQuestions.length}
              {sectionsList.length > 1 ? ` (#${globalQuestionNumber}/${totalQuestionsCount})` : ''}
            </span>

            {questionDifficulty && (
              <span
                data-testid="coding-header-difficulty"
                style={{
                  backgroundColor:
                    questionDifficulty === 'HARD'
                      ? '#FEE2E2'
                      : questionDifficulty === 'MEDIUM'
                      ? '#FEF3C7'
                      : '#DCFCE7',
                  color:
                    questionDifficulty === 'HARD'
                      ? '#B91C1C'
                      : questionDifficulty === 'MEDIUM'
                      ? '#B45309'
                      : '#15803D',
                  fontSize: '11px',
                  fontWeight: 700,
                  padding: '3px 9px',
                  borderRadius: '9999px',
                  border:
                    questionDifficulty === 'HARD'
                      ? '1px solid #FECACA'
                      : questionDifficulty === 'MEDIUM'
                      ? '1px solid #FDE68A'
                      : '1px solid #BBF7D0',
                }}
              >
                {questionDifficulty}
              </span>
            )}

            <span
              data-testid="coding-header-marks"
              style={{
                backgroundColor: '#FEF3C7',
                color: '#B45309',
                fontSize: '11px',
                fontWeight: 700,
                padding: '3px 9px',
                borderRadius: '9999px',
                border: '1px solid #FDE68A',
              }}
            >
              {questionMarksLabel}
            </span>

            {saveStatus[currentQ.question_order] === 'saving' && (
              <span style={{ fontSize: '11px', color: '#D97706', fontWeight: 600 }}>● Saving...</span>
            )}
            {saveStatus[currentQ.question_order] === 'saved' && (
              <span style={{ fontSize: '11px', color: '#16A34A', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                <CheckIcon size={11} color="#16A34A" />
                <span>Saved</span>
              </span>
            )}
            {saveStatus[currentQ.question_order] === 'failed' && (
              <button
                type="button"
                onClick={() => handleRetrySave(currentQ.question_order)}
                style={{
                  fontSize: '11px',
                  color: '#DC2626',
                  fontWeight: 600,
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '3px',
                }}
              >
                <CloseIcon size={11} color="#DC2626" />
                <span>Retry Save</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => handleToggleMarkForLater(currentQ.question_order)}
              style={{
                padding: '4px 10px',
                borderRadius: '7px',
                border: markedForLater[currentQ.question_order]
                  ? '1px solid #F59E0B'
                  : '1px solid #CBD5E1',
                backgroundColor: markedForLater[currentQ.question_order] ? '#FFFBEB' : '#FFFFFF',
                color: markedForLater[currentQ.question_order] ? '#B45309' : '#475569',
                fontSize: '11.5px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              <span
                style={{
                  width: '7px',
                  height: '7px',
                  borderRadius: '2px',
                  backgroundColor: markedForLater[currentQ.question_order] ? '#D97706' : '#94A3B8',
                }}
              />
              <span>{markedForLater[currentQ.question_order] ? 'Marked' : 'Mark'}</span>
            </button>

            <button
              type="button"
              data-testid="coding-palette-toggle"
              onClick={() => setCodingPaletteOpen((prev) => !prev)}
              style={{
                padding: '4px 10px',
                borderRadius: '7px',
                border: codingPaletteOpen ? '1px solid #1455D9' : '1px solid #CBD5E1',
                backgroundColor: codingPaletteOpen ? '#EFF6FF' : '#FFFFFF',
                color: codingPaletteOpen ? '#1455D9' : '#334155',
                fontSize: '11.5px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
              }}
            >
              <OverviewIcon size={12} color={codingPaletteOpen ? '#1455D9' : '#334155'} />
              <span>Overview</span>
            </button>

            <div style={{ width: '1px', height: '20px', backgroundColor: '#E2E8F0' }} />

            <button
              type="button"
              onClick={() => setCurrentIndex((prev) => Math.max(0, prev - 1))}
              disabled={currentIndex === 0}
              style={{
                padding: '5px 11px',
                borderRadius: '7px',
                border: '1px solid #CBD5E1',
                backgroundColor: '#FFFFFF',
                color: '#334155',
                fontSize: '12px',
                fontWeight: 600,
                cursor: currentIndex === 0 ? 'not-allowed' : 'pointer',
                opacity: currentIndex === 0 ? 0.45 : 1,
              }}
            >
              ← Prev
            </button>

            {currentIndex < attempt.questions.length - 1 ? (
              <button
                type="button"
                onClick={() => setCurrentIndex((prev) => prev + 1)}
                style={{
                  padding: '5px 12px',
                  borderRadius: '7px',
                  border: 'none',
                  backgroundColor: '#1455D9',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Next →
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowSubmitModal(true)}
                style={{
                  padding: '5px 12px',
                  borderRadius: '7px',
                  border: 'none',
                  backgroundColor: '#16A34A',
                  color: '#FFFFFF',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '5px',
                }}
              >
                <span>Review &amp; Submit</span>
                <CheckIcon size={13} color="#FFFFFF" />
              </button>
            )}
          </div>

          {/* On-Demand Question Palette & Assessment Overview Popover */}
          {codingPaletteOpen && (
            <div
              data-testid="coding-palette-popover"
              style={{
                position: 'absolute',
                top: 'calc(100% + 6px)',
                right: 0,
                width: '300px',
                maxWidth: 'calc(100vw - 24px)',
                backgroundColor: '#FFFFFF',
                borderRadius: '12px',
                border: '1px solid #E2E8F0',
                boxShadow: '0 16px 36px rgba(15, 23, 42, 0.14)',
                padding: '14px 16px',
                zIndex: 60,
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: '13.5px', color: '#0B2E6F' }}>Question Palette</strong>
                <button
                  type="button"
                  onClick={() => setCodingPaletteOpen(false)}
                  aria-label="Close overview"
                  style={{ background: 'none', border: 'none', fontSize: '15px', cursor: 'pointer', color: '#64748B' }}
                >
                  ✕
                </button>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(5, 1fr)',
                  gap: '6px',
                  maxHeight: '180px',
                  overflowY: 'auto',
                }}
              >
                {effectiveSectionQuestions.map((q, secIdx) => {
                  const fullIndex = attempt.questions.findIndex((item) => item.question_order === q.question_order);
                  const isCurrent = fullIndex === currentIndex;
                  const isAnswered = !!answers[q.question_order];
                  const isMarked = !!markedForLater[q.question_order];
                  return (
                    <button
                      key={q.question_order}
                      type="button"
                      onClick={() => {
                        setCurrentIndex(fullIndex);
                        setCodingPaletteOpen(false);
                      }}
                      style={{
                        height: '32px',
                        borderRadius: '7px',
                        fontSize: '12px',
                        fontWeight: 700,
                        fontFamily: 'monospace',
                        border: isCurrent
                          ? '2px solid #1455D9'
                          : isAnswered
                          ? '1px solid #86EFAC'
                          : isMarked
                          ? '1px solid #93C5FD'
                          : '1px solid #E2E8F0',
                        backgroundColor: isAnswered ? '#DCFCE7' : isMarked ? '#EFF6FF' : '#FFFFFF',
                        color: isAnswered ? '#166534' : isMarked ? '#1D4ED8' : '#475569',
                        cursor: 'pointer',
                      }}
                    >
                      {secIdx + 1}
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  borderTop: '1px solid #E2E8F0',
                  paddingTop: '10px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '6px',
                  fontSize: '12px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#64748B' }}>
                  <span>Total Questions</span>
                  <strong style={{ color: '#0B2E6F' }}>{attempt?.questions?.length || attempt?.total_questions || 0}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#64748B' }}>
                  <span>Answered Overall</span>
                  <strong style={{ color: '#16A34A' }}>{answeredCount}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#64748B' }}>
                  <span>Time Remaining</span>
                  <strong style={{ color: '#0B2E6F' }}>{timerDisplay}</strong>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Docked Non-Overlapping Sentinel Status Strip for Coding Workbench */}
        {!isSimulationMode && proctoringSession && (
          <div>{renderProctoringPanel('strip')}</div>
        )}

        {/* Full-Width Split Coding IDE */}
        <div style={{ flex: 1, minHeight: isCompactExamLayout ? '560px' : 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <CodingPlaygroundPane
            attemptId={attemptId || attempt.id}
            question={currentQ}
            proctoringSessionId={proctoringSession?.id}
            onAnswerSaved={() => {
              setAnswers((prev) => ({ ...prev, [currentQ.question_order]: 'SUBMITTED' }));
              setSaveStatus((prev) => ({ ...prev, [currentQ.question_order]: 'saved' }));
            }}
          />
        </div>
      </div>
      ) : (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: isCompactExamLayout ? 'column' : 'row',
          gap: isCompactExamLayout ? '12px' : '16px',
          padding: isCompactExamLayout ? '10px 12px' : '16px 24px',
          overflowY: isCompactExamLayout ? 'auto' : 'hidden',
          overflowX: 'hidden',
          boxSizing: 'border-box',
        }}
      >
        {isCompactExamLayout && !isSimulationMode && proctoringSession && (
          <div>{renderProctoringPanel('strip')}</div>
        )}

        {/* ─── COLUMN 1: LEFT SECTION & QUESTION LIST (responsive width) ─ */}
        <aside
          data-testid="mcq-sidebar"
          style={{
            width: isCompactExamLayout ? '100%' : 'clamp(236px, 20vw, 276px)',
            minWidth: isCompactExamLayout ? 0 : '236px',
            maxWidth: isCompactExamLayout ? '100%' : '276px',
            minHeight: 0,
            maxHeight: isCompactExamLayout ? '340px' : '100%',
            flexShrink: 0,
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            border: '1px solid rgba(245, 184, 61, 0.28)',
            boxShadow: '0 4px 16px -2px rgba(11, 46, 111, 0.05)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          }}
        >
          {/* Top: Section Switcher Tabs (wraps cleanly into 2-column grid and scrolls vertically for 3+ sections) */}
          <div
            data-testid="mcq-section-switcher"
            style={{
              padding: '10px 12px',
              borderBottom: '1px solid #FAF7F3',
              display: 'grid',
              gridTemplateColumns: sectionsList.length <= 1 ? 'minmax(0, 1fr)' : 'repeat(2, minmax(0, 1fr))',
              gap: '8px',
              flexShrink: 0,
              maxHeight: isCompactExamLayout ? '108px' : 'min(220px, 34vh)',
              overflowY: 'auto',
              overscrollBehavior: 'contain',
            }}
          >
            {sectionsList.length > 0 ? (
              sectionsList.map((sec) => {
                const isActive = activeSectionTab === sec.code;
                const isCoding = sec.code.toUpperCase() === 'CODING';
                return (
                  <button
                    key={sec.code}
                    data-testid={`mcq-section-tab-${sec.code}`}
                    onClick={() => {
                      setActiveSectionTab(sec.code);
                      const firstIdx = attempt.questions.findIndex((q) => q.section_type === sec.code);
                      if (firstIdx !== -1 && currentQ.section_type !== sec.code) {
                        setCurrentIndex(firstIdx);
                      }
                    }}
                    title={sec.name || sec.code}
                    style={{
                      minWidth: 0,
                      padding: '8px 6px',
                      borderRadius: '8px',
                      border: isActive ? 'none' : '1px solid #E2E8F0',
                      backgroundColor: isActive ? '#1455B8' : '#FFFFFF',
                      color: isActive ? '#FFFFFF' : '#475569',
                      cursor: 'pointer',
                      textAlign: 'center',
                      transition: 'all 0.15s ease',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <div
                      style={{
                        width: '100%',
                        minWidth: 0,
                        fontSize: '12px',
                        fontWeight: 700,
                        lineHeight: 1.25,
                        whiteSpace: 'normal',
                        overflowWrap: 'anywhere',
                        wordBreak: 'break-word',
                      }}
                    >
                      <span style={{ marginRight: '4px' }}>{isCoding ? '</>' : '🎯'}</span>
                      <span>{sec.code}</span>
                    </div>
                    <div
                      style={{
                        fontSize: '10px',
                        color: isActive ? '#E0E7FF' : '#94A3B8',
                        marginTop: '2px',
                      }}
                    >
                      {sec.count} Questions
                    </div>
                  </button>
                );
              })
            ) : (
              <button
                style={{
                  padding: '8px 6px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#1455B8',
                  color: '#FFFFFF',
                  textAlign: 'center',
                }}
              >
                Questions
              </button>
            )}
          </div>

          {/* Section Progress Bar */}
          <div style={{ padding: '10px 14px', borderBottom: '1px solid #FAF7F3', flexShrink: 0 }}>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: '11px',
                fontWeight: 600,
                color: '#6B7280',
                marginBottom: '6px',
              }}
            >
              <span>Section Progress</span>
              <strong style={{ color: '#0B2E6F' }}>
                {sectionAnsweredCount} / {sectionQuestions.length}
              </strong>
            </div>
            <div
              style={{
                width: '100%',
                height: '5px',
                backgroundColor: '#F1F5F9',
                borderRadius: '9999px',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  height: '100%',
                  width: `${(sectionAnsweredCount / (sectionQuestions.length || 1)) * 100}%`,
                  backgroundColor: '#1455B8',
                  borderRadius: '9999px',
                  transition: 'width 0.2s ease',
                }}
              />
            </div>
          </div>

          {/* Questions Vertical List */}
          <div
            data-testid="mcq-question-list"
            style={{
              flex: 1,
              minHeight: isCompactExamLayout ? '110px' : 0,
              overflowY: 'auto',
              overscrollBehavior: 'contain',
              padding: '6px 8px',
              display: 'flex',
              flexDirection: 'column',
              gap: '2px',
            }}
          >
            {sectionQuestions.map((q, secIdx) => {
              const fullIndex = attempt.questions.findIndex((item) => item.question_order === q.question_order);
              const isSelected = fullIndex === currentIndex;
              const hasAnswer = !!answers[q.question_order];
              const isMarked = !!markedForLater[q.question_order];

              return (
                <button
                  key={q.question_order}
                  onClick={() => setCurrentIndex(fullIndex)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    padding: '7px 10px',
                    borderRadius: '8px',
                    border: 'none',
                    borderLeft: isSelected ? '3.5px solid #16A34A' : '3.5px solid transparent',
                    backgroundColor: isSelected
                      ? '#F0FDF4'
                      : 'transparent',
                    cursor: 'pointer',
                    textAlign: 'left',
                    transition: 'all 0.1s ease',
                    boxSizing: 'border-box',
                  }}
                >
                  {/* Question Number e.g. Q1 */}
                  <span
                    style={{
                      fontSize: '12px',
                      fontWeight: isSelected ? 800 : 700,
                      color: isSelected ? '#166534' : '#1F2937',
                      minWidth: '28px',
                      flexShrink: 0,
                    }}
                  >
                    Q{secIdx + 1}
                  </span>

                  {/* Status Indicator Icon */}
                  <span style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                    {hasAnswer ? (
                      <span
                        style={{
                          width: '16px',
                          height: '16px',
                          borderRadius: '50%',
                          backgroundColor: '#16A34A',
                          color: '#FFFFFF',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '10px',
                          fontWeight: 800,
                        }}
                      >
                        <CheckIcon size={10} color="#FFFFFF" />
                      </span>
                    ) : isMarked ? (
                      <span
                        style={{
                          width: '10px',
                          height: '10px',
                          borderRadius: '3px',
                          backgroundColor: '#D97706',
                        }}
                      />
                    ) : (
                      <span
                        style={{
                          width: '14px',
                          height: '14px',
                          borderRadius: '50%',
                          border: '1.5px solid #CBD5E1',
                          backgroundColor: '#FFFFFF',
                        }}
                      />
                    )}
                  </span>

                  {/* Category / Topic Name */}
                  <span
                    style={{
                      fontSize: '11px',
                      color: isSelected ? '#15803D' : '#64748B',
                      fontWeight: isSelected ? 700 : 500,
                      minWidth: 0,
                      whiteSpace: 'normal',
                      overflowWrap: 'break-word',
                      lineHeight: 1.25,
                      flex: 1,
                    }}
                    title={sectionsList.find((s) => s.code === q.section_type)?.name || q.section_type || 'General'}
                  >
                    {sectionsList.find((s) => s.code === q.section_type)?.name || q.section_type || 'General'}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Bottom Legend */}
          <div
            style={{
              flexShrink: 0,
              padding: '10px 12px',
              borderTop: '1px solid #FAF7F3',
              backgroundColor: '#FAF7F3',
              display: 'flex',
              flexDirection: 'column',
              gap: '4px',
              fontSize: '10px',
              color: '#64748B',
              fontWeight: 600,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  backgroundColor: '#16A34A',
                }}
              />
              <span>Answered</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '50%',
                  border: '1px solid #94A3B8',
                  backgroundColor: '#FFFFFF',
                }}
              />
              <span>Not Answered</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span
                style={{
                  width: '8px',
                  height: '8px',
                  borderRadius: '2px',
                  backgroundColor: '#D97706',
                }}
              />
              <span>Marked for Later</span>
            </div>
          </div>
        </aside>

        {/* ─── COLUMN 2: CENTER WORKSPACE (ACTIVE QUESTION) ─────────────── */}
        <main
          style={{
            flex: isCompactExamLayout ? '1 0 auto' : 1,
            minWidth: 0,
            minHeight: isCompactExamLayout ? '620px' : 0,
            width: isCompactExamLayout ? '100%' : undefined,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            overflow: 'hidden',
          }}
        >
          {/* Question Card Box */}
          <div
            style={{
              flex: 1,
              minHeight: 0,
              backgroundColor: '#FFFFFF',
              borderRadius: '14px',
              border: '1px solid rgba(245, 184, 61, 0.28)',
              boxShadow: '0 4px 16px -2px rgba(11, 46, 111, 0.05)',
              display: 'flex',
              flexDirection: 'column',
              padding: currentQ.programming_details ? '14px 18px' : '24px 28px',
              boxSizing: 'border-box',
              overflow: 'hidden',
            }}
          >
            {/* Header: Question Number & Pills */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: currentQ.programming_details ? '10px' : '16px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '14px', fontWeight: 800, color: '#0B2E6F' }}>
                  Question {questionNumberInSection} of {sectionQuestions.length}
                </span>
                <span
                  style={{
                    backgroundColor: '#EBF3FC',
                    color: '#1455B8',
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '3px 10px',
                    borderRadius: '9999px',
                  }}
                >
                  {sectionsList.find((s) => s.code === currentQ.section_type)?.name || currentQ.section_type || 'General'}
                </span>

                {/* Save Status pill */}
                {saveStatus[currentQ.question_order] === 'saving' && (
                  <span style={{ fontSize: '11px', color: '#D97706', fontWeight: 600 }}>
                    ● Saving...
                  </span>
                )}
                {saveStatus[currentQ.question_order] === 'saved' && (
                  <span style={{ fontSize: '11px', color: '#16A34A', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                    <CheckIcon size={11} color="#16A34A" />
                    <span>Saved</span>
                  </span>
                )}
                {saveStatus[currentQ.question_order] === 'failed' && (
                  <button
                    onClick={() => handleRetrySave(currentQ.question_order)}
                    style={{
                      fontSize: '11px',
                      color: '#DC2626',
                      fontWeight: 600,
                      background: 'none',
                      border: 'none',
                      cursor: 'pointer',
                      textDecoration: 'underline',
                    }}
                  >
                    ✕ Save failed (Retry)
                  </button>
                )}
              </div>

              {/* Marks & Difficulty Badges */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {questionDifficulty && (
                  <div
                    style={{
                      backgroundColor:
                        questionDifficulty === 'HARD'
                          ? '#FEE2E2'
                          : questionDifficulty === 'MEDIUM'
                          ? '#FEF3C7'
                          : '#DCFCE7',
                      color:
                        questionDifficulty === 'HARD'
                          ? '#B91C1C'
                          : questionDifficulty === 'MEDIUM'
                          ? '#B45309'
                          : '#15803D',
                      fontSize: '11px',
                      fontWeight: 800,
                      padding: '4px 10px',
                      borderRadius: '9999px',
                      border:
                        questionDifficulty === 'HARD'
                          ? '1px solid #FECACA'
                          : questionDifficulty === 'MEDIUM'
                          ? '1px solid #FDE68A'
                          : '1px solid #BBF7D0',
                    }}
                  >
                    {questionDifficulty}
                  </div>
                )}
                <div
                  style={{
                    backgroundColor: '#FEF3C7',
                    color: '#B45309',
                    fontSize: '11px',
                    fontWeight: 800,
                    padding: '4px 10px',
                    borderRadius: '9999px',
                    border: '1px solid rgba(245, 184, 61, 0.3)',
                  }}
                >
                  {questionMarksLabel}
                </div>
              </div>
            </div>

            {(() => {
              const isCodingQ = Boolean(
                currentQ.programming_details ||
                  (currentQ.section_type === 'CODING' && (!currentQ.options || currentQ.options.length === 0))
              );
              if (isCodingQ) {
                return (
                  <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <CodingPlaygroundPane
                      attemptId={attemptId || attempt.id}
                      question={currentQ}
                      proctoringSessionId={proctoringSession?.id}
                      onAnswerSaved={() => {
                        setAnswers((prev) => ({ ...prev, [currentQ.question_order]: 'SUBMITTED' }));
                        setSaveStatus((prev) => ({ ...prev, [currentQ.question_order]: 'saved' }));
                      }}
                    />
                  </div>
                );
              }
              return (
                <>
                  {/* Question Text / Problem Prompt */}
                  <div
                    style={{
                      fontSize: '18px',
                      fontWeight: 700,
                      color: '#111111',
                      lineHeight: 1.5,
                      marginBottom: '24px',
                      whiteSpace: 'pre-wrap',
                      userSelect: 'none',
                    }}
                  >
                    {currentQ.prompt}
                  </div>
                  <div
                    style={{
                      flex: 1,
                      minHeight: 0,
                      overflowY: 'auto',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                      paddingRight: '4px',
                    }}
                  >
                    {currentQ.options?.map((opt) => {
                      const isSelected = answers[currentQ.question_order] === opt.key;
                      return (
                        <div
                          key={opt.key}
                          onClick={() => handleSelectOption(currentQ.question_order, opt.key)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '14px',
                            padding: '13px 18px',
                            borderRadius: '12px',
                            border: isSelected
                              ? '2px solid #1455B8'
                              : '1.5px solid #E2E8F0',
                            backgroundColor: isSelected ? '#EFF6FF' : '#FFFFFF',
                            cursor: submitting ? 'not-allowed' : 'pointer',
                            transition: 'all 0.12s ease',
                            boxSizing: 'border-box',
                          }}
                        >
                          {/* Radio Circle */}
                          <div
                            style={{
                              width: '18px',
                          height: '18px',
                          borderRadius: '50%',
                          border: isSelected ? '5px solid #1455B8' : '2px solid #94A3B8',
                          backgroundColor: '#FFFFFF',
                          boxSizing: 'border-box',
                          flexShrink: 0,
                        }}
                      />

                      {/* Letter Badge (A, B, C, D) */}
                      <div
                        style={{
                          width: '28px',
                          height: '28px',
                          borderRadius: '50%',
                          backgroundColor: isSelected ? '#1455B8' : '#F1F5F9',
                          color: isSelected ? '#FFFFFF' : '#475569',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 800,
                          fontSize: '13px',
                          flexShrink: 0,
                        }}
                      >
                        {opt.key}
                      </div>

                      {/* Option Text */}
                      <div
                        style={{
                          fontSize: '15px',
                          color: '#111111',
                          fontWeight: isSelected ? 600 : 500,
                          lineHeight: 1.4,
                        }}
                      >
                        {opt.text}
                      </div>
                    </div>
                  );
                })}
                  </div>
                </>
              );
            })()}

            {/* Actions Row Below Options (Mark for Later & Clear Answer) */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginTop: currentQ.programming_details ? '10px' : '20px',
                paddingTop: currentQ.programming_details ? '10px' : '14px',
                borderTop: '1px solid #FAF7F3',
              }}
            >
              {/* Mark for Later Button */}
              <button
                onClick={() => handleToggleMarkForLater(currentQ.question_order)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '8px 16px',
                  borderRadius: '8px',
                  border: markedForLater[currentQ.question_order]
                    ? '1.5px solid #F59E0B'
                    : '1.5px solid #CBD5E1',
                  backgroundColor: markedForLater[currentQ.question_order]
                    ? '#FFFBEB'
                    : '#FFFFFF',
                  color: markedForLater[currentQ.question_order] ? '#D97706' : '#374151',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  transition: 'all 0.15s ease',
                }}
              >
                <span>🔖</span>
                <span>
                  {markedForLater[currentQ.question_order]
                    ? 'Marked for Later'
                    : 'Mark for Later'}
                </span>
              </button>

              {/* Clear Answer Button */}
              {answers[currentQ.question_order] && (
                <button
                  onClick={() => handleClearAnswer(currentQ.question_order)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 14px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: '#6B7280',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    transition: 'color 0.15s ease',
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.color = '#DC2626')}
                  onMouseLeave={(e) => (e.currentTarget.style.color = '#6B7280')}
                >
                  <span>🔄</span>
                  <span>Clear Answer</span>
                </button>
              )}
            </div>
          </div>

          {/* Navigation Controls Bar Below Question Card (Previous & Next) */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginTop: '12px',
              padding: '0 4px',
            }}
          >
            {/* Previous Button */}
            <button
              onClick={() => setCurrentIndex((prev) => Math.max(0, prev - 1))}
              disabled={currentIndex === 0}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                padding: '11px 24px',
                borderRadius: '8px',
                border: '1.5px solid #CBD5E1',
                backgroundColor: '#FFFFFF',
                color: '#334155',
                fontSize: '14px',
                fontWeight: 700,
                cursor: currentIndex === 0 ? 'not-allowed' : 'pointer',
                opacity: currentIndex === 0 ? 0.45 : 1,
                boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
              }}
            >
              <span>←</span>
              <span>Previous</span>
            </button>

            {/* Next or Finish Button */}
            {currentIndex < attempt.questions.length - 1 ? (
              <button
                onClick={() => setCurrentIndex((prev) => prev + 1)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '11px 28px',
                  borderRadius: '8px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #0B2E6F 0%, #1455B8 100%)',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  boxShadow: '0 4px 10px rgba(11, 46, 111, 0.2)',
                }}
              >
                <span>Next Question</span>
                <span>→</span>
              </button>
            ) : (
              <button
                onClick={() => setShowSubmitModal(true)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '8px',
                  padding: '11px 28px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#16A34A',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  boxShadow: '0 4px 10px rgba(22, 163, 74, 0.25)',
                }}
              >
                <span>Review &amp; Submit Test</span>
                <CheckIcon size={14} color="#FFFFFF" />
              </button>
            )}
          </div>
        </main>

        {/* ─── COLUMN 3: RIGHT SENTINEL MONITOR, PALETTE & OVERVIEW ──── */}
        <aside
          data-testid="exam-right-sidebar"
          style={{
            width: isCompactExamLayout ? '100%' : '244px',
            minWidth: isCompactExamLayout ? 0 : '244px',
            maxWidth: isCompactExamLayout ? '100%' : '244px',
            flexShrink: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            overflowY: isCompactExamLayout ? 'visible' : 'auto',
            overflowX: 'hidden',
          }}
        >
          {/* Docked Sentinel Camera & Proctoring Monitor (Dedicated Card Above Question Palette) */}
          {!isCompactExamLayout && renderProctoringPanel('sidebar')}

          {/* Card 1: Question Palette */}
          <div
            data-testid="question-palette-card"
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '14px',
              border: '1px solid rgba(245, 184, 61, 0.28)',
              boxShadow: '0 4px 16px -2px rgba(11, 46, 111, 0.05)',
              padding: '14px 16px',
              display: 'flex',
              flexDirection: 'column',
              flex: isCompactExamLayout ? undefined : '1 1 auto',
              minHeight: isCompactExamLayout ? undefined : '160px',
            }}
          >
            {/* Header: Title and Grid Icon */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '10px',
              }}
            >
              <h2 style={{ fontSize: '14px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                Question Palette
              </h2>
              <OverviewIcon size={15} color="#64748B" />
            </div>

            {/* Palette Legend */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: '10px',
                color: '#64748B',
                fontWeight: 600,
                marginBottom: '12px',
                paddingBottom: '8px',
                borderBottom: '1px solid #FAF7F3',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    backgroundColor: '#16A34A',
                  }}
                />
                <span>Answered</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <span
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    border: '1px solid #CBD5E1',
                    backgroundColor: '#FFFFFF',
                  }}
                />
                <span>Not Answered</span>
              </div>
            </div>

            {/* 5x5 Numbers Grid for active section */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                display: 'grid',
                gridTemplateColumns: 'repeat(5, 1fr)',
                gap: '6px',
                alignContent: 'start',
              }}
            >
              {sectionQuestions.map((q, secIdx) => {
                const fullIndex = attempt.questions.findIndex(
                  (item) => item.question_order === q.question_order
                );
                const isCurrent = fullIndex === currentIndex;
                const isAnswered = !!answers[q.question_order];
                const isMarked = !!markedForLater[q.question_order];

                // Exact Mockup Styling:
                // - Answered: green background, green border, dark green text
                // - Marked: light blue background, blue border, bookmark badge
                // - Not answered: white background, gray border, gray text
                let bg = '#FFFFFF';
                let border = '1px solid #E2E8F0';
                let color = '#475569';

                if (isAnswered) {
                  bg = '#DCFCE7';
                  border = '1px solid #86EFAC';
                  color = '#166534';
                } else if (isMarked) {
                  bg = '#EFF6FF';
                  border = '1.5px solid #93C5FD';
                  color = '#1D4ED8';
                }

                if (isCurrent) {
                  border = '2px solid #0B2E6F';
                }

                return (
                  <button
                    key={q.question_order}
                    onClick={() => setCurrentIndex(fullIndex)}
                    style={{
                      height: '34px',
                      borderRadius: '8px',
                      fontSize: '12px',
                      fontWeight: isCurrent ? 800 : 700,
                      fontFamily: 'monospace',
                      border,
                      backgroundColor: bg,
                      color,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      position: 'relative',
                      padding: 0,
                      transition: 'all 0.1s ease',
                    }}
                  >
                    <span>{secIdx + 1}</span>
                    {isMarked && (
                      <span
                        style={{
                          position: 'absolute',
                          top: '3px',
                          right: '3px',
                          width: '6px',
                          height: '6px',
                          borderRadius: '2px',
                          backgroundColor: '#D97706',
                        }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Card 2: Assessment Overview (Mockup Table) */}
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '14px',
              border: '1px solid rgba(245, 184, 61, 0.28)',
              boxShadow: '0 4px 16px -2px rgba(11, 46, 111, 0.05)',
              padding: '14px 16px',
              flexShrink: 0,
            }}
          >
            {/* Header with Compass/Target icon */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                marginBottom: '12px',
              }}
            >
              <span
                style={{
                  width: '22px',
                  height: '22px',
                  borderRadius: '50%',
                  backgroundColor: '#FEF3C7',
                  color: '#B45309',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <TargetIcon size={13} color="#B45309" />
              </span>
              <h3 style={{ fontSize: '13px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                Assessment Overview
              </h3>
            </div>

            {/* Metadata Rows */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#64748B' }}>
                <span>Total Questions</span>
                <strong style={{ color: '#0B2E6F' }}>{attempt?.questions?.length || attempt?.total_questions || 0}</strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#64748B' }}>
                <span>Total Marks</span>
                <strong style={{ color: '#0B2E6F' }}>
                  {(attempt?.questions || []).reduce((acc, q) => acc + (Number(q.marks) || 1), 0) || attempt?.total_questions || 0}
                </strong>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#64748B' }}>
                <span>Time Duration</span>
                <strong style={{ color: '#0B2E6F' }}>{Math.max(1, Math.round((attempt?.remaining_seconds || 3600) / 60))} Minutes</strong>
              </div>
            </div>
          </div>
        </aside>
      </div>
      )}

      {/* ─── 3. SUBMISSION CONFIRMATION MODAL ─────────────────────────── */}
      {showSubmitModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(11, 46, 111, 0.45)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            zIndex: 100,
          }}
        >
          <div
            style={{
              maxWidth: '460px',
              width: '100%',
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              padding: '28px',
              boxShadow: '0 20px 30px -10px rgba(11, 46, 111, 0.15)',
              border: '1px solid rgba(245, 184, 61, 0.3)',
            }}
          >
            <h3
              style={{
                fontSize: '18px',
                fontWeight: 800,
                margin: '0 0 10px 0',
                color: '#0B2E6F',
              }}
            >
              Confirm Final Submission
            </h3>
            {isPdfCoding ? (
              <>
                <p
                  style={{
                    fontSize: '14px',
                    color: '#4B5563',
                    marginBottom: '16px',
                    lineHeight: 1.5,
                  }}
                >
                  Please ensure you have written all your code and answers on your physical paper answer sheets. Once submitted, your online session will conclude and your timer will stop.
                </p>
                <div
                  style={{
                    backgroundColor: '#EDE9FE',
                    borderRadius: '8px',
                    padding: '12px 16px',
                    marginBottom: '20px',
                    fontSize: '13px',
                    color: '#5B21B6',
                    textAlign: 'center',
                    fontWeight: 600,
                  }}
                >
                  ✍️ Hand in your physical answer sheet to the invigilator after submitting.
                </div>
              </>
            ) : (
              <>
                <p
                  style={{
                    fontSize: '14px',
                    color: '#4B5563',
                    marginBottom: '16px',
                    lineHeight: 1.5,
                  }}
                >
                  You have answered <strong>{answeredCount}</strong> of{' '}
                  {attempt?.questions?.length || attempt?.total_questions || 50} questions (
                  <strong>
                    {Math.max(
                      0,
                      (attempt?.questions?.length || attempt?.total_questions || 50) - answeredCount
                    )}
                  </strong>{' '}
                  unattempted). Once submitted, answers cannot be modified. Are you sure you wish to
                  finalize your assessment?
                </p>

                <div
                  style={{
                    backgroundColor: '#FAF7F3',
                    borderRadius: '8px',
                    padding: '12px 16px',
                    marginBottom: '20px',
                    fontSize: '12px',
                    color: '#374151',
                    display: 'flex',
                    justifyContent: 'space-around',
                  }}
                >
                  <div>
                    Answered: <strong style={{ color: '#16A34A' }}>{answeredCount}</strong>
                  </div>
                  <div>
                    Pending: <strong style={{ color: '#D97706' }}>{Math.max(0, (attempt?.questions?.length || attempt?.total_questions || 0) - answeredCount)}</strong>
                  </div>
                  <div>
                    Bookmarked:{' '}
                    <strong style={{ color: '#1455B8' }}>
                      {Object.values(markedForLater).filter(Boolean).length}
                    </strong>
                  </div>
                </div>
              </>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                onClick={() => setShowSubmitModal(false)}
                disabled={submitting}
                style={{
                  padding: '9px 18px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#374151',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Return to Test
              </button>
              <button
                onClick={handleConfirmSubmit}
                disabled={submitting}
                style={{
                  padding: '9px 20px',
                  borderRadius: '8px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #16A34A 0%, #15803D 100%)',
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: '13px',
                  cursor: submitting ? 'not-allowed' : 'pointer',
                }}
              >
                {submitting ? (isPdfCoding ? 'Finalizing Session...' : 'Submitting & Scoring...') : (isPdfCoding ? 'Yes, Finish Assessment' : 'Yes, Submit Test')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── 4. TERMINAL NOTICE OVERLAY (TAB EXCEEDED OR TIMEOUT) ──────── */}
      {terminalNotice && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(11, 46, 111, 0.75)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            zIndex: 1000,
          }}
        >
          <div
            style={{
              maxWidth: '480px',
              width: '100%',
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              padding: '32px',
              textAlign: 'center',
              boxShadow: '0 25px 40px -10px rgba(0, 0, 0, 0.25)',
              border: '1px solid rgba(245, 184, 61, 0.4)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '12px' }}>
              <IntegrityIcon size={36} color="#DC2626" />
            </div>
            <h3
              style={{
                fontSize: '18px',
                fontWeight: 800,
                margin: '0 0 10px 0',
                color: '#991B1B',
              }}
            >
              Assessment Automatically Submitted
            </h3>
            <p
              style={{
                fontSize: '14px',
                color: '#374151',
                lineHeight: 1.6,
                marginBottom: '20px',
              }}
            >
              {terminalNotice}
            </p>
            <div style={{ fontSize: '13px', color: '#6B7280', fontWeight: 600 }}>
              Redirecting to assessment results scorecard...
            </div>
          </div>
        </div>
      )}

      {/* ─── 5. LEAVE ASSESSMENT CONFIRMATION MODAL (BACK / FORWARD GUARD) ── */}
      {showLeaveConfirmModal && !submitting && !terminalNotice && !isSimulationMode && (
        <div
          data-testid="leave-exam-confirm-modal"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(11, 46, 111, 0.82)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10050,
            padding: '24px',
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              padding: '28px',
              maxWidth: '460px',
              width: '100%',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
              border: '2px solid #F5B83D',
            }}
          >
            <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 10px' }}>
              Leave Assessment?
            </h3>
            <p style={{ fontSize: '13.5px', color: '#475569', lineHeight: 1.6, margin: '0 0 20px' }}>
              Browser Back/Forward navigation is locked while your assessment is active. Stay to keep your saved progress, or submit and finalize your assessment now.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                data-testid="stay-in-exam-btn"
                onClick={() => setShowLeaveConfirmModal(false)}
                style={{
                  padding: '9px 18px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#0B2E6F',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Stay in Assessment
              </button>
              <button
                type="button"
                data-testid="confirm-exit-exam-btn"
                onClick={handleConfirmSubmit}
                style={{
                  padding: '9px 18px',
                  borderRadius: '8px',
                  border: 'none',
                  backgroundColor: '#DC2626',
                  color: '#FFFFFF',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Submit &amp; Exit Assessment
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── 6. FULL-SCREEN ENFORCEMENT MODAL ───────────────────────── */}
      {!isFullscreen && !submitting && !terminalNotice && !loading && !isSimulationMode && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(11, 46, 111, 0.88)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 999,
            padding: '24px',
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              padding: '36px 32px',
              maxWidth: '500px',
              width: '100%',
              textAlign: 'center',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.3)',
              border: '2px solid #F5B83D',
            }}
          >
            <div
              style={{
                width: '60px',
                height: '60px',
                borderRadius: '50%',
                backgroundColor: '#EFF6FF',
                color: '#1455B8',
                fontSize: '28px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 18px',
                fontWeight: 900,
              }}
            >
              ⛶
            </div>
            <h2 style={{ fontSize: '20px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 10px' }}>
              Full-Screen Mode Required
            </h2>
            <p style={{ fontSize: '14px', color: '#475569', lineHeight: 1.6, margin: '0 0 24px' }}>
              To ensure examination security, this assessment must be completed in full-screen mode.
              Please click below to enter full-screen and continue your assessment.
            </p>
            <button
              onClick={handleReenterFullscreen}
              style={{
                width: '100%',
                padding: '13px 24px',
                backgroundColor: '#1455B8',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '10px',
                fontSize: '15px',
                fontWeight: 800,
                cursor: 'pointer',
                boxShadow: '0 4px 14px rgba(20, 85, 184, 0.35)',
                transition: 'background-color 0.15s ease',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#0B2E6F')}
              onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = '#1455B8')}
            >
              Enter Full-Screen Mode
            </button>
            <p style={{ fontSize: '12px', color: '#94A3B8', margin: '14px 0 0', lineHeight: 1.4 }}>
              If your browser restricts automatic full-screen, press <kbd style={{ padding: '2px 6px', background: '#F1F5F9', border: '1px solid #CBD5E1', borderRadius: '4px', fontWeight: 700 }}>F11</kbd> on your keyboard.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}

export function AssessmentExamPage() {
  const [searchParams] = useSearchParams();
  const isSimulationMode = searchParams.get('simulation') === 'true';
  return (
    <DeviceCompatibilityGate bypass={isSimulationMode} contextLabel="Live Examination">
      <AssessmentExamPageContent />
    </DeviceCompatibilityGate>
  );
}
