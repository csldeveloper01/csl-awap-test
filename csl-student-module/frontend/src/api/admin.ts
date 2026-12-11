import axios from 'axios';

function getCookie(name: string): string | null {
  const value = `; ${document.cookie}`;
  const parts = value.split(`; ${name}=`);
  if (parts.length === 2) {
    return parts.pop()?.split(';').shift() || null;
  }
  return null;
}

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

export const adminApi = axios.create({
  baseURL: `${API_BASE}/api/csl-admin`,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

adminApi.interceptors.request.use((config) => {
  const csrfToken = getCookie('csrftoken');
  if (csrfToken && config.headers) {
    config.headers['X-CSRFToken'] = csrfToken;
  }
  const sessionKey = sessionStorage.getItem('csl_session_key') || localStorage.getItem('csl_session_key');
  if (sessionKey && config.headers) {
    config.headers['X-Session-ID'] = sessionKey;
  }
  return config;
});

export interface AdminUser {
  email: string;
  name: string;
  role: string;
  is_staff: boolean;
  is_superuser: boolean;
}

export interface AdminStats {
  colleges_count: number;
  active_colleges_count?: number;
  assessments_count: number;
  active_assessments_count?: number;
  open_assessments_count: number;
  candidates_count: number;
  attempts_count: number;
  active_attempts_count?: number;
  in_progress_count: number;
  submitted_count: number;
  timed_out_count: number;
  flagged_count: number;
  aptitude_questions_count: number;
  coding_questions_count: number;
  total_questions_count: number;
  unassigned_questions_count?: number;
  pools_count?: number;
  active_pools_count?: number;
  action_required_pools_count?: number;
  drives_count?: number;
  active_drives_count?: number;
  drive_registrations_count?: number;
  integrity_events_count?: number;
  unreviewed_integrity_count?: number;
  question_bank_health?: {
    total_pools: number;
    active_pools: number;
    empty_pools: number;
    low_pools: number;
    sufficient_pools: number;
    unassigned_questions: number;
    overall_status: string;
    action_required_count: number;
  };
  integrity_summary?: {
    total_events: number;
    unreviewed_count: number;
    high_severity_count: number;
    flagged_attempts: number;
    status: string;
  };
  recent_activities?: {
    id: number;
    action: string;
    action_display: string;
    entity_type: string;
    entity_id: string;
    performed_by_name: string;
    created_at: string;
    is_reversible?: boolean;
    can_undo?: boolean;
    reversal_status?: string;
  }[];
}

export interface AdminCollege {
  id: number;
  name: string;
  code: string;
  district?: string;
  city?: string;
  institution_type?: string;
  affiliation?: string;
  website?: string;
  address?: string;
  location?: string;
  contact_email?: string;
  contact_phone?: string;
  admin_contact_name?: string;
  is_verified?: boolean;
  aliases?: string[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
  candidates_count?: number;
  assigned_assessments_count?: number;
  active_attempts_count?: number;
  active_departments_count?: number;
  is_ready?: boolean;
}

export interface AdminCollegeSection {
  id: number;
  department_id: number;
  name: string;
  is_active: boolean;
  candidates_count?: number;
  created_at?: string;
  updated_at?: string;
}

export interface AdminDepartment {
  id: number;
  college_id: number;
  name: string;
  code?: string;
  is_active: boolean;
  sections_count?: number;
  candidates_count?: number;
  sections: AdminCollegeSection[];
  created_at?: string;
  updated_at?: string;
}

export interface AdminCollegeDetail extends AdminCollege {
  departments?: AdminDepartment[];
  candidates?: AdminCandidate[];
  assigned_assessments?: {
    id: string;
    code: string;
    title: string;
    status: string;
    is_open: boolean;
    duration_minutes: number;
    total_marks: number;
  }[];
}

export interface AdminAssessmentAuditLog {
  id: number;
  action: string;
  entity_type: string;
  entity_id: string;
  performed_by_name: string;
  timestamp: string;
  details: Record<string, unknown>;
}

export interface AdminSection {
  id: number;
  name: string;
  code: string;
  drive_code?: string;
  description: string;
  is_active: boolean;
  order: number;
  questions_count?: number;
  question_count?: number;
  assessments_count?: number;
  assessment_count?: number;
  created_at?: string;
  updated_at?: string;
}

export type AdminAssessmentSectionAllocation = AdminSectionAllocation;

export interface AdminSectionAllocation {
  id?: number;
  section?: number;
  section_id: number;
  section_name?: string;
  section_code?: string;
  question_count: number;
  marks_per_question: number;
  order: number;
  available_questions_count?: number;
}

export interface AdminAssessment {
  id: string;
  code: string;
  title: string;
  description: string;
  status: 'DRAFT' | 'READY' | 'SCHEDULED' | 'OPEN' | 'CLOSED' | 'ARCHIVED';
  is_open: boolean;
  assessment_type?: 'STANDARD' | 'MOCK' | 'SELECTION' | 'SURVEY';
  is_results_released?: boolean;
  pool_questions_count?: number;
  pool_aptitude_count?: number;
  pool_coding_count?: number;
  pool_sufficient?: boolean;
  duration_minutes: number;
  total_marks: number;
  question_marks?: Record<string, number>;
  aptitude_count: number;
  coding_count: number;
  sections?: AdminSectionAllocation[];
  max_attempts: number;
  max_tab_switches_warning: number;
  auto_submit_on_tab_limit: boolean;
  proctoring_auto_submit_enabled?: boolean;
  max_camera_violations?: number;
  max_face_absence_seconds?: number;
  multiple_face_threshold?: number;
  max_devtools_incidents?: number;
  screen_share_policy?: 'WARN' | 'REQUIRED' | 'AUTO_SUBMIT';
  scheduled_start_time?: string | null;
  scheduled_end_time?: string | null;
  opened_at?: string | null;
  closed_at?: string | null;
  close_policy: 'ALLOW_FINISH' | 'STRICT_CUTOFF';
  delivery_mode?: 'MCQ' | 'CODING' | 'PDF_CODING';
  pdf_filename?: string | null;
  pdf_file_size?: number | null;
  pdf_uploaded_at?: string | null;
  created_at: string;
  updated_at: string;
  eligible_colleges: { id: number; name: string; code: string }[];
  eligible_colleges_count: number;
  drives?: Array<{ id: string; name: string; code: string }>;
  drives_count?: number;
  is_standalone?: boolean;
  attempts_count: number;
  in_progress_count: number;
  submitted_count: number;
  passing_marks?: number | null;
  passing_percentage?: number | null;
  instructions?: string;
  is_seb_required?: boolean;
  seb_browser_exam_key?: string;
  seb_config_key?: string;
  started_attempts_count?: number;
}

export interface AdminCameraBypassItem {
  id: string;
  candidate_id: string;
  candidate_name: string;
  candidate_reg_no: string;
  candidate_college: string;
  assessment_id: string;
  assessment_title: string;
  reason: string;
  authorized_by: string;
  is_used: boolean;
  created_at: string;
}

export interface AdminAssessmentDetail extends AdminAssessment {
  audit_logs: AdminAssessmentAuditLog[];
}

export interface AdminCandidate {
  id: string;
  full_name: string;
  register_number: string;
  college: string;
  college_ref_id?: number | null;
  college_code?: string;
  email: string;
  department: string;
  department_ref_id?: number | null;
  department_name?: string;
  section_ref_id?: number | null;
  section_name?: string;
  year_of_study: string;
  phone_number?: string;
  is_active: boolean;
  created_at: string;
  attempts_count: number;
  latest_state?: string;
  latest_score?: number | null;
  latest_max_marks?: number | null;
}

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  num_pages: number;
  current_page: number;
  page_size?: number;
  has_next: boolean;
  has_previous: boolean;
  results: T[];
}

export interface AdminQuestion {
  id: number;
  prompt: string;
  section_type: string;
  section_id?: number | null;
  section_name?: string;
  category?: string;
  difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  marks?: number;
  question_type?: 'MCQ' | 'CODING';
  has_programming_details?: boolean;
  programming_details?: AdminProgrammingDetails | null;
  is_global?: boolean;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_option: 'A' | 'B' | 'C' | 'D';
  explanation?: string;
  assessment_type?: string;
  assessment_id?: string;
  assessment_title?: string;
  assigned_assessments?: { id: string; code: string; title: string }[];
  pool_memberships?: { id: string; name: string; code: string }[];
  is_unassigned?: boolean;
  is_active: boolean;
  is_archived?: boolean;
  can_be_deleted?: boolean;
  created_at?: string;
}

export interface ExportScoreThreshold {
  min: number;
  max: number;
  color: string;
  label: string;
}

export interface AdminAssessmentConfig {
  id: number;
  title: string;
  description: string;
  duration_minutes?: number;
  total_marks?: number;
  aptitude_count?: number;
  coding_count?: number;
  max_attempts: number;
  max_tab_switches_warning: number;
  auto_submit_on_tab_limit: boolean;
  proctoring_auto_submit_enabled?: boolean;
  max_camera_violations?: number;
  max_face_absence_seconds?: number;
  multiple_face_threshold?: number;
  max_devtools_incidents?: number;
  screen_share_policy?: 'WARN' | 'REQUIRED' | 'AUTO_SUBMIT';
  export_header_bg_color: string;
  export_header_text_color: string;
  export_alt_row_color: string;
  enable_alt_row_styling: boolean;
  enable_advanced_animations?: boolean;
  export_score_thresholds: ExportScoreThreshold[];
  is_active: boolean;
  updated_at: string;
}

export interface AdminLiveAttempt {
  id: string;
  candidate_id: string;
  candidate_name: string;
  register_number: string;
  college: string;
  college_id?: number;
  assessment_id?: string;
  assessment_title?: string;
  assessment_code?: string;
  state: string;
  started_at: string;
  deadline: string;
  remaining_seconds: number;
  answered_count: number;
  total_questions: number;
  tab_switch_count: number;
  fullscreen_exit_count: number;
  integrity_events_count: number;
  is_flagged: boolean;
  flag_reason?: string;
  total_score: number;
  delivery_mode?: 'MCQ' | 'CODING' | 'PDF_CODING';
  is_manual_evaluation_pending?: boolean;
  coding_eval_status?: 'NONE' | 'IN_PROGRESS' | 'AUTO_EVALUATED' | 'EVALUATION_FAILED' | 'MANUAL_REVIEW_REQUIRED' | 'FINALIZED';
  coding_submissions_count?: number;
  auto_evaluated_count?: number;
  manual_pending_count?: number;
  failed_eval_count?: number;
}

export interface AdminQuestionReviewSnapshot {
  id: number;
  question_id?: number | null;
  question_order: number;
  question_type?: 'MCQ' | 'CODING' | string;
  section_type: string;
  category?: string;
  prompt: string;
  option_a_text: string;
  option_b_text: string;
  option_c_text: string;
  option_d_text: string;
  correct_option_key: string | null;
  selected_option: string;
  is_correct: boolean | null;
  max_marks?: number;
  marks_awarded?: number;
  programming_data?: {
    allowed_languages?: string[];
    comparison_mode?: string;
    time_limit_seconds?: number;
    total_sample_cases?: number;
    total_test_cases?: number | null;
  } | null;
  coding_evaluation?: {
    has_submission: boolean;
    submission_id?: string;
    submission_sequence?: number;
    language?: string;
    source_code?: string;
    verdict?: string;
    review_status?: string;
    evaluation_state?: 'NOT_SUBMITTED' | 'IN_PROGRESS' | 'AUTO_EVALUATED' | 'EVALUATION_FAILED' | 'MANUAL_REVIEW_REQUIRED' | 'FINALIZED' | string;
    score_awarded?: number;
    max_marks?: number;
    total_test_cases?: number;
    passed_test_cases?: number;
    execution_time_ms?: number;
    compile_output?: string;
    review_notes?: string;
    created_at?: string | null;
  } | null;
  explanation: string;
  answered_at: string | null;
}

export interface AdminIntegrityEvent {
  id: number;
  event_id?: string;
  attempt_id: string;
  assessment_id?: string;
  candidate_name: string;
  register_number: string;
  college: string;
  event_type: string;
  metadata: Record<string, unknown>;
  created_at: string;
  timestamp?: string;
  is_reviewed?: boolean;
  review_notes?: string;
  reviewed_by_name?: string | null;
  reviewed_at?: string | null;
}

export interface AdminAttemptReview {
  id: string;
  candidate: AdminCandidate;
  assessment_id?: string;
  assessment_title?: string;
  assessment_code?: string;
  state: string;
  started_at: string;
  deadline: string;
  submitted_at: string;
  aptitude_score: number;
  coding_score: number;
  total_score: number;
  percentage: number;
  tab_switch_count: number;
  fullscreen_exit_count: number;
  is_flagged: boolean;
  flag_reason: string;
  total_questions: number;
  answered_count: number;
  delivery_mode?: 'MCQ' | 'CODING' | 'PDF_CODING';
  is_manual_evaluation_pending?: boolean;
  coding_eval_status?: 'NONE' | 'IN_PROGRESS' | 'AUTO_EVALUATED' | 'EVALUATION_FAILED' | 'MANUAL_REVIEW_REQUIRED' | 'FINALIZED';
  section_scores?: Record<string, {
    section_code: string;
    score: number;
    max_marks: number;
    correct: number;
    total_questions: number;
    percentage: number;
    marks_per_question?: number;
    manual_evaluation_pending?: boolean;
    evaluation_failed?: boolean;
  }>;
  pdf_filename?: string;
  pdf_file_size?: number;
  questions: AdminQuestionReviewSnapshot[];
  integrity_events: AdminIntegrityEvent[];
  code_submissions?: Array<{
    id: string;
    question_id?: number | null;
    question_title: string;
    language: string;
    source_code: string;
    submission_sequence?: number;
    engine_version?: string;
    verdict: string;
    review_status?: string;
    score_awarded: number;
    max_marks?: number;
    evaluation_summary?: {
      total_test_cases?: number;
      passed_count?: number;
      failed_count?: number;
      score_awarded?: number;
      max_marks?: number;
      comparison_mode?: string;
      verdict?: string;
      execution_time_ms?: number;
      engine_version?: string;
      untrusted_browser_evaluation?: boolean;
      security_note?: string;
      score_clamped?: boolean;
    };
    reviewed_by?: string | null;
    reviewed_at?: string | null;
    review_notes?: string;
    browser_execution_metadata?: {
      is_authoritative?: boolean;
      is_verified?: boolean;
      runtime_name?: string;
      runtime_version?: string;
      browser_status?: string;
      public_samples_attempted?: number;
      public_samples_passed?: number;
      execution_time_ms?: number;
    };
    total_test_cases: number;
    passed_test_cases: number;
    execution_time_ms: number;
    memory_used_kb: number;
    compile_output?: string;
    created_at?: string;
    test_results: Array<{
      id: string;
      test_case_id?: string | null;
      is_public: boolean;
      status: string;
      passed: boolean;
      input_text?: string;
      expected_output?: string;
      actual_output?: string;
      error_message?: string;
      execution_time_ms: number;
    }>;
  }>;
}

export interface AdminResult {
  id: string;
  candidate_id: string;
  candidate_name: string;
  register_number: string;
  college: string;
  college_id?: number;
  assessment_id?: string;
  assessment_title?: string;
  assessment_code?: string;
  department: string;
  year_of_study: string;
  delivery_mode?: 'MCQ' | 'CODING' | 'PDF_CODING';
  is_manual_evaluation_pending?: boolean;
  coding_eval_status?: 'NONE' | 'IN_PROGRESS' | 'AUTO_EVALUATED' | 'EVALUATION_FAILED' | 'MANUAL_REVIEW_REQUIRED' | 'FINALIZED';
  section_scores?: Record<string, {
    section_code: string;
    score: number;
    max_marks: number;
    correct: number;
    total_questions: number;
    percentage: number;
    marks_per_question?: number;
    manual_evaluation_pending?: boolean;
    evaluation_failed?: boolean;
  }>;
  pdf_filename?: string;
  state: string;
  aptitude_score: number;
  coding_score: number;
  total_score: number;
  percentage: number;
  started_at: string;
  submitted_at: string;
  tab_switch_count: number;
  fullscreen_exit_count: number;
  is_flagged: boolean;
  flag_reason?: string;
  assessment_total_marks?: number;
  assessment_aptitude_count?: number;
  assessment_coding_count?: number;
}

// ─── AUTH & STATS ───────────────────────────────────────────────────────────
export async function getAdminMe(): Promise<AdminUser> {
  const res = await adminApi.get<AdminUser>('/me/');
  return res.data;
}

export async function getAdminStats(): Promise<AdminStats> {
  const res = await adminApi.get<AdminStats>('/stats/');
  return res.data;
}

// ─── COLLEGES MODULE ────────────────────────────────────────────────────────
export async function getAdminColleges(params?: { search?: string; is_active?: string; district?: string }): Promise<AdminCollege[]> {
  const res = await adminApi.get<AdminCollege[]>('/colleges/', { params });
  return res.data;
}

export async function getAdminCollegeDetail(id: number): Promise<AdminCollegeDetail> {
  const res = await adminApi.get<AdminCollegeDetail>(`/colleges/${id}/`);
  return res.data;
}

export async function createAdminCollege(data: Partial<AdminCollege>): Promise<AdminCollege> {
  const res = await adminApi.post<AdminCollege>('/colleges/', data);
  return res.data;
}

export async function updateAdminCollege(id: number, data: Partial<AdminCollege>): Promise<AdminCollegeDetail> {
  const res = await adminApi.patch<AdminCollegeDetail>(`/colleges/${id}/`, data);
  return res.data;
}

export async function toggleAdminCollegeStatus(id: number): Promise<{ id: number; is_active: boolean; message: string }> {
  const res = await adminApi.post(`/colleges/${id}/toggle-status/`);
  return res.data;
}

export async function mergeAdminCollege(
  sourceId: number,
  targetCollegeId: number
): Promise<{ message: string; reassigned_candidates_count: number; target_college: AdminCollege }> {
  const res = await adminApi.post(`/colleges/${sourceId}/merge/`, {
    target_college_id: targetCollegeId,
  });
  return res.data;
}

export async function deleteAdminCollege(id: number): Promise<{ message: string }> {
  const res = await adminApi.delete(`/colleges/${id}/`);
  return res.data;
}

export async function getAdminCollegeDepartments(collegeId: number): Promise<AdminDepartment[]> {
  const res = await adminApi.get<AdminDepartment[]>(`/colleges/${collegeId}/departments/`);
  return res.data;
}

export async function createAdminDepartment(
  collegeId: number,
  data: { name: string; code?: string; is_active?: boolean }
): Promise<AdminDepartment> {
  const res = await adminApi.post<AdminDepartment>(`/colleges/${collegeId}/departments/`, data);
  return res.data;
}

export async function updateAdminDepartment(
  departmentId: number,
  data: { name?: string; code?: string; is_active?: boolean }
): Promise<AdminDepartment> {
  const res = await adminApi.patch<AdminDepartment>(`/college-departments/${departmentId}/`, data);
  return res.data;
}

export async function toggleAdminDepartmentStatus(departmentId: number): Promise<AdminDepartment> {
  const res = await adminApi.post<AdminDepartment>(`/college-departments/${departmentId}/toggle-status/`);
  return res.data;
}

export async function createAdminCollegeSection(
  departmentId: number,
  data: { name: string; is_active?: boolean }
): Promise<AdminCollegeSection> {
  const res = await adminApi.post<AdminCollegeSection>(`/college-departments/${departmentId}/sections/`, data);
  return res.data;
}

export async function updateAdminCollegeSection(
  sectionId: number,
  data: { name?: string; is_active?: boolean }
): Promise<AdminCollegeSection> {
  const res = await adminApi.patch<AdminCollegeSection>(`/college-sections/${sectionId}/`, data);
  return res.data;
}

export async function toggleAdminCollegeSectionStatus(sectionId: number): Promise<AdminCollegeSection> {
  const res = await adminApi.post<AdminCollegeSection>(`/college-sections/${sectionId}/toggle-status/`);
  return res.data;
}

export async function bulkDeleteAdminColleges(ids: number[]): Promise<{
  message: string;
  deleted_count: number;
  blocked_count: number;
  deleted_ids: number[];
  blocked_colleges: { id: number; name: string; attempts_count: number }[];
}> {
  const res = await adminApi.post('/colleges/bulk-delete/', { ids });
  return res.data;
}

export async function importAdminCollegeCandidates(
  collegeId: number,
  file?: File,
  csvContent?: string
): Promise<{ total_rows: number; created_count: number; updated_count: number; errors: string[] }> {
  if (file) {
    const formData = new FormData();
    formData.append('file', file);
    const res = await adminApi.post(`/colleges/${collegeId}/import-candidates/`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  } else {
    const res = await adminApi.post(`/colleges/${collegeId}/import-candidates/`, { csv_content: csvContent });
    return res.data;
  }
}

// ─── ASSESSMENTS MODULE ─────────────────────────────────────────────────────
export async function getAdminAssessments(params?: { status?: string; search?: string }): Promise<AdminAssessment[]> {
  const res = await adminApi.get<AdminAssessment[]>('/assessments/', { params });
  return res.data;
}

export async function getAdminAssessmentDetail(id: string): Promise<AdminAssessmentDetail> {
  const res = await adminApi.get<AdminAssessmentDetail>(`/assessments/${id}/`);
  return res.data;
}

export async function createAdminAssessment(
  data: FormData | (Partial<AdminAssessment> & { eligible_college_ids?: number[]; drive_ids?: string[] })
): Promise<AdminAssessmentDetail> {
  const isFormData = typeof FormData !== 'undefined' && data instanceof FormData;
  const res = await adminApi.post<AdminAssessmentDetail>(
    '/assessments/',
    data,
    isFormData ? { headers: { 'Content-Type': 'multipart/form-data' } } : undefined
  );
  return res.data;
}

export async function updateAdminAssessment(
  id: string,
  data: Partial<AdminAssessment> & { eligible_college_ids?: number[]; drive_ids?: string[] }
): Promise<AdminAssessmentDetail> {
  const res = await adminApi.patch<AdminAssessmentDetail>(`/assessments/${id}/`, data);
  return res.data;
}

export async function deleteAdminAssessment(id: string): Promise<{ message: string }> {
  const res = await adminApi.delete(`/assessments/${id}/`);
  return res.data;
}

export async function bulkDeleteAdminAssessments(ids: string[]): Promise<{
  message: string;
  deleted_count: number;
  archived_count: number;
  deleted_ids: string[];
  archived_ids: string[];
}> {
  const res = await adminApi.post('/assessments/bulk-delete/', { ids });
  return res.data;
}

export async function prepareAdminAssessment(id: string): Promise<{ message: string; status: string }> {
  const res = await adminApi.post(`/assessments/${id}/prepare/`);
  return res.data;
}

export async function openAdminAssessment(id: string): Promise<{ message: string; status: string; opened_at: string }> {
  const res = await adminApi.post(`/assessments/${id}/open/`);
  return res.data;
}

export async function closeAdminAssessment(id: string, closePolicy?: 'ALLOW_FINISH' | 'STRICT_CUTOFF'): Promise<{ message: string; status: string; closed_at: string; close_policy: string }> {
  const res = await adminApi.post(`/assessments/${id}/close/`, { close_policy: closePolicy });
  return res.data;
}

export async function archiveAdminAssessment(id: string): Promise<{ message: string; status: string }> {
  const res = await adminApi.post(`/assessments/${id}/archive/`);
  return res.data;
}

export async function getAdminAssessmentColleges(id: string): Promise<{
  assessment_id: string;
  assessment_title: string;
  assessment_status: string;
  assigned_college_ids: number[];
  colleges: { id: number; name: string; code: string; is_assigned: boolean }[];
}> {
  const res = await adminApi.get(`/assessments/${id}/assign-colleges/`);
  return res.data;
}

export async function assignAdminAssessmentColleges(
  id: string,
  collegeIds: number[]
): Promise<{
  message: string;
  eligible_colleges: { id: number; name: string; code: string }[];
  assessment?: AdminAssessmentDetail;
}> {
  const res = await adminApi.post(`/assessments/${id}/assign-colleges/`, { college_ids: collegeIds });
  return res.data;
}


export async function removeAdminAssessmentQuestion(
  assessmentId: string,
  questionId: number
): Promise<{ message: string; total_questions: number; is_sufficient: boolean }> {
  const res = await adminApi.post(`/assessments/${assessmentId}/assign-questions/`, {
    action: 'remove',
    question_ids: [questionId],
  });
  return res.data;
}

export async function addAdminAssessmentQuestions(
  assessmentId: string,
  questionIds: number[]
): Promise<{ message: string; total_questions: number; is_sufficient: boolean }> {
  const res = await adminApi.post(`/assessments/${assessmentId}/assign-questions/`, {
    action: 'add',
    question_ids: questionIds,
  });
  return res.data;
}

export async function replaceAdminAssessmentQuestion(
  assessmentId: string,
  oldQuestionId: number,
  newQuestionId: number
): Promise<{ message: string; total_questions: number; is_sufficient: boolean }> {
  await adminApi.post(`/assessments/${assessmentId}/assign-questions/`, {
    action: 'remove',
    question_ids: [oldQuestionId],
  });
  const res = await adminApi.post(`/assessments/${assessmentId}/assign-questions/`, {
    action: 'add',
    question_ids: [newQuestionId],
  });
  return res.data;
}

export async function assignAdminAssessmentQuestions(
  id: string,
  data: { question_ids?: number[]; action?: 'assign' | 'remove' | 'set'; assessment_type?: string }
): Promise<{
  message: string;
  total_assigned: number;
  aptitude_count: number;
  coding_count: number;
  is_sufficient: boolean;
}> {
  const res = await adminApi.post(`/assessments/${id}/assign-questions/`, data);
  return res.data;
}

export async function releaseAdminAssessmentResults(
  id: string,
  isReleased: boolean = true
): Promise<{
  message: string;
  is_results_released: boolean;
  results_released_at: string | null;
}> {
  const res = await adminApi.post(`/assessments/${id}/release-results/`, { is_results_released: isReleased });
  return res.data;
}

export async function getAdminAssessmentAuditLogs(id: string): Promise<AdminAssessmentAuditLog[]> {
  const res = await adminApi.get<AdminAssessmentAuditLog[]>(`/assessments/${id}/audit-logs/`);
  return res.data;
}

export async function getAdminGlobalAuditLogs(): Promise<AdminAssessmentAuditLog[]> {
  const res = await adminApi.get<AdminAssessmentAuditLog[]>('/audit-logs/');
  return res.data;
}

export async function uploadAdminAssessmentPdf(
  id: string,
  file: File
): Promise<{ message: string; pdf_filename: string; pdf_file_size: number; pdf_uploaded_at: string }> {
  const formData = new FormData();
  formData.append('pdf_file', file);
  const res = await adminApi.post(`/assessments/${id}/upload-pdf/`, formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  return res.data;
}

export async function fetchAdminAssessmentPdfBlob(id: string): Promise<Blob> {
  const res = await adminApi.get(`/assessments/${id}/pdf/`, {
    responseType: 'blob',
  });
  return res.data;
}

// ─── CANDIDATES MODULE ──────────────────────────────────────────────────────
export async function getAdminCandidates(params?: { search?: string; college_id?: string | number; is_active?: string }): Promise<AdminCandidate[]> {
  const res = await adminApi.get<AdminCandidate[]>('/candidates/', { params });
  return res.data;
}

export async function getAdminCandidatesPaginated(params: {
  search?: string;
  college_id?: string | number;
  is_active?: string;
  page: number;
  page_size: number;
}): Promise<PaginatedResponse<AdminCandidate>> {
  const res = await adminApi.get<PaginatedResponse<AdminCandidate>>('/candidates/', { params });
  return res.data;
}

export async function getAdminCandidateDetail(id: string): Promise<AdminCandidate & { attempts: unknown[] }> {
  const res = await adminApi.get(`/candidates/${id}/`);
  return res.data;
}

export async function toggleAdminCandidateStatus(id: string): Promise<{ id: string; is_active: boolean; message: string }> {
  const res = await adminApi.post(`/candidates/${id}/toggle-status/`);
  return res.data;
}

export async function deleteAdminCandidate(id: string): Promise<{
  message: string;
  action: 'DELETED' | 'ANONYMIZED';
  id: string;
}> {
  const res = await adminApi.delete(`/candidates/${id}/`);
  return res.data;
}

export async function bulkDeleteAdminCandidates(ids: string[]): Promise<{
  message: string;
  deleted_count: number;
  anonymized_count: number;
  total_processed: number;
}> {
  const res = await adminApi.post('/candidates/bulk-delete/', { ids });
  return res.data;
}

export async function exportAdminCandidatesCSV(params?: {
  college_id?: string | number;
  search?: string;
  is_active?: string;
}): Promise<Blob> {
  const res = await adminApi.get('/candidates/export-csv/', {
    params,
    responseType: 'blob',
  });
  return res.data;
}

// ─── QUESTION BANK MODULE ───────────────────────────────────────────────────
export async function getAdminQuestions(params?: {
  section_type?: string;
  section_id?: number | string;
  category?: string;
  difficulty?: string;
  is_active?: string;
  search?: string;
  assessment_id?: string;
  assessment_type?: string;
  question_type?: 'MCQ' | 'CODING';
  unassigned?: boolean;
  pool_id?: string;
  include_pool_only?: boolean;
}): Promise<AdminQuestion[]> {
  const res = await adminApi.get<AdminQuestion[]>('/questions/', { params });
  return res.data;
}

export async function getAdminQuestion(id: number): Promise<AdminQuestion> {
  const res = await adminApi.get<AdminQuestion>(`/questions/${id}/`);
  return res.data;
}

export async function createAdminQuestion(data: Partial<AdminQuestion> & { assessment_id?: string; coding_details?: any }): Promise<AdminQuestion> {
  const res = await adminApi.post<AdminQuestion>('/questions/', data);
  return res.data;
}

export async function updateAdminQuestion(
  id: number,
  data: Partial<AdminQuestion> & { assessment_id?: string; coding_details?: any }
): Promise<AdminQuestion> {
  const res = await adminApi.put<AdminQuestion>(`/questions/${id}/`, data);
  return res.data;
}

export async function toggleAdminQuestion(id: number): Promise<{ id: number; is_active: boolean }> {
  const res = await adminApi.post(`/questions/${id}/toggle/`);
  return res.data;
}

export async function bulkUpdateAdminQuestions(
  ids: number[],
  updates: {
    section_type?: string;
    category?: string;
    difficulty?: 'EASY' | 'MEDIUM' | 'HARD';
    is_active?: boolean;
  }
): Promise<{ updated_count: number; message: string }> {
  const res = await adminApi.post('/questions/bulk-update/', { ids, ...updates });
  return res.data;
}

export async function deleteAdminQuestion(
  id: number,
  params?: { assessment_id?: string }
): Promise<{ deleted: boolean; archived?: boolean; message: string }> {
  const res = await adminApi.delete(`/questions/${id}/`, { params });
  return res.data;
}

export async function bulkDeleteAdminQuestions(
  ids: number[],
  assessment_id?: string
): Promise<{ deleted_count: number; archived_count: number; message: string }> {
  const res = await adminApi.post('/questions/bulk-delete/', { ids, assessment_id });
  return res.data;
}

export async function archiveAdminQuestion(
  id: number,
  archive: boolean = true
): Promise<{ message: string; is_archived: boolean }> {
  const res = await adminApi.post(`/questions/${id}/archive/`, { archive });
  return res.data;
}

export interface CSVSectionPreview {
  code: string;
  raw_section?: string;
  raw_variants?: string[];
  detected_name: string;
  row_count: number;
  count?: number;
  matched?: boolean;
  matched_section_id: number | null;
  matched_section_name: string | null;
  matched_section_code?: string | null;
}

export interface CSVImportPreviewResponse {
  success?: boolean;
  detected_type?: 'MCQ' | 'CODING';
  detected_encoding?: string;
  delimiter?: string;
  total_rows: number;
  valid_count?: number;
  error_count?: number;
  target_pool?: { id: string; name: string; code: string };
  detected_sections: CSVSectionPreview[];
  unmatched_sections_count?: number;
  requires_section_resolution?: boolean;
  duplicate_section_variants?: Array<{ canonical_code: string; variants: string[] }>;
  available_sections?: Array<{ id: number; name: string; code: string; description?: string; order?: number }>;
  sample_rows: Record<string, string | number>[];
  errors: Array<string | { row?: number; error?: string }>;
}

export interface CSVImportCommitOptions {
  destination_mode?: 'GLOBAL_ONLY' | 'EXISTING_POOLS' | 'NEW_POOL' | 'POOL_ONLY' | 'GLOBAL_AND_POOLS';
  pool_ids?: string[];
  new_pool_name?: string;
  add_to_global_bank?: boolean;
}

export async function previewAdminQuestionsCSV(
  file?: File,
  csvContent?: string,
  poolId?: string
): Promise<CSVImportPreviewResponse> {
  if (file) {
    const formData = new FormData();
    formData.append('file', file);
    if (poolId) formData.append('pool_id', poolId);
    const res = await adminApi.post<CSVImportPreviewResponse>('/questions/import-preview/', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  } else {
    const res = await adminApi.post<CSVImportPreviewResponse>('/questions/import-preview/', {
      csv_content: csvContent,
      pool_id: poolId || undefined,
    });
    return res.data;
  }
}

export interface SectionMappingRule {
  action: 'map' | 'create' | 'skip';
  target_section_id?: number;
  target_section_code?: string;
  target_section_name?: string;
  description?: string;
  display_order?: number;
}

export async function importAdminQuestionsCSV(
  assessmentId?: string,
  file?: File,
  csvContent?: string,
  sectionMapping?: Record<string, SectionMappingRule>,
  options?: CSVImportCommitOptions
): Promise<{
  success?: boolean;
  success_count: number;
  imported_count?: number;
  skipped_count?: number;
  error_count: number;
  errors: Array<string | { row?: number; error?: string }>;
  assessment_id?: string;
  assessment_title?: string;
  total_pool_count?: number;
  assigned_pools?: { id: string; name: string; questions_count?: number }[];
  add_to_global_bank?: boolean;
}> {
  if (file) {
    const formData = new FormData();
    formData.append('file', file);
    if (assessmentId) formData.append('assessment_id', assessmentId);
    if (sectionMapping) formData.append('section_mapping', JSON.stringify(sectionMapping));
    if (options?.destination_mode) formData.append('destination_mode', options.destination_mode);
    if (options?.pool_ids && options.pool_ids.length > 0) {
      formData.append('pool_ids', JSON.stringify(options.pool_ids));
    }
    if (options?.new_pool_name) formData.append('new_pool_name', options.new_pool_name);
    if (options?.add_to_global_bank !== undefined) {
      formData.append('add_to_global_bank', String(options.add_to_global_bank));
    }
    const res = await adminApi.post('/questions/import-csv/', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  } else {
    const res = await adminApi.post('/questions/import-csv/', {
      assessment_id: assessmentId || undefined,
      csv_content: csvContent,
      section_mapping: sectionMapping,
      ...options,
    });
    return res.data;
  }
}

export async function previewAdminPoolCSV(
  poolId: string,
  file?: File,
  csvContent?: string
): Promise<CSVImportPreviewResponse> {
  if (file) {
    const formData = new FormData();
    formData.append('file', file);
    const res = await adminApi.post<CSVImportPreviewResponse>(`/question-pools/${poolId}/import-preview/`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  }
  const res = await adminApi.post<CSVImportPreviewResponse>(`/question-pools/${poolId}/import-preview/`, {
    csv_content: csvContent,
  });
  return res.data;
}

export async function importAdminPoolCSV(
  poolId: string,
  payload: {
    file?: File;
    csvContent?: string;
    sectionMapping?: Record<string, SectionMappingRule>;
    addToGlobalBank?: boolean;
  }
): Promise<{
  success: boolean;
  imported_count: number;
  success_count: number;
  error_count: number;
  errors: Array<string | { row?: number; error?: string }>;
  assigned_pools: { id: string; name: string; questions_count?: number }[];
  add_to_global_bank: boolean;
  detected_type?: string;
  detected_encoding?: string;
}> {
  if (payload.file) {
    const formData = new FormData();
    formData.append('file', payload.file);
    if (payload.sectionMapping) {
      formData.append('section_mapping', JSON.stringify(payload.sectionMapping));
      formData.append('require_section_resolution', 'true');
    }
    formData.append('add_to_global_bank', String(Boolean(payload.addToGlobalBank)));
    const res = await adminApi.post(`/question-pools/${poolId}/import-csv/`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  }
  const res = await adminApi.post(`/question-pools/${poolId}/import-csv/`, {
    csv_content: payload.csvContent,
    section_mapping: payload.sectionMapping,
    require_section_resolution: Boolean(payload.sectionMapping),
    add_to_global_bank: Boolean(payload.addToGlobalBank),
  });
  return res.data;
}

// ─── CONFIGURATION MODULE ───────────────────────────────────────────────────
export async function getAdminConfig(): Promise<AdminAssessmentConfig> {
  const res = await adminApi.get<AdminAssessmentConfig>('/config/');
  return res.data;
}

export async function updateAdminConfig(data: Partial<AdminAssessmentConfig>): Promise<AdminAssessmentConfig> {
  const res = await adminApi.put<AdminAssessmentConfig>('/config/', data);
  return res.data;
}

// ─── REUSABLE SECTION LIBRARY MODULE ────────────────────────────────────────
export async function getAdminSections(): Promise<AdminSection[]> {
  const res = await adminApi.get<AdminSection[]>('/sections/');
  return res.data;
}

export async function createAdminSection(data: Partial<AdminSection>): Promise<AdminSection> {
  const res = await adminApi.post<AdminSection>('/sections/', data);
  return res.data;
}

export async function updateAdminSection(id: number, data: Partial<AdminSection>): Promise<AdminSection> {
  const res = await adminApi.patch<AdminSection>(`/sections/${id}/`, data);
  return res.data;
}

export async function deleteAdminSection(id: number): Promise<{ message?: string }> {
  const res = await adminApi.delete(`/sections/${id}/`);
  return res.data;
}

export async function bulkDeleteAdminSections(ids: number[]): Promise<{
  message: string;
  deleted_count: number;
  blocked_count: number;
  deleted_ids: number[];
  blocked_sections: { id: number; name: string; questions_count: number; assessments_count: number }[];
}> {
  const res = await adminApi.post('/sections/bulk-delete/', { ids });
  return res.data;
}

// ─── INDEPENDENT QUESTION POOLS MODULE ─────────────────────────────────────
export type PoolQuestionType = 'MCQ' | 'CODING';

export interface AdminQuestionPoolSectionBreakdown {
  section_id: number;
  section_name: string;
  section_code: string;
  question_count: number;
  mcq_count: number;
  coding_count: number;
}

export interface AdminQuestionPool {
  id: string;
  name: string;
  code: string;
  question_type: PoolQuestionType | null;
  drive_code?: string;
  description: string;
  category: string;
  is_active: boolean;
  questions_count: number;
  assessments_count: number;
  mcq_count?: number;
  coding_count?: number;
  is_mixed?: boolean;
  pool_health?: 'VALID' | 'EMPTY_UNCLASSIFIED' | 'UNCLASSIFIED' | 'MIXED_TYPES' | 'TYPE_MISMATCH';
  section_breakdown?: AdminQuestionPoolSectionBreakdown[];
  created_at: string;
  updated_at: string;
  items?: {
    id: number;
    question: number;
    order: number;
    question_prompt: string;
    question_section: string;
    question_section_id?: number | null;
    question_section_name?: string;
    question_difficulty: string;
    question_marks: number;
    question_category?: string;
    question_is_archived?: boolean;
    question_is_active?: boolean;
    question_is_global?: boolean;
    question_assessment_type?: string;
    question_type?: 'MCQ' | 'CODING';
    has_programming_details?: boolean;
  }[];
  linked_assessments?: {
    assessment_id: string;
    assessment_title: string;
    assessment_code: string;
    section_name: string;
    question_count: number;
  }[];
}

export interface AdminAssessmentPoolSectionMapping {
  id?: number;
  pool_source_id: number;
  pool_id: string;
  pool_name: string;
  pool_code: string;
  pool_question_type?: PoolQuestionType | null;
  source_section_id: number;
  source_section_name: string;
  source_section_code: string;
  target_section_id: number;
  target_section_name: string;
  target_section_code: string;
  available_count: number;
  mcq_count?: number;
  coding_count?: number;
  is_enabled: boolean;
  question_quota?: number | null;
}

export interface AdminAssessmentPoolMappingsWorkspace {
  assessment_id: string;
  assessment_status: string;
  is_locked_by_attempts: boolean;
  pool_sources: Array<{
    id: number;
    pool_id: string;
    pool_name: string;
    pool_code: string;
    pool_question_type?: PoolQuestionType | null;
    section_id?: number | null;
    section_name?: string;
    question_count: number;
    randomize: boolean;
    section_breakdown: Array<{
      section_id: number;
      section_name: string;
      section_code: string;
      available_questions_count: number;
      mcq_count: number;
      coding_count: number;
    }>;
  }>;
  mappings: AdminAssessmentPoolSectionMapping[];
  sections: AdminSectionAllocation[];
  reconciliation: {
    added_groups: Array<{
      pool_source_id: number;
      pool_id: string;
      pool_name: string;
      source_section_id: number;
      source_section_name: string;
      source_section_code: string;
      available_count: number;
    }>;
    removed_groups: Array<{
      mapping_id: number;
      pool_source_id: number;
      pool_name: string;
      source_section_id: number;
      source_section_name: string;
      source_section_code: string;
      target_section_id: number;
      target_section_name: string;
    }>;
    warnings: string[];
    requires_confirmation: boolean;
  };
}

export interface AdminAssessmentPoolSource {
  id: number;
  assessment: string;
  pool: string;
  pool_name: string;
  pool_code: string;
  pool_question_type?: PoolQuestionType | null;
  section?: number;
  section_name?: string;
  section_code?: string;
  question_count: number;
  randomize: boolean;
  created_at: string;
}

export async function getAdminQuestionPools(params?: {
  q?: string;
  category?: string;
  is_active?: boolean;
  question_type?: PoolQuestionType | 'UNCLASSIFIED';
}): Promise<AdminQuestionPool[]> {
  const res = await adminApi.get<AdminQuestionPool[]>('/question-pools/', { params });
  return res.data;
}

export async function createAdminQuestionPool(data: {
  name: string;
  code?: string;
  question_type: PoolQuestionType;
  description?: string;
  category?: string;
  is_active?: boolean;
}): Promise<AdminQuestionPool> {
  const res = await adminApi.post<AdminQuestionPool>('/question-pools/', data);
  return res.data;
}

export async function reconcileAdminQuestionPool(
  poolId: string,
  targetType: PoolQuestionType,
  detachIncompatible = true
): Promise<{ success: boolean; detached_count: number; pool: AdminQuestionPool }> {
  const res = await adminApi.post(`/question-pools/${poolId}/reconcile/`, {
    target_type: targetType,
    detach_incompatible: detachIncompatible,
  });
  return res.data;
}

export async function getAdminQuestionPoolDetail(poolId: string): Promise<AdminQuestionPool> {
  const res = await adminApi.get<AdminQuestionPool>(`/question-pools/${poolId}/`);
  return res.data;
}

export async function updateAdminQuestionPool(
  poolId: string,
  data: Partial<AdminQuestionPool>
): Promise<AdminQuestionPool> {
  const res = await adminApi.put<AdminQuestionPool>(`/question-pools/${poolId}/`, data);
  return res.data;
}

export async function deleteAdminQuestionPool(poolId: string): Promise<{ message: string; deleted: boolean }> {
  const res = await adminApi.delete(`/question-pools/${poolId}/`);
  return res.data;
}

export async function manageAdminQuestionPoolItems(
  poolId: string,
  questionIds: number[],
  action: 'add' | 'replace' | 'remove'
): Promise<AdminQuestionPool> {
  const res = await adminApi.post<AdminQuestionPool>(`/question-pools/${poolId}/items/`, {
    question_ids: questionIds,
    action,
  });
  return res.data;
}

export async function createAdminQuestionInPool(
  poolId: string,
  data: Partial<AdminQuestion> & {
    question_type?: 'MCQ' | 'CODING';
    coding_details?: any;
  }
): Promise<{ success: boolean; question: AdminQuestion; pool: AdminQuestionPool }> {
  const res = await adminApi.post(`/question-pools/${poolId}/questions/`, data);
  return res.data;
}

export async function removeAdminQuestionFromPool(
  poolId: string,
  questionId: number
): Promise<AdminQuestionPool> {
  const res = await adminApi.delete<AdminQuestionPool>(`/question-pools/${poolId}/questions/${questionId}/`);
  return res.data;
}

export async function getAdminAssessmentPoolSources(assessmentId: string): Promise<AdminAssessmentPoolSource[]> {
  const res = await adminApi.get<AdminAssessmentPoolSource[]>(`/assessments/${assessmentId}/pool-sources/`);
  return res.data;
}

export async function linkAdminAssessmentPoolSource(
  assessmentId: string,
  data: {
    pool_id: string;
    section_id?: number;
    question_count?: number;
    randomize?: boolean;
    mappings?: Array<{
      source_section_id: number;
      target_section_id: number;
      is_enabled?: boolean;
      question_quota?: number | null;
    }>;
  }
): Promise<AdminAssessmentPoolSource & { mappings?: AdminAssessmentPoolSectionMapping[] }> {
  const res = await adminApi.post(`/assessments/${assessmentId}/pool-sources/`, data);
  return res.data;
}

export async function getAdminAssessmentPoolMappings(
  assessmentId: string
): Promise<AdminAssessmentPoolMappingsWorkspace> {
  const res = await adminApi.get<AdminAssessmentPoolMappingsWorkspace>(`/assessments/${assessmentId}/pool-mappings/`);
  return res.data;
}

export async function saveAdminAssessmentPoolMappings(
  assessmentId: string,
  payload: {
    mappings: Array<{
      id?: number;
      pool_source_id: number;
      source_section_id: number;
      target_section_id: number;
      is_enabled: boolean;
      question_quota?: number | null;
    }>;
    allocations?: Array<{
      section_id: number;
      question_count: number;
      marks_per_question: number;
      order?: number;
    }>;
  }
): Promise<AdminAssessmentPoolMappingsWorkspace> {
  const res = await adminApi.put<AdminAssessmentPoolMappingsWorkspace>(`/assessments/${assessmentId}/pool-mappings/`, payload);
  return res.data;
}

export async function reconcileAdminAssessmentPoolMappings(
  assessmentId: string,
  confirmDestructive = false
): Promise<AdminAssessmentPoolMappingsWorkspace> {
  const res = await adminApi.post<AdminAssessmentPoolMappingsWorkspace>(`/assessments/${assessmentId}/pool-mappings/`, {
    action: 'reconcile',
    confirm_destructive: confirmDestructive,
  });
  return res.data;
}

export async function unlinkAdminAssessmentPoolSource(
  assessmentId: string,
  sourceId: number
): Promise<{ message: string; deleted: boolean }> {
  const res = await adminApi.delete(`/assessments/${assessmentId}/pool-sources/`, {
    data: { source_id: sourceId },
  });
  return res.data;
}

// ─── LIVE SESSIONS & RESULTS ────────────────────────────────────────────────
export async function getAdminLiveAttempts(params?: {
  state?: string;
  search?: string;
  assessment_id?: string;
  college_id?: string | number;
  coding_eval_status?: string;
}): Promise<AdminLiveAttempt[]> {
  const res = await adminApi.get<AdminLiveAttempt[]>('/attempts/live/', { params });
  return res.data;
}

export async function getAdminLiveAttemptsPaginated(params: {
  state?: string;
  search?: string;
  assessment_id?: string;
  college_id?: string | number;
  coding_eval_status?: string;
  page: number;
  page_size: number;
}): Promise<PaginatedResponse<AdminLiveAttempt>> {
  const res = await adminApi.get<PaginatedResponse<AdminLiveAttempt>>('/attempts/live/', { params });
  return res.data;
}

export async function getAdminAttemptReview(attemptId: string): Promise<AdminAttemptReview> {
  const res = await adminApi.get<AdminAttemptReview>(`/attempts/${attemptId}/review/`);
  return res.data;
}

export async function reviewAdminCodeSubmission(
  submissionId: string,
  payload: {
    review_status:
      | 'PENDING_REVIEW'
      | 'UNDER_REVIEW'
      | 'EVALUATION_IN_PROGRESS'
      | 'AUTO_BROWSER_EVALUATED'
      | 'EVALUATION_FAILED'
      | 'MANUALLY_ACCEPTED'
      | 'MANUALLY_REJECTED'
      | 'MANUALLY_SCORED';
    score_awarded?: number;
    review_notes?: string;
  }
): Promise<{
  message: string;
  submission: Record<string, any>;
  attempt: {
    id: string;
    state: string;
    coding_score: number;
    total_score: number;
    percentage: number;
    is_manual_evaluation_pending: boolean;
    coding_eval_status?: string;
  };
}> {
  const res = await adminApi.post(`/code-submissions/${submissionId}/review/`, payload);
  return res.data;
}

export async function updateAdminAttemptReviewStatus(
  attemptId: string,
  action: 'CLEAR_FLAG' | 'FLAG',
  notes?: string
): Promise<{ message: string }> {
  const res = await adminApi.post(`/attempts/${attemptId}/review/`, { action, notes });
  return res.data;
}

export async function deleteAdminAttempt(attemptId: string): Promise<{ message: string; id: string }> {
  const res = await adminApi.delete(`/attempts/${attemptId}/review/`);
  return res.data;
}

export async function bulkDeleteAdminAttempts(ids: string[]): Promise<{ message: string; deleted_count: number }> {
  const res = await adminApi.post('/attempts/bulk-delete/', { ids });
  return res.data;
}

export async function getAdminResults(params?: {
  search?: string;
  assessment_id?: string;
  college_id?: string | number;
}): Promise<AdminResult[]> {
  const res = await adminApi.get<AdminResult[]>('/results/', { params });
  return res.data;
}

export async function getAdminResultsPaginated(params: {
  search?: string;
  assessment_id?: string;
  college_id?: string | number;
  page: number;
  page_size: number;
}): Promise<PaginatedResponse<AdminResult>> {
  const res = await adminApi.get<PaginatedResponse<AdminResult>>('/results/', { params });
  return res.data;
}

export async function getAdminIntegrityEvents(params?: {
  event_type?: string;
  is_reviewed?: boolean | string;
  attempt_id?: string;
  assessment_id?: string;
  college_id?: string | number;
  search?: string;
}): Promise<AdminIntegrityEvent[]> {
  const res = await adminApi.get<AdminIntegrityEvent[]>('/integrity-events/', { params });
  return res.data;
}

export async function getAdminIntegrityEventsPaginated(params: {
  event_type?: string;
  is_reviewed?: boolean | string;
  attempt_id?: string;
  assessment_id?: string;
  college_id?: string | number;
  search?: string;
  page: number;
  page_size: number;
}): Promise<PaginatedResponse<AdminIntegrityEvent>> {
  const res = await adminApi.get<PaginatedResponse<AdminIntegrityEvent>>('/integrity-events/', { params });
  return res.data;
}

export async function reviewAdminIntegrityEvent(
  id: number,
  is_reviewed: boolean,
  review_notes?: string
): Promise<{ event: AdminIntegrityEvent; message: string }> {
  const res = await adminApi.post(`/integrity-events/${id}/review/`, {
    is_reviewed,
    review_notes,
  });
  return res.data;
}

export async function deleteAdminIntegrityEvent(id: number): Promise<{ message: string; id: number }> {
  const res = await adminApi.delete(`/integrity-events/${id}/review/`);
  return res.data;
}

export async function bulkDeleteAdminIntegrityEvents(ids: number[]): Promise<{ message: string; deleted_count: number }> {
  const res = await adminApi.post('/integrity-events/bulk-delete/', { ids });
  return res.data;
}

// ─── SUPERUSER & ADMIN MANAGEMENT ──────────────────────────────────────────
export interface AdminStaffUser {
  id: number;
  email: string;
  username: string;
  name: string;
  role: string;
  status: string;
  is_staff: boolean;
  is_superuser: boolean;
  is_active: boolean;
  date_joined: string;
}

export async function getAdminUsers(): Promise<AdminStaffUser[]> {
  const res = await adminApi.get<AdminStaffUser[]>('/users/');
  return res.data;
}

export async function createAdminUser(data: {
  email: string;
  password: string;
  name?: string;
  is_superuser?: boolean;
}): Promise<{ id: number; email: string; username: string; message: string }> {
  const res = await adminApi.post('/users/', data);
  return res.data;
}

export async function toggleAdminUserStatus(userId: number): Promise<{ id: number; is_active: boolean; message: string }> {
  const res = await adminApi.post(`/users/${userId}/`);
  return res.data;
}

export async function deleteAdminUser(userId: number): Promise<{ message: string; id: number }> {
  const res = await adminApi.delete(`/users/${userId}/`);
  return res.data;
}

// ─── ASSESSMENT CANDIDATE ASSIGNMENT (PHASE 2.1) ───────────────────────────
export async function getAdminAssessmentCandidates(assessmentId: string): Promise<{
  assessment_id: string;
  assessment_title: string;
  eligible_candidates_count: number;
  candidates: {
    id: string;
    full_name: string;
    register_number: string;
    college: string;
    department: string;
    year_of_study: string;
    is_active: boolean;
  }[];
}> {
  const res = await adminApi.get(`/assessments/${assessmentId}/assign-candidates/`);
  return res.data;
}

export async function assignAdminAssessmentCandidates(
  assessmentId: string,
  candidateIds: string[]
): Promise<{
  message: string;
  assessment_id: string;
  eligible_candidates_count: number;
  assigned_candidate_ids: string[];
}> {
  const res = await adminApi.post(`/assessments/${assessmentId}/assign-candidates/`, {
    candidate_ids: candidateIds,
  });
  return res.data;
}

// ─── ATTEMPT RECOVERY & REASSIGNMENT (PHASE 2.1) ────────────────────────────
export async function grantAdminAttemptRecovery(
  attemptId: string,
  reason: string
): Promise<{
  message: string;
  attempt_id: string;
  admin_recovery_granted: boolean;
  recovery_count: number;
}> {
  const res = await adminApi.post(`/attempts/${attemptId}/grant-recovery/`, { reason });
  return res.data;
}

export async function reassignAdminCandidateAttempt(
  candidateId: string,
  reason: string,
  assessmentId?: string
): Promise<{
  message: string;
  attempt_id: string;
  candidate_id: string;
  state: string;
}> {
  const res = await adminApi.post(`/candidates/${candidateId}/reassign/`, {
    reason,
    assessment_id: assessmentId,
  });
  return res.data;
}

// ─── COLLEGE DIRECTORY IMPORT (PHASE 2.1) ──────────────────────────────────
export async function importAdminCollegeDirectory(
  file?: File,
  csvContent?: string
): Promise<{
  message: string;
  total_processed: number;
  created_count: number;
  updated_count: number;
  errors: string[];
}> {
  if (file) {
    const formData = new FormData();
    formData.append('file', file);
    const res = await adminApi.post('/colleges/import-directory/', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  } else {
    const res = await adminApi.post('/colleges/import-directory/', {
      csv_content: csvContent,
    });
    return res.data;
  }
}

// ─── SYSTEM CACHE CLEAR (PHASE 2.1 WORKSTREAM 10) ──────────────────────────
export async function clearAdminSystemCache(): Promise<{
  message: string;
  timestamp: string;
}> {
  const res = await adminApi.post('/system/clear-cache/');
  return res.data;
}

// ─── PHASE 2.2 DRIVE MANAGEMENT ───────────────────────────────────────────

export interface AdminDriveAssessment {
  id: number;
  drive: string;
  assessment: string;
  assessment_title: string;
  assessment_code: string;
  assessment_duration?: number;
  duration_minutes?: number;
  assessment_total_marks?: number;
  total_marks?: number;
  assessment_status?: string;
  assessment_is_open?: boolean;
  display_order: number;
  is_required: boolean;
  registration_enabled: boolean;
  created_at: string;
}

export interface AdminDriveRegistration {
  id: number;
  drive: string;
  candidate: string;
  candidate_name: string;
  candidate_register_number: string;
  candidate_email: string;
  candidate_college_name: string;
  registration_status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ATTENDED';
  registration_source: string;
  notes?: string;
  registered_at: string;
}

export interface AdminDriveInvitation {
  id: string;
  drive: string;
  access_code: string;
  label: string;
  expires_at: string | null;
  max_uses: number | null;
  usage_count: number;
  is_active: boolean;
  is_valid: boolean;
  created_at: string;
}

export interface AdminDrive {
  id: string;
  name: string;
  code: string;
  drive_code?: string;
  description: string;
  status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED' | 'CLOSED';
  visibility: 'PUBLIC' | 'INVITE_ONLY';
  start_date: string | null;
  end_date: string | null;
  registration_start: string | null;
  registration_end: string | null;
  assessments_count: number;
  registrations_count: number;
  colleges_count: number;
  created_at: string;
  updated_at: string;
}

export interface AdminDriveDetail extends AdminDrive {
  drive_assessments: AdminDriveAssessment[];
  eligible_colleges: { id: number; name: string; code: string }[];
  invitations: AdminDriveInvitation[];
}

export async function fetchAdminDrives(params?: { search?: string; status?: string }): Promise<AdminDrive[]> {
  const res = await adminApi.get('/drives/', { params });
  return res.data;
}

export async function createAdminDrive(payload: Partial<AdminDrive> & { eligible_college_ids?: number[] }): Promise<AdminDrive> {
  const res = await adminApi.post('/drives/', payload);
  return res.data;
}

export async function fetchAdminDriveDetail(id: string): Promise<AdminDriveDetail> {
  const res = await adminApi.get(`/drives/${id}/`);
  return res.data;
}

export async function updateAdminDrive(
  id: string,
  payload: Partial<AdminDrive> & { eligible_college_ids?: number[]; assessment_ids?: string[] }
): Promise<AdminDriveDetail> {
  const res = await adminApi.patch(`/drives/${id}/`, payload);
  return res.data;
}

export async function archiveAdminDrive(id: string): Promise<{ message: string; drive: AdminDrive }> {
  const res = await adminApi.delete(`/drives/${id}/`);
  return res.data;
}

export async function fetchAdminDriveAssessments(driveId: string): Promise<AdminDriveAssessment[]> {
  const res = await adminApi.get(`/drives/${driveId}/assessments/`);
  return res.data;
}

export async function addAdminDriveAssessment(
  driveId: string,
  payload: { assessment_id: string; display_order?: number; is_required?: boolean; registration_enabled?: boolean }
): Promise<AdminDriveAssessment> {
  const res = await adminApi.post(`/drives/${driveId}/assessments/`, payload);
  return res.data;
}

export async function removeAdminDriveAssessment(driveId: string, assessmentId: string): Promise<{ message: string }> {
  const res = await adminApi.delete(`/drives/${driveId}/assessments/`, { data: { assessment_id: assessmentId } });
  return res.data;
}

export async function regenerateAdminDriveCode(
  driveId: string
): Promise<{ success: boolean; message: string; drive_code: string; drive: AdminDriveDetail }> {
  const res = await adminApi.post(`/drives/${driveId}/regenerate-code/`);
  return res.data;
}

export async function reconcileDriveOrphans(
  action: 'reset_standalone' | 'attach_drive' = 'reset_standalone',
  driveId?: string
): Promise<{ success: boolean; message: string; reconciled_count: number }> {
  const res = await adminApi.post('/drives/reconcile-orphans/', { action, drive_id: driveId });
  return res.data;
}

export async function fetchAdminDriveRegistrations(
  driveId: string,
  params?: { status?: string; search?: string }
): Promise<AdminDriveRegistration[]> {
  const res = await adminApi.get(`/drives/${driveId}/registrations/`, { params });
  return res.data;
}

export async function updateAdminDriveRegistrationStatus(
  driveId: string,
  registrationId: number,
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ATTENDED',
  notes?: string
): Promise<AdminDriveRegistration> {
  const res = await adminApi.patch(`/drives/${driveId}/registrations/`, {
    registration_id: registrationId,
    status,
    notes,
  });
  return res.data;
}

export async function fetchAdminDriveInvitations(driveId: string): Promise<AdminDriveInvitation[]> {
  const res = await adminApi.get(`/drives/${driveId}/invitations/`);
  return res.data;
}

export async function createAdminDriveInvitation(
  driveId: string,
  payload: { access_code?: string; label?: string; expires_at?: string | null; max_uses?: number | null }
): Promise<AdminDriveInvitation> {
  const res = await adminApi.post(`/drives/${driveId}/invitations/`, payload);
  return res.data;
}

export async function revokeAdminDriveInvitation(driveId: string, invitationId: string): Promise<{ message: string }> {
  const res = await adminApi.delete(`/drives/${driveId}/invitations/`, { data: { invitation_id: invitationId } });
  return res.data;
}

export async function fetchAdminDriveEligibility(driveId: string): Promise<{
  drive_id: string;
  drive_name: string;
  has_restrictions: boolean;
  eligible_colleges_count: number;
  eligible_colleges: { id: number; name: string; code: string; location?: string }[];
  all_colleges: { id: number; name: string; code: string }[];
}> {
  const res = await adminApi.get(`/drives/${driveId}/eligibility/`);
  return res.data;
}

export async function updateAdminDriveEligibility(
  driveId: string,
  collegeIds: number[]
): Promise<{ message: string; eligible_colleges_count: number }> {
  const res = await adminApi.post(`/drives/${driveId}/eligibility/`, { college_ids: collegeIds });
  return res.data;
}

export interface AdminDriveAnalytics {
  drive_id: string;
  drive_name: string;
  drive_code: string;
  total_associated_assessments: number;
  total_registrations: number;
  total_unique_candidates: number;
  total_attempts: number;
  completed_attempts: number;
  in_progress_attempts: number;
  timed_out_attempts: number;
  flagged_attempts: number;
  average_score: number;
  completion_rate: number;
  assessments_breakdown: Array<{
    assessment_id: string;
    code: string;
    title: string;
    delivery_mode: string;
    status: string;
    is_required: boolean;
    total_candidates: number;
    total_attempts: number;
    completed_attempts: number;
    in_progress_attempts: number;
    timed_out_attempts: number;
    flagged_attempts: number;
    average_score: number;
  }>;
  college_participation: Array<{
    college_name: string;
    candidate_count: number;
  }>;
}

export async function fetchAdminDriveReports(driveId: string): Promise<AdminDriveAnalytics> {
  const res = await adminApi.get<AdminDriveAnalytics>(`/drives/${driveId}/analytics/`);
  return res.data;
}

export async function fetchAdminDriveAnalytics(driveId: string): Promise<AdminDriveAnalytics> {
  const res = await adminApi.get<AdminDriveAnalytics>(`/drives/${driveId}/analytics/`);
  return res.data;
}

// ─── PHASE 2.2 AUDIT UNDO & QUICK ACTIONS ───────────────────────────────────

export async function undoAdminAuditAction(logId: number): Promise<{
  message: string;
  log_id: number;
  reversed_action: string;
  status: string;
}> {
  const res = await adminApi.post(`/audit-logs/${logId}/undo/`);
  return res.data;
}

export async function reassessAdminStudentAccess(payload: {
  candidate_id?: string;
  register_number?: string;
  assessment_id?: string;
  action: 'RETRIEVE_ACCESS' | 'REASSIGN_NEW_ATTEMPT' | 'EXTRA_RECOVERY' | 'UNLOCK_FLAGGED';
  reason: string;
  extra_time_minutes?: number;
}): Promise<{
  message: string;
  action: string;
  grant_id?: number;
  attempt_id?: string;
  candidate_id?: string;
  state?: string;
  access_url?: string;
}> {
  const res = await adminApi.post('/candidates/reassess-access/', payload);
  return res.data;
}

export async function bulkAssignQuestionsToPool(payload: {
  question_ids: number[];
  pool_ids?: string[];
  new_pool_name?: string;
}): Promise<{
  message: string;
  assigned_count: number;
  pools_count: number;
  target_pools: { id: string; name: string }[];
}> {
  const res = await adminApi.post('/questions/bulk-assign-pool/', payload);
  return res.data;
}

export async function importOfficialTamilNaduColleges(): Promise<{
  message: string;
  total_records: number;
  created: number;
  updated: number;
}> {
  const res = await adminApi.post('/colleges/import-official/');
  return res.data;
}

export async function exportCandidateDataCsv(filters?: {
  college_id?: number | string;
  assessment_id?: string;
  drive_id?: string;
  state?: string;
}): Promise<Blob> {
  const res = await adminApi.get('/candidates/export-data-csv/', {
    params: filters,
    responseType: 'blob',
  });
  return res.data;
}



// --- CODING PLAYGROUND AUTHORING ---
export interface AdminProgrammingTestCase {
  id?: string;
  is_public: boolean;
  visibility_scope?: 'SAMPLE' | 'ADDITIONAL' | 'HIDDEN';
  comparison_mode?: 'INHERIT' | 'EXACT' | 'TRIMMED' | 'WHITESPACE_NORMALIZED';
  input_text: string;
  expected_output: string;
  marks_weightage: number;
  explanation?: string;
  order?: number;
}

export interface AdminProgrammingDetails {
  id?: string;
  question_id: number;
  prompt?: string;
  problem_statement: string;
  constraints: string;
  input_format: string;
  output_format: string;
  comparison_mode?: 'EXACT' | 'TRIMMED' | 'WHITESPACE_NORMALIZED';
  allowed_languages: string[];
  boilerplate_code: Record<string, string>;
  time_limit_seconds: number;
  memory_limit_mb: number;
  test_cases: AdminProgrammingTestCase[];
}

export async function fetchAdminQuestionCoding(questionId: number): Promise<AdminProgrammingDetails> {
  const res = await adminApi.get(`/questions/${questionId}/coding/`);
  return res.data;
}

export async function saveAdminQuestionCoding(questionId: number, data: Partial<AdminProgrammingDetails>): Promise<{ success: boolean; id: string }> {
  const res = await adminApi.post(`/questions/${questionId}/coding/`, data);
  return res.data;
}

export async function saveAdminProgrammingTestCase(questionId: number, data: AdminProgrammingTestCase): Promise<AdminProgrammingTestCase> {
  const res = await adminApi.post(`/questions/${questionId}/coding/test-cases/`, data);
  return res.data;
}

export async function deleteAdminProgrammingTestCase(questionId: number, testCaseId: string): Promise<{ success: boolean }> {
  const res = await adminApi.delete(`/questions/${questionId}/coding/test-cases/${testCaseId}/`);
  return res.data;
}

export interface CodingJsonImportResult {
  success?: boolean;
  preview_mode?: boolean;
  message?: string;
  detail?: string;
  imported_count?: number;
  updated_count?: number;
  skipped_count?: number;
  valid_count?: number;
  invalid_count?: number;
  duplicate_count?: number;
  total_questions?: number;
  target_pool?: string;
  detected_sections?: CSVSectionPreview[];
  unmatched_sections_count?: number;
  duplicate_section_variants?: Array<{ canonical_code: string; variants: string[] }>;
  requires_section_resolution?: boolean;
  available_sections?: Array<{ id: number; name: string; code: string; description?: string; order?: number }>;
  section_errors?: Record<string, string>;
  items?: Array<{
    index: number;
    title: string;
    section_type?: string;
    difficulty: string;
    marks: number;
    test_case_count: number;
    public_test_case_count: number;
    hidden_test_case_count: number;
    status: string;
    errors: string[];
  }>;
}

export const importCodingQuestionsJson = async (
  payload: any,
  options?: {
    preview?: boolean;
    poolId?: string;
    duplicatePolicy?: string;
    addToGlobalBank?: boolean;
    sectionMapping?: Record<string, SectionMappingRule>;
  }
): Promise<CodingJsonImportResult> => {
  const params: Record<string, string> = {};
  if (options?.preview) params.preview = 'true';
  if (options?.poolId) params.pool_id = options.poolId;
  if (options?.duplicatePolicy) params.duplicate_policy = options.duplicatePolicy;
  if (options?.addToGlobalBank !== undefined) {
    params.add_to_global_bank = options.addToGlobalBank ? 'true' : 'false';
  }
  let requestBody = payload;
  if (options?.sectionMapping && Object.keys(options.sectionMapping).length > 0) {
    if (Array.isArray(payload)) {
      requestBody = {
        questions: payload,
        section_mapping: options.sectionMapping,
      };
    } else if (payload && typeof payload === 'object') {
      requestBody = {
        ...payload,
        section_mapping: options.sectionMapping,
      };
    }
  }
  const res = await adminApi.post<CodingJsonImportResult>('/questions/import-coding-json/', requestBody, { params });
  return res.data;
};

export const fetchCodingQuestionsJsonTemplate = async (): Promise<any> => {
  const res = await adminApi.get('/questions/import-coding-json/');
  return res.data;
};

// ==============================================================================
// PHASE INFINITY EXTENSIONS: SEB, TEST RUN, CAMERA BYPASS, ADVANCED EXPORT
// ==============================================================================

export async function fetchCameraBypasses(assessmentId?: string): Promise<AdminCameraBypassItem[]> {
  const params: Record<string, string> = {};
  if (assessmentId) params.assessment_id = assessmentId;
  const res = await adminApi.get('/camera-bypasses/', { params });
  return res.data;
}

export async function grantCameraBypass(payload: { candidate_id: string; assessment_id: string; reason: string }): Promise<{ success: boolean; message: string; id: string }> {
  const res = await adminApi.post('/camera-bypasses/', payload);
  return res.data;
}

export async function startAdminTestRun(assessmentId: string): Promise<{ success: boolean; attempt_id: string; assessment_id: string; token: string; is_simulation: boolean; exam_url: string }> {
  const res = await adminApi.post(`/assessments/${assessmentId}/test-run/`);
  return res.data;
}

export async function downloadAdminAssessmentSebConfig(assessmentId: string, filename?: string): Promise<void> {
  const res = await adminApi.get(`/assessments/${assessmentId}/seb-config/`, { responseType: 'blob' });
  const blob = new Blob([res.data], { type: 'application/seb' });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `assessment_${assessmentId}.seb`;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}


export async function exportAdvancedStudentData(params?: {
  format?: 'xlsx' | 'csv';
  college_id?: number;
  drive_id?: string;
  assessment_id?: string;
  state?: string;
  search?: string;
  thresholds?: string;
  filename?: string;
}): Promise<void> {
  const { filename, ...queryParams } = params || {};
  const res = await adminApi.get('/candidates/export-advanced/', {
    params: queryParams,
    responseType: 'blob',
  });
  const ext = params?.format === 'csv' ? 'csv' : 'xlsx';
  const mimeType = ext === 'csv' ? 'text/csv;charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const blob = new Blob([res.data], { type: mimeType });
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || `csl_student_advanced_export_${new Date().toISOString().split('T')[0]}.${ext}`;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}

// =============================================================================
// CSL SENTINEL PROCTORING ADMIN APIS
// =============================================================================

export interface AdminProctoringSessionSummary {
  id: string;
  assessment_session_id: string;
  student_id: string;
  candidate_name: string;
  candidate_email: string;
  register_number: string;
  college_name: string;
  assessment_id: string;
  assessment_title: string;
  assessment_code: string;
  status: 'INITIALIZING' | 'ACTIVE' | 'SUSPENDED' | 'COMPLETED' | 'TERMINATED_VIOLATION';
  camera_status: 'PENDING' | 'INITIALIZING' | 'ACTIVE' | 'DISCONNECTED' | 'ERROR';
  face_calibration_status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'FAILED' | 'SKIPPED_BY_ADMIN';
  screen_share_status: 'PENDING' | 'INITIALIZING' | 'ACTIVE' | 'INTERRUPTED' | 'STOPPED';
  browser_monitoring_status: 'PENDING' | 'ACTIVE' | 'SUSPENDED';
  risk_score: number;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  review_status: 'PENDING' | 'CLEARED' | 'NEEDS_REVIEW' | 'CONFIRMED_VIOLATION';
  started_at: string | null;
  ended_at: string | null;
  events_count: number;
  evidences_count: number;
  latest_event: { event_type: string; severity: string; timestamp: string } | null;
  created_at: string;
  updated_at: string;
}

export interface AdminProctoringSessionDetail {
  id: string;
  assessment_session_id: string;
  student_id: string;
  candidate: {
    id: string;
    full_name: string;
    email: string;
    register_number: string;
    college_name: string;
    department: string;
  };
  assessment_id: string;
  assessment_details: {
    id: string;
    title: string;
    code: string;
    delivery_mode: string;
    duration_minutes: number;
  } | null;
  status: string;
  camera_status: string;
  face_calibration_status: string;
  screen_share_status: string;
  browser_monitoring_status: string;
  started_at: string | null;
  ended_at: string | null;
  risk_score: number;
  risk_level: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  risk_breakdown: Record<string, { count: number; weight: number; contribution: number }>;
  review_status: 'PENDING' | 'CLEARED' | 'NEEDS_REVIEW' | 'CONFIRMED_VIOLATION';
  review_notes: string;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  calibration: {
    id: string;
    baseline_orientation: any;
    calibration_results: any[];
    calibration_completed: boolean;
    calibrated_at: string | null;
  } | null;
  events: Array<{
    id: number;
    event_type: string;
    severity: string;
    timestamp: string;
    event_id: string;
    metadata: any;
    created_at: string;
  }>;
  evidences: Array<{
    id: string;
    evidence_type: string;
    storage_path: string;
    storage_type: string;
    captured_at: string;
    metadata: any;
    view_url: string;
    created_at: string;
  }>;
  created_at: string;
  updated_at: string;
}

export async function getAdminProctoringSessions(params?: {
  assessment_id?: string;
  status?: string;
  review_status?: string;
  risk_level?: string;
  flagged?: boolean;
  search?: string;
}): Promise<AdminProctoringSessionSummary[]> {
  const res = await adminApi.get<AdminProctoringSessionSummary[]>('/proctoring/sessions/', { params });
  return res.data;
}

export async function getAdminProctoringSessionsPaginated(params: {
  assessment_id?: string;
  status?: string;
  review_status?: string;
  risk_level?: string;
  flagged?: boolean;
  search?: string;
  page: number;
  page_size: number;
}): Promise<PaginatedResponse<AdminProctoringSessionSummary>> {
  const res = await adminApi.get<PaginatedResponse<AdminProctoringSessionSummary>>('/proctoring/sessions/', { params });
  return res.data;
}

export async function getAdminProctoringSessionDetail(sessionId: string): Promise<AdminProctoringSessionDetail> {
  const res = await adminApi.get<AdminProctoringSessionDetail>(`/proctoring/sessions/${sessionId}/`);
  return res.data;
}

export async function reviewAdminProctoringSession(
  sessionId: string,
  reviewStatus: 'CLEARED' | 'NEEDS_REVIEW' | 'CONFIRMED_VIOLATION',
  reviewNotes: string = ''
): Promise<{ success: boolean; session_id: string; review_status: string }> {
  const res = await adminApi.post(`/proctoring/sessions/${sessionId}/review/`, {
    review_status: reviewStatus,
    review_notes: reviewNotes,
  });
  return res.data;
}

export async function fetchAdminProctoringEvidenceBlob(evidenceId: string): Promise<Blob> {
  const res = await adminApi.get(`/proctoring/evidence/${evidenceId}/view/`, { responseType: 'blob' });
  return res.data;
}

export interface AdminProctoringIncidentItem {
  id: number;
  proctoring_session_id: string;
  attempt_id: string | null;
  attempt_state: string | null;
  candidate_id: string | null;
  candidate_name: string;
  candidate_email: string;
  register_number: string;
  assessment_id: string | null;
  assessment_title: string;
  assessment_code: string;
  event_type: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  timestamp: string;
  created_at: string;
  metadata: Record<string, any>;
  occurrence_count: number;
  auto_action_taken: string;
  auto_submitted_reason: string;
  review_status: 'PENDING' | 'ACKNOWLEDGED' | 'CLEARED' | 'CONFIRMED';
  reviewed_by_name: string | null;
  reviewed_at: string | null;
}

export async function getAdminProctoringIncidents(params?: {
  search?: string;
  assessment_id?: string;
  attempt_id?: string;
  event_type?: string;
  severity?: string;
  review_status?: string;
  auto_submitted_only?: boolean;
}): Promise<{ incidents: AdminProctoringIncidentItem[]; count: number }> {
  const res = await adminApi.get('/proctoring/incidents/', { params });
  return res.data;
}

export async function getAdminProctoringIncidentsPaginated(params: {
  search?: string;
  assessment_id?: string;
  attempt_id?: string;
  event_type?: string;
  severity?: string;
  review_status?: string;
  auto_submitted_only?: boolean;
  page: number;
  page_size: number;
}): Promise<PaginatedResponse<AdminProctoringIncidentItem> & { incidents?: AdminProctoringIncidentItem[] }> {
  const res = await adminApi.get('/proctoring/incidents/', { params });
  return res.data;
}

export async function reviewAdminProctoringIncident(
  eventId: number,
  reviewStatus: 'PENDING' | 'ACKNOWLEDGED' | 'CLEARED' | 'CONFIRMED'
): Promise<{ success: boolean; id: number; review_status: string }> {
  const res = await adminApi.post(`/proctoring/incidents/${eventId}/review/`, {
    review_status: reviewStatus,
  });
  return res.data;
}

