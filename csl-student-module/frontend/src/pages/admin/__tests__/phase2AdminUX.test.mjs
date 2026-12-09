import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminDir = path.resolve(__dirname, '..');
const uiDir = path.resolve(adminDir, '..', '..', 'components', 'ui');
const cssPath = path.resolve(adminDir, '..', '..', 'index.css');

test('Stage 1: AsyncButton and ToastProvider exist with accessibility and reduced-motion support', () => {
  const asyncBtnSrc = fs.readFileSync(path.join(uiDir, 'AsyncButton.tsx'), 'utf8');
  assert.ok(asyncBtnSrc.includes('aria-busy={busy || undefined}'), 'AsyncButton must expose aria-busy');
  assert.ok(asyncBtnSrc.includes('preventDoubleSubmit'), 'AsyncButton must prevent duplicate submissions');
  assert.ok(asyncBtnSrc.includes('csl-btn-spinner'), 'AsyncButton must render spinner class');

  const toastSrc = fs.readFileSync(path.join(uiDir, 'ToastProvider.tsx'), 'utf8');
  assert.ok(toastSrc.includes("position: 'fixed'"), 'Toast viewport must be fixed');
  assert.ok(toastSrc.includes("bottom: '20px'") && toastSrc.includes("right: '20px'"), 'Toast viewport must anchor bottom-right');
  assert.ok(toastSrc.includes('createPortal('), 'Toast viewport must render in portal outside scroll containers');
  assert.ok(toastSrc.includes("role={isError ? 'alert' : 'status'}"), 'Error toasts must use role="alert"');

  const cssSrc = fs.readFileSync(cssPath, 'utf8');
  assert.ok(cssSrc.includes('@media (prefers-reduced-motion: reduce)'), 'Reduced motion media query must be present');
  assert.ok(cssSrc.includes('.csl-toast-enter'), 'Toast animation classes must be defined');
});

test('Stage 2: AdminCandidatesView implements server-side pagination and dynamic latest_max_marks', () => {
  const src = fs.readFileSync(path.join(adminDir, 'AdminCandidatesView.tsx'), 'utf8');
  assert.ok(src.includes('getAdminCandidatesPaginated'), 'Must use server-side paginated API');
  assert.ok(src.includes('candidates-pagination-bar'), 'Must render pagination controls');
  assert.ok(src.includes('cand.latest_max_marks'), 'Must use dynamic latest_max_marks denominator');
  assert.ok(!src.includes('`${cand.latest_score} / 50`'), 'Hardcoded / 50 denominator must be removed');
  assert.ok(src.includes('Rows per page'), 'Must include 10/25/50 page-size selector');
});

test('Stage 3: AdminCollegesView enforces setup-required state and AdminAssessmentsView renames Open to View', () => {
  const collegeSrc = fs.readFileSync(path.join(adminDir, 'AdminCollegesView.tsx'), 'utf8');
  assert.ok(
    collegeSrc.includes('Setup required — Create at least one active department to enable this college.'),
    'Must show setup-required message for colleges without active departments'
  );
  assert.ok(collegeSrc.includes('active_departments_count === 0'), 'Must check active_departments_count');

  const assessSrc = fs.readFileSync(path.join(adminDir, 'AdminAssessmentsView.tsx'), 'utf8');
  assert.ok(assessSrc.includes('title="View assessment details"'), 'Detail button must use View title');
  assert.ok(assessSrc.includes('Open Now'), 'Lifecycle Open Now button must be preserved');
  assert.ok(!assessSrc.includes('title="Open assessment details"'), 'Old "Open assessment details" label must be replaced');
});

test('Stage 4: CSLAdminPortalPage lazy-loads secondary admin views with Suspense and tab enter animation', () => {
  const portalSrc = fs.readFileSync(path.join(adminDir, 'CSLAdminPortalPage.tsx'), 'utf8');
  assert.ok(portalSrc.includes('lazy(() => import('), 'Secondary views should be lazy-loaded');
  assert.ok(portalSrc.includes('<Suspense'), 'Lazy views must be wrapped in Suspense');
  assert.ok(portalSrc.includes('csl-animate-enter'), 'Tab switch animation class must be wired');
});
