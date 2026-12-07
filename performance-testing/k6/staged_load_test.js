import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// ============================================================================
// CSL ASSESSMENT PLATFORM — STAGED CONCURRENCY & WORKFLOW LOAD SUITE
// Supports profiles: smoke | 10 | 25 | 50 | 100 | 250 | 500 | 750 | 1000
// Scenarios: Python candidates (50%) + Java candidates (50%) simultaneously
// ============================================================================

const TARGET_URL = (__ENV.TARGET_URL || 'http://127.0.0.1:8010').replace(/\/$/, '');
const PROFILE = String(__ENV.PROFILE || 'smoke').toLowerCase();
const MODE = String(__ENV.MODE || 'standard').toLowerCase(); // standard | sustained | burst_login | concurrent_answers
const HOLD_DURATION = String(__ENV.HOLD_DURATION || '20m');
const COLLEGE_ID = String(__ENV.COLLEGE_ID || '1');
const DEPARTMENT_ID = __ENV.DEPARTMENT_ID ? Number(__ENV.DEPARTMENT_ID) : undefined;
const SECTION_ID = __ENV.SECTION_ID ? Number(__ENV.SECTION_ID) : undefined;
const PYTHON_ASSESSMENT_ID = __ENV.PYTHON_ASSESSMENT_ID || '';
const JAVA_ASSESSMENT_ID = __ENV.JAVA_ASSESSMENT_ID || '';
const THINK_SCALE = Number(__ENV.THINK_SCALE || (MODE === 'sustained' ? '1.0' : '0.05'));
const DISTRIBUTE_IP = __ENV.DISTRIBUTE_IP === '1';

if (!PYTHON_ASSESSMENT_ID || !JAVA_ASSESSMENT_ID) {
  throw new Error('Both PYTHON_ASSESSMENT_ID and JAVA_ASSESSMENT_ID are required.');
}

// Custom Telemetry & Functional Integrity Metrics
const failedRequests = new Rate('failed_requests');
const functionalErrors = new Counter('functional_integrity_errors');
const crossCandidateLeaks = new Counter('cross_candidate_leaks');
const answerSaveErrors = new Counter('answer_save_errors');
const finalizeErrors = new Counter('finalize_errors');
const recoveryErrors = new Counter('recovery_errors');
const status429Count = new Counter('http_429_throttled');
const status5xxCount = new Counter('http_5xx_errors');

const registrationDuration = new Trend('registration_duration', true);
const authLoginDuration = new Trend('auth_login_duration', true);
const assessmentDiscoveryDuration = new Trend('assessment_discovery_duration', true);
const assessmentStartDuration = new Trend('assessment_start_duration', true);
const attemptStateDuration = new Trend('attempt_state_duration', true);
const saveAnswerDuration = new Trend('save_answer_duration', true);
const evalCasesDuration = new Trend('eval_cases_duration', true);
const codeSubmitDuration = new Trend('code_submit_duration', true);
const heartbeatDuration = new Trend('heartbeat_duration', true);
const integrityEventDuration = new Trend('integrity_event_duration', true);
const proctoringEventDuration = new Trend('proctoring_event_duration', true);
const sessionRecoveryDuration = new Trend('session_recovery_duration', true);
const finalizeDuration = new Trend('finalize_duration', true);
const resultDuration = new Trend('result_duration', true);

const pythonCompleted = new Counter('python_journeys_completed');
const javaCompleted = new Counter('java_journeys_completed');

const PROFILE_VUS = {
  smoke: 2,     // 1 Python + 1 Java
  '10': 10,     // 5 Python + 5 Java
  '25': 25,     // 13 Python + 12 Java
  '50': 50,     // 25 Python + 25 Java
  '100': 100,   // 50 Python + 50 Java
  '150': 150,   // 75 Python + 75 Java
  '200': 200,   // 100 Python + 100 Java
  '250': 250,   // 125 Python + 125 Java
  '500': 500,   // 250 Python + 250 Java
  '750': 750,   // 375 Python + 375 Java
  '1000': 1000, // 500 Python + 500 Java
};

