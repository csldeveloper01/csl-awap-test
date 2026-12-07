
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

// ======================================================
// CSL ASSESSMENT PLATFORM - K6 LOAD TEST
// Environment: TESTING
// Assessment: NRNRG
// ======================================================

const TARGET_URL = (__ENV.TARGET_URL || 'https://csl-awap-test.onrender.com').replace(/\/$/, '');

const TEST_COLLEGE_ID = String(__ENV.TEST_COLLEGE_ID || '1');
const TEST_ASSESSMENT_ID = String(
  __ENV.TEST_ASSESSMENT_ID ||
  'ac9456be-7023-4fad-950c-6f29824f2b6e'
);

const TEST_PROFILE = __ENV.TEST_PROFILE || 'smoke';

// ======================================================
// METRICS
// ======================================================

const failureRate = new Rate('failed_requests');

const registrationDuration = new Trend('registration_duration');
const assessmentStartDuration = new Trend('assessment_start_duration');
const saveAnswerDuration = new Trend('save_answer_duration');
const finalizeDuration = new Trend('finalize_duration');

const candidatesRegistered = new Counter('candidates_registered');
const assessmentsStarted = new Counter('assessments_started');
const answersSaved = new Counter('answers_saved');
const integrityEventsRecorded = new Counter('integrity_events_total');
const assessmentsFinalized = new Counter('assessments_finalized');

// ======================================================
// VALIDATION
// ======================================================

if (!TARGET_URL.startsWith('https://')) {
  throw new Error('This load-test configuration requires HTTPS.');
}

if (!TEST_COLLEGE_ID.trim()) {
  throw new Error('TEST_COLLEGE_ID is required.');
}

if (!TEST_ASSESSMENT_ID.trim()) {
  throw new Error('TEST_ASSESSMENT_ID is required.');
}


// ======================================================
// LOAD PROFILES
// ======================================================

const isSmoke = TEST_PROFILE === 'smoke';
const isBaseline10 = TEST_PROFILE === 'baseline10';
const isBaseline25 = TEST_PROFILE === 'baseline25';

if (!isSmoke && !isBaseline10 && !isBaseline25) {
  throw new Error(
    `Unknown TEST_PROFILE: ${TEST_PROFILE}. Use smoke, baseline10 or baseline25.`
  );
}

export const options = {
  scenarios: {
    candidate_journey: {
      executor: 'per-vu-iterations',
      vus: isBaseline25 ? 25 : isBaseline10 ? 10 : 1,
      iterations: 1,
      maxDuration: '5m',
    },
  },

  thresholds: {
    http_req_duration: [
      isSmoke ? 'p(95)<5000' : 'p(95)<3000',
    ],
    failed_requests: ['rate<0.05'],
    save_answer_duration: ['p(95)<1500'],
  },

  userAgent: 'CSL-k6-LoadTest/2.0',
};

// ======================================================
// HELPERS
// ======================================================

const REQUEST_TIMEOUT = '30s';

function recordCheck(response, assertions) {
  const passed = check(response, assertions);
  failureRate.add(!passed);
  return passed;
}

