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
  assert.ok(src.includes('{selectedCandidate && ('), 'Candidate detail modal must guard null selectedCandidate inside ModalPortal');
  assert.ok(src.includes('isCandidatesError'), 'AdminCandidatesView must render an error/retry state on API failure');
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

test('Phase 2 Refinements: ModalPortal renders to document.body with animations and all admin modals use portal', () => {
  const adminCompDir = path.resolve(adminDir, '..', '..', 'components', 'admin');
  const modalPortalSrc = fs.readFileSync(path.join(adminCompDir, 'ModalPortal.tsx'), 'utf8');
  assert.ok(modalPortalSrc.includes('createPortal('), 'ModalPortal must use createPortal');
  assert.ok(modalPortalSrc.includes('document.body'), 'ModalPortal must portal into document.body');
  assert.ok(modalPortalSrc.includes('backdropFilter'), 'ModalPortal must apply backdrop blur');
  assert.ok(modalPortalSrc.includes('syncBodyScrollLock'), 'ModalPortal must manage ref-counted body scroll lock');
  assert.ok(modalPortalSrc.includes('csl-modal-backdrop-enter'), 'ModalPortal must support open animation');
  assert.ok(modalPortalSrc.includes('csl-modal-backdrop-exit'), 'ModalPortal must support close animation');

  const accessibleModalSrc = fs.readFileSync(path.join(adminCompDir, 'AccessibleModal.tsx'), 'utf8');
  assert.ok(accessibleModalSrc.includes('<ModalPortal'), 'AccessibleModal must render through ModalPortal');

  const cssSrc = fs.readFileSync(cssPath, 'utf8');
  assert.ok(cssSrc.includes('scale(0.985)'), 'Modal panel animation must use subtle 0.985->1 scale');
  assert.ok(cssSrc.includes('.csl-modal-panel-exit'), 'Modal panel close animation class must exist');
});

test('Phase 2 Refinements: Sentinel, Live Sessions, Results, and Integrity Logs use PaginationBar and SkeletonLoaders', () => {
  const paginationBarSrc = fs.readFileSync(path.join(uiDir, 'PaginationBar.tsx'), 'utf8');
  assert.ok(paginationBarSrc.includes('Rows per page'), 'PaginationBar must expose page size selector');
  assert.ok(
    paginationBarSrc.includes('<option value={10}>10</option>') &&
      paginationBarSrc.includes('<option value={25}>25</option>') &&
      paginationBarSrc.includes('<option value={50}>50</option>'),
    'PaginationBar must support 10, 25, 50 page sizes'
  );

  for (const file of [
    'AdminSentinelView.tsx',
    'AdminLiveAttemptsView.tsx',
    'AdminResultsView.tsx',
    'AdminIntegrityEventsView.tsx',
  ]) {
    const src = fs.readFileSync(path.join(adminDir, file), 'utf8');
    assert.ok(src.includes('<PaginationBar'), `${file} must render PaginationBar`);
    assert.ok(src.includes('keepPreviousData'), `${file} must use keepPreviousData to avoid flashing`);
    assert.ok(
      src.includes('TableRowSkeleton') || src.includes('FoldedCardSkeleton'),
      `${file} must render a SkeletonLoader on initial load`
    );
  }

  const sentinelSrc = fs.readFileSync(path.join(adminDir, 'AdminSentinelView.tsx'), 'utf8');
  assert.ok(sentinelSrc.includes('sessionsPage'), 'Sentinel must track sessionsPage independently');
  assert.ok(sentinelSrc.includes('incidentsPage'), 'Sentinel must track incidentsPage independently');
});

test('Phase 2 Refinements: Sidebar uses CSL logo assets, centered collapse toggle, and smooth transitions', () => {
  const publicDir = path.resolve(adminDir, '..', '..', '..', 'public');
  assert.ok(fs.existsSync(path.join(publicDir, 'CSL-TYPOGRAPHY.png')), 'CSL-TYPOGRAPHY.png must exist in public/');
  assert.ok(fs.existsSync(path.join(publicDir, 'CSL -BOOK.png')), 'CSL -BOOK.png must exist in public/');

  const portalSrc = fs.readFileSync(path.join(adminDir, 'CSLAdminPortalPage.tsx'), 'utf8');
  assert.ok(portalSrc.includes('/CSL-TYPOGRAPHY.png'), 'Expanded sidebar must render CSL-TYPOGRAPHY.png');
  assert.ok(portalSrc.includes('/CSL -BOOK.png'), 'Collapsed sidebar must render CSL -BOOK.png');
  assert.ok(portalSrc.includes('sidebar-collapse-toggle'), 'Sidebar collapse toggle must have test id');
  assert.ok(portalSrc.includes('csl-sidebar-aside'), 'Sidebar aside must use smooth transition class');
  assert.ok(portalSrc.includes('csl-sidebar-nav-label'), 'Sidebar nav labels must use smooth transition class');
});