if (!(PROFILE in PROFILE_VUS)) {
  throw new Error(`Unsupported PROFILE='${PROFILE}'. Use one of: ${Object.keys(PROFILE_VUS).join(', ')}`);
}

const TOTAL_VUS = PROFILE_VUS[PROFILE];
const PY_VUS = Math.ceil(TOTAL_VUS / 2);
const JAVA_VUS = Math.floor(TOTAL_VUS / 2);

function buildStages(targetVus) {
  if (PROFILE === 'smoke') {
    return [
      { duration: '2s', target: targetVus },
      { duration: '5s', target: targetVus },
      { duration: '1s', target: 0 },
    ];
  }
  if (MODE === 'sustained') {
    return [
      { duration: '30s', target: targetVus },
      { duration: HOLD_DURATION, target: targetVus },
      { duration: '15s', target: 0 },
    ];
  }
  if (MODE === 'burst_login') {
    return [
      { duration: '3s', target: targetVus },
      { duration: '15s', target: targetVus },
      { duration: '3s', target: 0 },
    ];
  }
  const rampSec = Math.max(6, Math.min(20, Math.ceil(targetVus / 25)));
  const holdSec = TOTAL_VUS >= 500 ? 25 : 20;
  return [
    { duration: `${rampSec}s`, target: targetVus },
    { duration: `${holdSec}s`, target: targetVus },
    { duration: '5s', target: 0 },
  ];
}

export const options = {
  scenarios:
    PROFILE === 'smoke'
      ? {
          python_candidates: {
            executor: 'per-vu-iterations',
            exec: 'runPythonCandidate',
            vus: 1,
            iterations: 1,
            maxDuration: '60s',
          },
          java_candidates: {
            executor: 'per-vu-iterations',
            exec: 'runJavaCandidate',
            vus: 1,
            iterations: 1,
            maxDuration: '60s',
          },
        }
      : MODE === 'burst_login'
      ? {
          burst_login_pool: {
            executor: 'per-vu-iterations',
            exec: 'runBurstLogin',
            vus: TOTAL_VUS,
            iterations: 1,
            maxDuration: '60s',
          },
        }
      : {
          python_candidates: {
            executor: 'ramping-vus',
            exec: 'runPythonCandidate',
            startVUs: 0,
            stages: buildStages(PY_VUS),
            gracefulRampDown: '10s',
            gracefulStop: '15s',
          },
          java_candidates: {
            executor: 'ramping-vus',
            exec: 'runJavaCandidate',
            startVUs: 0,
            stages: buildStages(JAVA_VUS),
            gracefulRampDown: '10s',
            gracefulStop: '15s',
          },
        },
  thresholds: {
    failed_requests: ['rate<0.05'],
    functional_integrity_errors: ['count<1'],
    cross_candidate_leaks: ['count<1'],
  },
  userAgent: 'CSL-PerfAudit-k6/4.0',
};

function pause(baseSeconds) {
  const s = baseSeconds * THINK_SCALE;
  if (s > 0.02) sleep(s);
}

function makeHeaders(token, vuId) {
  const h = {
    'Content-Type': 'application/json',
  };
  if (token) {
    h['Authorization'] = `Bearer ${token}`;
    h['X-Assessment-Token'] = token;
  }
  if (DISTRIBUTE_IP) {
    // Realistic multi-campus distribution: distinct /16 IP per virtual candidate
    const b = Math.floor(vuId / 250) + 1;
    const c = (vuId % 250) + 1;
    h['X-Forwarded-For'] = `10.${b}.${c}.${(vuId % 200) + 10}`;
  }
  return h;
}

function trackResponse(res, name, assertions, customTrend) {
  if (customTrend && res && res.timings) {
    customTrend.add(res.timings.duration);
  }
  if (res) {
    if (res.status === 429) status429Count.add(1);
    if (res.status >= 500 || res.status === 0) status5xxCount.add(1);
  }
  const ok = check(res, assertions, { step: name });
  failedRequests.add(!ok);
  return ok;
}