function authHeaders(token) {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`,
    'X-Assessment-Token': token,
  };
}

// ======================================================
// CANDIDATE JOURNEY
// One registration and one assessment per VU.
// ======================================================

function candidateJourney() {
  const vuId = __VU;
  const iterId = __ITER;
  const timestamp = Date.now();

  const uniqueId = `${vuId}_${iterId}_${timestamp}`;

  console.log(`VU ${vuId}: Starting candidate journey`);

  // ----------------------------------------------------
  // 1. HEALTH CHECK
  // ----------------------------------------------------

  const healthRes = http.get(`${TARGET_URL}/health/`, {
    timeout: REQUEST_TIMEOUT,
    tags: { name: 'health_check' },
  });

  if (!recordCheck(healthRes, {
    'health check returns 200': (r) => r.status === 200,
  })) return;

  // ----------------------------------------------------
  // 2. FETCH COLLEGES
  // ----------------------------------------------------

  const collegesRes = http.get(
    `${TARGET_URL}/api/assessment/colleges/`,
    {
      timeout: REQUEST_TIMEOUT,
      tags: { name: 'colleges_list' },
    }
  );

  if (!recordCheck(collegesRes, {
    'colleges list fetched': (r) => r.status === 200,
  })) return;

  let colleges;

  try {
    colleges = JSON.parse(collegesRes.body);
  } catch (e) {
    failureRate.add(true);
    console.error(`VU ${vuId}: Invalid colleges response`);
    return;
  }

  if (!Array.isArray(colleges)) {
    failureRate.add(true);
    return;
  }

  const selectedCollege = colleges.find(
    (college) => String(college.id) === TEST_COLLEGE_ID
  );

  if (!selectedCollege) {
    failureRate.add(true);
    console.error(`VU ${vuId}: Test college not found`);
    return;
  }

  // ----------------------------------------------------
  // 3. REGISTER CANDIDATE
  // ----------------------------------------------------

  const regPayload = JSON.stringify({
    full_name: `K6 Candidate ${vuId}-${iterId}`,
    email: `k6_${uniqueId}@testcsl.edu`,
    phone_number: `9${String(100000000 + (vuId * 100000 + iterId)).slice(-9)}`,
    register_number: `K6${uniqueId}`,
    department: 'Computer Science',
    year_of_study: 'Final Year',
    college_id: selectedCollege.id,
    college: selectedCollege.name,
  });

  const registrationStart = Date.now();

  const regRes = http.post(
    `${TARGET_URL}/api/assessment/register/`,
    regPayload,
    {
      headers: { 'Content-Type': 'application/json' },
      timeout: REQUEST_TIMEOUT,
      tags: { name: 'candidate_registration' },
    }
  );

  registrationDuration.add(Date.now() - registrationStart);

  if (!recordCheck(regRes, {
    'candidate registered': (r) => r.status === 201 || r.status === 200,
  })) {
    console.error(`VU ${vuId}: Registration failed: ${regRes.status}`);
    return;
  }

  candidatesRegistered.add(1);

  let regBody;

  try {
    regBody = JSON.parse(regRes.body);
  } catch (e) {
    failureRate.add(true);
    return;
  }

  const token = regBody.assessment_token;

  if (!token) {
    failureRate.add(true);
    console.error(`VU ${vuId}: Missing assessment token`);
    return;
  }

  let headers = authHeaders(token);

  // ----------------------------------------------------
  // 4. FETCH ELIGIBLE ASSESSMENTS
  // ----------------------------------------------------

  const eligibleRes = http.get(
    `${TARGET_URL}/api/assessment/candidate-assessments/`,
    {
      headers,
      timeout: REQUEST_TIMEOUT,
      tags: { name: 'candidate_assessments' },
    }
  );

  if (!recordCheck(eligibleRes, {
    'eligible assessments fetched': (r) => r.status === 200,
  })) return;

  let eligibleBody;

  try {
    eligibleBody = JSON.parse(eligibleRes.body);
  } catch (e) {
    failureRate.add(true);
    return;
  }

  const eligibleAssessments = eligibleBody.assessments || [];

  const targetAssessment = eligibleAssessments.find(
    (assessment) =>
      String(assessment.id) === TEST_ASSESSMENT_ID &&
      assessment.is_open &&
      assessment.user_can_attempt
  );

  if (!targetAssessment) {
    failureRate.add(true);
    console.error(
      `VU ${vuId}: NRNRG is not available to this candidate`
    );
    return;
  }

  // ----------------------------------------------------
  // 5. START ASSESSMENT
  // ----------------------------------------------------

  const startPayload = JSON.stringify({
    assessment_id: TEST_ASSESSMENT_ID,
  });

  const startTime = Date.now();

  const startRes = http.post(
    `${TARGET_URL}/api/assessment/start/`,
    startPayload,
    {
      headers,
      timeout: REQUEST_TIMEOUT,
      tags: { name: 'assessment_start' },
    }
  );

  assessmentStartDuration.add(Date.now() - startTime);

  if (!recordCheck(startRes, {
    'assessment started': (r) => r.status === 200,
  })) {
    console.error(`VU ${vuId}: Assessment start failed: ${startRes.status}`);
    return;
  }

  assessmentsStarted.add(1);

  let startBody;

  try {
    startBody = JSON.parse(startRes.body);
  } catch (e) {
    failureRate.add(true);
    return;
  }

  const attemptId = startBody.id;
  const questions = startBody.questions || [];

  if (!attemptId || questions.length === 0) {
    failureRate.add(true);
    console.error(`VU ${vuId}: Missing attempt ID or questions`);
    return;
  }

  if (startBody.assessment_token) {
    headers = authHeaders(startBody.assessment_token);
  }

  // ----------------------------------------------------
  // 6. SAVE ANSWERS AND RECORD INTEGRITY EVENT
  // ----------------------------------------------------

  const numToAnswer = Math.min(questions.length, 5);

  for (let i = 0; i < numToAnswer; i++) {
    sleep(2 + Math.random() * 2);

    const question = questions[i];

    const selectedOption = ['A', 'B', 'C', 'D'][
      Math.floor(Math.random() * 4)
    ];

    const saveStart = Date.now();

    const saveRes = http.post(
      `${TARGET_URL}/api/assessment/attempts/${attemptId}/answer/`,
      JSON.stringify({
        question_order: question.question_order,
        selected_option: selectedOption,
      }),
      {
        headers,
        timeout: REQUEST_TIMEOUT,
        tags: { name: 'save_answer' },
      }
    );

    saveAnswerDuration.add(Date.now() - saveStart);

    if (recordCheck(saveRes, {
      'answer saved': (r) => r.status === 200,
    })) {
      answersSaved.add(1);
    } else {
      console.error(`VU ${vuId}: Answer save failed: ${saveRes.status}`);
    }

    // One integrity event per candidate
    if (i === 1) {
      const integrityRes = http.post(
        `${TARGET_URL}/api/assessment/attempts/${attemptId}/integrity-event/`,
        JSON.stringify({
          event_type: 'TAB_VISIBLE',
          event_id: `k6-${uniqueId}-${i}`,
          client_timestamp: new Date().toISOString(),
          metadata: {},
        }),
        {
          headers,
          timeout: REQUEST_TIMEOUT,
          tags: { name: 'integrity_event' },
        }
      );

      if (recordCheck(integrityRes, {
        'integrity event recorded': (r) =>
          r.status === 200 || r.status === 201,
      })) {
        integrityEventsRecorded.add(1);
      }
    }
  }

  // ----------------------------------------------------
  // 7. FINALIZE ASSESSMENT
  // ----------------------------------------------------

  sleep(1);

  const finalizeStart = Date.now();

  const finRes = http.post(
    `${TARGET_URL}/api/assessment/attempts/${attemptId}/finalize/`,
    JSON.stringify({}),
    {
      headers,
      timeout: REQUEST_TIMEOUT,
      tags: { name: 'assessment_finalize' },
    }
  );

  finalizeDuration.add(Date.now() - finalizeStart);

  if (recordCheck(finRes, {
    'assessment finalized': (r) => r.status === 200,
  })) {
    assessmentsFinalized.add(1);
  } else {
    console.error(`VU ${vuId}: Finalization failed: ${finRes.status}`);
  }

  console.log(`VU ${vuId}: Candidate journey completed`);
}

// ======================================================
// VU ENTRY POINT
// ======================================================

// ======================================================
// VU ENTRY POINT
// ======================================================

export default function () {
  candidateJourney();
}
