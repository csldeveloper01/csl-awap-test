import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registerPagePath = path.resolve(__dirname, '../AssessmentRegisterPage.tsx');
const assessmentApiPath = path.resolve(__dirname, '../../../api/assessment.ts');
const appPath = path.resolve(__dirname, '../../../App.tsx');

// Mirrors sanitizeIndianMobileInput & validateIndianMobile logic in AssessmentRegisterPage.tsx
function sanitizeIndianMobileInput(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  if (digits.length === 12 && digits.startsWith('91') && /^[6-9]/.test(digits[2] || '')) {
    return digits.slice(2);
  }
  return digits.slice(0, 10);
}

function validateIndianMobile(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return 'Mobile phone number is mandatory.';
  if (digits.length !== 10) return 'Please enter an exact 10-digit Indian mobile number.';
  return '';
}

test('Mobile number sanitization & strict 10-digit validation handles typing and pastes cleanly', () => {
  assert.equal(sanitizeIndianMobileInput('9876543210'), '9876543210');
  assert.equal(sanitizeIndianMobileInput('987654321012345'), '9876543210');
  assert.equal(sanitizeIndianMobileInput('+91 98765 43210'), '9876543210');
  assert.equal(sanitizeIndianMobileInput('09876543210'), '9876543210');
  assert.equal(sanitizeIndianMobileInput('abc987-654-3210xyz'), '9876543210');

  assert.equal(validateIndianMobile('9876543210'), '');
  assert.notEqual(validateIndianMobile('98765'), '');
  assert.notEqual(validateIndianMobile(''), '');
  assert.notEqual(validateIndianMobile('98765432101'), '');
});

test('Registration UI preserves mockup features, removes Drive Link clutter, and fixes bugs', () => {
  const regSource = fs.readFileSync(registerPagePath, 'utf-8');
  const apiSource = fs.readFileSync(assessmentApiPath, 'utf-8');
  const appSource = fs.readFileSync(appPath, 'utf-8');

  // Left branding highlights & white registration card
  assert.match(regSource, /CSL Assessment Portal/);
  assert.match(regSource, /CSL Sentinel Protection/);
  assert.match(regSource, /MCQ & Coding Assessments/);
  assert.match(regSource, /Track Your Performance/);

  // 3 aligned navigation tabs inside unified portal card (BUG-002 & BUG-003)
  assert.match(regSource, /role="tablist"/);
  assert.match(regSource, /label:\s*'Registration'/);
  assert.match(regSource, /label:\s*'Sign In'/);
  assert.match(regSource, /label:\s*'Recover Session'/);

  // BUG-004: Drive Link removed while optional Drive / Event Access Code kept
  assert.doesNotMatch(regSource, /Have a Drive Code or Assessment Invite\?/);
  assert.doesNotMatch(regSource, /Already Registered\? Fast Link/);
  assert.match(regSource, /Drive \/ Event Access Code/);
  assert.match(regSource, /\(Optional\)/);

  // Part 5.3: Dependent College -> Department -> Section dropdowns & reset behavior
  assert.match(regSource, /getCollegeDepartments/);
  assert.match(regSource, /getDepartmentSections/);
  assert.match(regSource, /id="department_id"/);
  assert.match(regSource, /id="section_id"/);

  // Full-page integrated layout (no floating card shadow/radius), uniform 40px inputs, exact 10-digit mobile, SVG icons (no emojis)
  assert.match(regSource, /minHeight:\s*'100dvh'/);
  assert.doesNotMatch(regSource, /boxShadow:\s*'0 28px 70px/);
  assert.doesNotMatch(regSource, /🛡️|💻|📊|🔍|🏛️|⏱|🎯|🔁/);
  assert.match(regSource, /height:\s*'40px'/);
  assert.match(regSource, /maxLength=\{10\}/);
  assert.match(regSource, /onPaste=\{handlePhonePaste\}/);
  assert.match(regSource, /isDesktop/);
  assert.match(regSource, /isTabletOrLarger/);

  // BUG-007 & Part 4 Recover Session routing fixes
  assert.match(regSource, /navigate\(`\/assessment\/exam\/\$\{res\.attempt_id\}`\)/);
  assert.doesNotMatch(regSource, /\/assessment\/exam\?attempt_id=/);
  assert.match(regSource, /navigate\('\/assessment\/select'\)/);
  assert.match(regSource, /navigate\(`\/assessment\/instructions\?assessment=\$\{single\.id\}`\)/);

  // App router & Sign-In token saving + FRD stabilization assertions
  assert.match(appSource, /path="\/assessment\/select"/);
  assert.match(appSource, /path="\/assessment\/exam\/:attemptId"/);
  assert.doesNotMatch(appSource, /path="\/login"/);
  assert.doesNotMatch(appSource, /path="\/student"/);
  assert.match(regSource, /placeholder="name@gmail\.com"/);
  assert.match(regSource, /deptReqIdRef\.current/);
  assert.match(regSource, /sectionReqIdRef\.current/);
  assert.match(regSource, /The verification details do not match this Register \/ Roll Number\./);
  assert.match(apiSource, /res\.data\.assessment_token \|\| res\.data\.token/);

  // Tester bug fixes: BUG-001, BUG-002, BUG-003
  assert.match(regSource, /<span>Email Address \*<\/span>/);
  assert.doesNotMatch(regSource, /College Email \*/);
  assert.match(regSource, /<span>Registered Email Address \*<\/span>/);
  assert.doesNotMatch(regSource, /Registered College Email/);
  assert.match(regSource, /useLocation/);
  assert.match(regSource, /setStep\(resolvedInitialStep\)/);
  assert.match(regSource, /\[location\.key,\s*initialStep,\s*resolvedInitialStep\]/);
  // Browser Back/Forward tab navigation updates ?tab= query param while preserving existing params
  assert.match(regSource, /new URLSearchParams\(searchParams\)/);
  assert.match(regSource, /nextParams\.set\('tab',\s*target\)/);
  assert.match(regSource, /nextParams\.delete\('tab'\)/);
});