function executeCandidateTrack(trackLang, targetAssessmentId) {
  const vuId = __VU;
  const iterId = __ITER;
  const uniq = `${trackLang}_${vuId}_${iterId}_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  let headers = makeHeaders(null, vuId);

  // 1. Health & Public Config + Colleges Directory
  const healthRes = http.get(`${TARGET_URL}/health/`, { timeout: '20s', headers, tags: { name: 'health' } });
  if (!trackResponse(healthRes, 'health', { 'health 200': (r) => r.status === 200 })) return;

  const colRes = http.get(`${TARGET_URL}/api/assessment/colleges/`, { timeout: '20s', headers, tags: { name: 'colleges' } });
  if (!trackResponse(colRes, 'colleges', { 'colleges 200': (r) => r.status === 200 })) return;

  let collegeName = 'Benchmark Institute 1';
  let collegeIdNum = Number(COLLEGE_ID);
  try {
    const colList = JSON.parse(colRes.body);
    const match = colList.find((c) => String(c.id) === COLLEGE_ID) || colList[0];
    if (match) {
      collegeIdNum = match.id;
      collegeName = match.name;
    }
  } catch (e) {
    functionalErrors.add(1);
    return;
  }

  // 2. Register unique synthetic candidate
  const email = `perf_${uniq}@testcsl.edu`;
  const regNo = `PF${vuId}I${iterId}T${String(Date.now()).slice(-6)}`;
  const regPayload = JSON.stringify({
    full_name: `Perf ${trackLang.toUpperCase()} ${vuId}-${iterId}`,
    email,
    phone_number: `9${String(100000000 + ((vuId * 7919 + iterId) % 899999999)).padStart(9, '0')}`,
    register_number: regNo,
    department: 'Computer Science',
    department_id: DEPARTMENT_ID,
    section_id: SECTION_ID,
    year_of_study: '3rd Year',
    college_id: collegeIdNum,
    college: collegeName,
  });

  const regRes = http.post(`${TARGET_URL}/api/assessment/register/`, regPayload, {
    timeout: '20s',
    headers,
    tags: { name: 'register' },
  });
  if (!trackResponse(regRes, 'register', { 'register 201': (r) => r.status === 201 || r.status === 200 }, registrationDuration)) {
    if (vuId <= 2 && iterId === 0) console.error(`Register fail status=${regRes.status} body=${String(regRes.body).slice(0, 180)}`);
    return;
  }

  let regBody;
  try {
    regBody = JSON.parse(regRes.body);
  } catch (e) {
    functionalErrors.add(1);
    return;
  }
  const regToken = regBody.assessment_token;
  if (!regToken) {
    functionalErrors.add(1);
    return;
  }

  // 3. Returning candidate login check
  const loginRes = http.post(
    `${TARGET_URL}/api/assessment/login/`,
    JSON.stringify({ register_number: regNo, email }),
    { timeout: '20s', headers, tags: { name: 'login' } }
  );
  if (!trackResponse(loginRes, 'login', { 'login 200': (r) => r.status === 200 }, authLoginDuration)) return;

  headers = makeHeaders(regToken, vuId);

  // 4. Eligible assessments discovery + cross-candidate isolation assertion
  const eligRes = http.get(`${TARGET_URL}/api/assessment/candidate-assessments/`, {
    timeout: '20s',
    headers,
    tags: { name: 'candidate_assessments' },
  });
  const eligOk = trackResponse(
    eligRes,
    'candidate_assessments',
    {
      'eligible 200': (r) => r.status === 200,
      'candidate identity isolated': (r) => {
        try {
          const b = JSON.parse(r.body);
          return !b.candidate || b.candidate.register_number === regNo;
        } catch {
          return false;
        }
      },
    },
    assessmentDiscoveryDuration
  );
  if (!eligOk) {
    if (eligRes.status === 200) crossCandidateLeaks.add(1);
    return;
  }

  // 5. Start target Python or Java assessment
  const startRes = http.post(
    `${TARGET_URL}/api/assessment/start/`,
    JSON.stringify({ assessment_id: targetAssessmentId }),
    { timeout: '25s', headers, tags: { name: 'start' } }
  );
  if (!trackResponse(startRes, 'start', { 'start 200': (r) => r.status === 200 }, assessmentStartDuration)) return;

  let startBody;
  try {
    startBody = JSON.parse(startRes.body);
  } catch (e) {
    functionalErrors.add(1);
    return;
  }
  const attemptId = startBody.id;
  const questions = startBody.questions || [];
  if (!attemptId || questions.length < 2) {
    functionalErrors.add(1);
    return;
  }
  if (startBody.assessment_token) {
    headers = makeHeaders(startBody.assessment_token, vuId);
  }

  // 6. Retrieve attempt state (simulating exam workspace load / reconnect)
  const stateRes = http.get(`${TARGET_URL}/api/assessment/attempts/${attemptId}/`, {
    timeout: '20s',
    headers,
    tags: { name: 'attempt_state' },
  });
  if (!trackResponse(stateRes, 'attempt_state', { 'attempt state 200': (r) => r.status === 200 }, attemptStateDuration)) return;

  // 7. Proctoring initialization + INFO telemetry
  const pInitRes = http.post(
    `${TARGET_URL}/api/assessment/proctoring/init/`,
    JSON.stringify({ attempt_id: attemptId }),
    { timeout: '20s', headers, tags: { name: 'proctoring_init' } }
  );
  let proctorSessionId = null;
  if (trackResponse(pInitRes, 'proctoring_init', { 'proctoring init ok': (r) => r.status === 200 || r.status === 201 })) {
    try {
      proctorSessionId = JSON.parse(pInitRes.body).id;
    } catch (e) {}
  }

  // 8. Realistic MCQ answer saving (+ concurrent burst & bulk sync in concurrent_answers mode)
  const mcqQuestions = questions.filter((q) => !q.programming_details);
  const codingQuestions = questions.filter((q) => q.programming_details);

  const mcqLoopCount = MODE === 'concurrent_answers' ? mcqQuestions.length : Math.min(3, mcqQuestions.length);
  for (let i = 0; i < mcqLoopCount; i++) {
    pause(MODE === 'concurrent_answers' ? 0.4 : 2.5);
    const q = mcqQuestions[i];
    const saveRes = http.post(
      `${TARGET_URL}/api/assessment/attempts/${attemptId}/answer/`,
      JSON.stringify({ question_order: q.question_order, selected_option: 'A' }),
      { timeout: '20s', headers, tags: { name: 'save_answer' } }
    );
    const savedOk = trackResponse(
      saveRes,
      'save_answer',
      {
        'answer 200': (r) => r.status === 200,
        'answer persisted': (r) => {
          try {
            const b = JSON.parse(r.body);
            return b.status === 'saved' && b.selected_option === 'A';
          } catch {
            return false;
          }
        },
      },
      saveAnswerDuration
    );
    if (!savedOk) {
      answerSaveErrors.add(1);
      if (saveRes.status === 200) functionalErrors.add(1);
    }
  }

  if (MODE === 'concurrent_answers' && mcqQuestions.length >= 2) {
    const syncPayload = JSON.stringify({
      answers: mcqQuestions.slice(0, 3).map((q) => ({ question_order: q.question_order, selected_option: 'A' })),
    });
    const syncRes = http.post(`${TARGET_URL}/api/assessment/attempts/${attemptId}/sync-answers/`, syncPayload, {
      timeout: '20s',
      headers,
      tags: { name: 'sync_answers' },
    });
    const syncOk = trackResponse(syncRes, 'sync_answers', { 'sync 200': (r) => r.status === 200 }, saveAnswerDuration);
    if (!syncOk) answerSaveErrors.add(1);
  }

  // 9. Heartbeat & Integrity event
  const hbRes = http.post(`${TARGET_URL}/api/assessment/attempts/${attemptId}/heartbeat/`, JSON.stringify({}), {
    timeout: '20s',
    headers,
    tags: { name: 'heartbeat' },
  });
  trackResponse(hbRes, 'heartbeat', { 'heartbeat 200': (r) => r.status === 200 }, heartbeatDuration);

  const intRes = http.post(
    `${TARGET_URL}/api/assessment/attempts/${attemptId}/integrity-event/`,
    JSON.stringify({ event_type: 'TAB_VISIBLE', event_id: `int-${uniq}`, metadata: {} }),
    { timeout: '20s', headers, tags: { name: 'integrity_event' } }
  );
  trackResponse(intRes, 'integrity_event', { 'integrity 200': (r) => r.status === 200 }, integrityEventDuration);

  if (proctorSessionId) {
    const peRes = http.post(
      `${TARGET_URL}/api/assessment/proctoring/${proctorSessionId}/events/`,
      JSON.stringify({ event_type: 'FACE_DETECTED', severity: 'INFO', event_id: `pe-${uniq}`, metadata: {} }),
      { timeout: '20s', headers, tags: { name: 'proctoring_event' } }
    );
    trackResponse(peRes, 'proctoring_event', { 'proctoring event ok': (r) => r.status === 200 || r.status === 201 }, proctoringEventDuration);
  }

  // 10. Coding Question: Fetch evaluation cases & Submit evaluated solution
  if (codingQuestions.length > 0) {
    pause(3.0);
    const cq = codingQuestions[0];
    const casesRes = http.get(
      `${TARGET_URL}/api/assessment/code/evaluation-cases/?attempt_id=${attemptId}&question_id=${cq.question_id}`,
      { timeout: '20s', headers, tags: { name: 'evaluation_cases' } }
    );
    if (trackResponse(casesRes, 'evaluation_cases', { 'eval cases 200': (r) => r.status === 200 }, evalCasesDuration)) {
      let cases = [];
      try {
        cases = JSON.parse(casesRes.body).test_cases || [];
      } catch (e) {}
      const isPy = trackLang === 'python';
      const subPayload = JSON.stringify({
        attempt_id: attemptId,
        question_id: cq.question_id,
        language: isPy ? 'python' : 'java',
        source_code: isPy
          ? 'a, b = map(int, input().split())\nprint(a + b)\n'
          : 'import java.util.*; public class Solution { public static void main(String[] args) { Scanner sc = new Scanner(System.in); System.out.println(sc.nextInt() + sc.nextInt()); } }',
        engine_version: isPy ? 'pyodide-worker-v1' : 'teavm-wasm-0.14.1',
        evaluation_summary: {
          verdict: 'ACCEPTED',
          total_test_cases: cases.length,
          passed_count: cases.length,
          score_awarded: 10.0,
          execution_time_ms: isPy ? 18.2 : 34.6,
          comparison_mode: 'TRIMMED',
          engine_version: isPy ? 'pyodide-worker-v1' : 'teavm-wasm-0.14.1',
        },
        test_case_results: cases.map((tc) => ({
          test_case_id: tc.id,
          status: 'ACCEPTED',
          passed: true,
          actual_output: tc.expected_output,
          execution_time_ms: 4.5,
        })),
      });

      const subRes = http.post(`${TARGET_URL}/api/assessment/code/submit/`, subPayload, {
        timeout: '25s',
        headers,
        tags: { name: 'code_submit' },
      });
      const subOk = trackResponse(
        subRes,
        'code_submit',
        {
          'code submit 201': (r) => r.status === 201,
          'auto evaluated cleanly': (r) => {
            try {
              const sb = JSON.parse(r.body);
              return sb.review_status === 'AUTO_BROWSER_EVALUATED' && sb.requires_manual_evaluation === false;
            } catch {
              return false;
            }
          },
        },
        codeSubmitDuration
      );
      if (!subOk && subRes.status === 201) functionalErrors.add(1);
    }
  }

  // 11. Occasional session recovery validation (10% of candidates)
  if (vuId % 10 === 1) {
    const recRes = http.post(
      `${TARGET_URL}/api/assessment/recover/`,
      JSON.stringify({ register_number: regNo, verification_factor: email, attempt_id: attemptId }),
      { timeout: '20s', headers: makeHeaders(null, vuId), tags: { name: 'recover' } }
    );
    if (!trackResponse(recRes, 'recover', { 'recover 200': (r) => r.status === 200 }, sessionRecoveryDuration)) {
      recoveryErrors.add(1);
    }
  }

  // 12. Finalize Assessment & Verify Result Isolation
  pause(1.5);
  const finRes = http.post(`${TARGET_URL}/api/assessment/attempts/${attemptId}/finalize/`, JSON.stringify({}), {
    timeout: '25s',
    headers,
    tags: { name: 'finalize' },
  });
  const finOk = trackResponse(
    finRes,
    'finalize',
    {
      'finalize 200': (r) => r.status === 200,
      'student score concealed': (r) => {
        try {
          const fb = JSON.parse(r.body);
          return fb.state === 'SUBMITTED' && fb.total_score === undefined;
        } catch {
          return false;
        }
      },
    },
    finalizeDuration
  );
  if (!finOk) {
    finalizeErrors.add(1);
    if (finRes.status === 200) functionalErrors.add(1);
  }

  const resRes = http.get(`${TARGET_URL}/api/assessment/attempts/${attemptId}/result/`, {
    timeout: '20s',
    headers,
    tags: { name: 'result' },
  });
  const resOk = trackResponse(
    resRes,
    'result',
    {
      'result 200': (r) => r.status === 200,
      'result attempt isolated': (r) => {
        try {
          const rb = JSON.parse(r.body);
          return String(rb.id) === String(attemptId);
        } catch {
          return false;
        }
      },
    },
    resultDuration
  );
  if (!resOk && resRes.status === 200) crossCandidateLeaks.add(1);

  if (finOk) {
    if (trackLang === 'python') pythonCompleted.add(1);
    else javaCompleted.add(1);
  }
}

export function runBurstLogin() {
  const vuId = __VU;
  const idx = ((vuId - 1) % 500) + 1;
  const regNo = `PRE${String(idx).padStart(5, '0')}`;
  const email = `pre${idx}@campus.edu`;
  const headers = makeHeaders(null, vuId);

  // Public dropdown loads + login burst from shared campus NAT IP
  const colRes = http.get(`${TARGET_URL}/api/assessment/colleges/`, { timeout: '20s', headers, tags: { name: 'colleges' } });
  trackResponse(colRes, 'colleges', { 'colleges 200': (r) => r.status === 200 });

  const depRes = http.get(`${TARGET_URL}/api/assessment/colleges/${COLLEGE_ID}/departments/`, { timeout: '20s', headers, tags: { name: 'departments' } });
  trackResponse(depRes, 'departments', { 'departments 200': (r) => r.status === 200 });

  if (DEPARTMENT_ID) {
    const secRes = http.get(`${TARGET_URL}/api/assessment/departments/${DEPARTMENT_ID}/sections/`, { timeout: '20s', headers, tags: { name: 'sections' } });
    trackResponse(secRes, 'sections', { 'sections 200': (r) => r.status === 200 });
  }

  const loginRes = http.post(
    `${TARGET_URL}/api/assessment/login/`,
    JSON.stringify({ register_number: regNo, email }),
    { timeout: '20s', headers, tags: { name: 'login' } }
  );
  const logOk = trackResponse(loginRes, 'login', { 'login 200': (r) => r.status === 200 }, authLoginDuration);
  if (!logOk) return;

  let tok = null;
  try {
    tok = JSON.parse(loginRes.body).assessment_token;
  } catch (e) {}
  if (!tok) {
    functionalErrors.add(1);
    return;
  }
  const authH = makeHeaders(tok, vuId);
  const eligRes = http.get(`${TARGET_URL}/api/assessment/candidate-assessments/`, { timeout: '20s', headers: authH, tags: { name: 'candidate_assessments' } });
  trackResponse(
    eligRes,
    'candidate_assessments',
    {
      'eligible 200': (r) => r.status === 200,
      'candidate identity isolated': (r) => {
        try {
          const b = JSON.parse(r.body);
          return b.candidate && b.candidate.register_number === regNo;
        } catch {
          return false;
        }
      },
    },
    assessmentDiscoveryDuration
  );
}

export function runPythonCandidate() {
  executeCandidateTrack('python', PYTHON_ASSESSMENT_ID);
}

export function runJavaCandidate() {
  executeCandidateTrack('java', JAVA_ASSESSMENT_ID);
}
