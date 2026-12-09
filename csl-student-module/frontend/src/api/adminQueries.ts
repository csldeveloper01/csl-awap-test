import { useEffect, useState } from 'react';
import { queryClient } from '../main';
import type {
  AdminAssessment,
  AdminAssessmentConfig,
  AdminAssessmentDetail,
  AdminAssessmentPoolSource,
  AdminCandidate,
  AdminCollege,
  AdminCollegeDetail,
  AdminDrive,
  AdminDriveDetail,
  AdminLiveAttempt,
  AdminQuestion,
  AdminQuestionPool,
  AdminSection,
  AdminStaffUser,
  AdminStats,
  AdminUser,
} from './admin';

/**
 * Hierarchical, stable React Query keys for the CSL Admin Portal.
 * All cache updates and invalidations target only the genuinely affected slice.
 */
export const adminKeys = {
  me: ['admin', 'me'] as const,
  stats: ['admin', 'stats'] as const,

  assessmentsRoot: ['admin', 'assessments'] as const,
  assessmentsList: (filters?: { search?: string; status?: string }) =>
    ['admin', 'assessments', 'list', { search: filters?.search || '', status: filters?.status || 'all' }] as const,
  assessmentDetail: (id: string) => ['admin', 'assessment', id] as const,
  assessmentPoolSources: (id: string) => ['admin', 'assessment', id, 'pool-sources'] as const,
  assessmentCandidates: (id: string) => ['admin', 'assessment', id, 'candidates'] as const,
  assessmentSectionQuestions: (assessmentId: string, sectionId: number) =>
    ['admin', 'assessment', assessmentId, 'section-questions', sectionId] as const,

  collegesRoot: ['admin', 'colleges'] as const,
  collegesList: (filters?: { search?: string; district?: string; is_active?: string }) =>
    [
      'admin',
      'colleges',
      'list',
      {
        search: filters?.search || '',
        district: filters?.district || '',
        is_active: filters?.is_active || 'all',
      },
    ] as const,
  collegeDetail: (id: number) => ['admin', 'college', id] as const,

  candidatesRoot: ['admin', 'candidates'] as const,
  candidatesList: (search = '', collegeId = '', page = 1, pageSize = 25, isActive = '') =>
    ['admin', 'candidates', { search, collegeId, page, pageSize, isActive }] as const,
  candidateDetail: (id: string) => ['admin', 'candidate', id] as const,

  sections: ['admin', 'sections'] as const,

  drivesRoot: ['admin', 'drives'] as const,
  driveDetail: (id: string) => ['admin', 'drive', id] as const,
  driveRegistrations: (id: string, statusFilter = 'ALL', search = '') =>
    ['admin', 'drive', id, 'registrations', statusFilter, search] as const,
  driveInvitations: (id: string) => ['admin', 'drive', id, 'invitations'] as const,
  driveReports: (id: string) => ['admin', 'drive', id, 'reports'] as const,

  questionPoolsRoot: ['admin', 'question-pools'] as const,
  questionPoolsList: (filters?: { q?: string; is_active?: boolean; question_type?: string }) =>
    ['admin', 'question-pools', 'list', filters || {}] as const,
  questionPoolDetail: (id: string) => ['admin', 'question-pool', id] as const,

  questionsRoot: ['admin', 'questions'] as const,
  questionsList: (filters: Record<string, unknown>) => ['admin', 'questions', 'list', filters] as const,

  config: ['admin', 'config'] as const,
  users: ['admin', 'users'] as const,
  liveAttemptsRoot: ['admin', 'live-attempts'] as const,
  liveAttemptsList: (filters: { state?: string; search?: string; coding_eval_status?: string; page?: number; pageSize?: number }) =>
    ['admin', 'live-attempts', 'list', filters] as const,
  resultsRoot: ['admin', 'results'] as const,
  resultsList: (filters: { search?: string; page?: number; pageSize?: number }) =>
    ['admin', 'results', 'list', filters] as const,
  integrityEventsRoot: ['admin', 'integrity-events'] as const,
  integrityEventsList: (filters: { eventType?: string; reviewFilter?: string; search?: string; page?: number; pageSize?: number }) =>
    ['admin', 'integrity-events', 'list', filters] as const,
  sentinelSessionsRoot: ['admin', 'sentinel', 'sessions'] as const,
  sentinelSessionsList: (filters: Record<string, unknown>) =>
    ['admin', 'sentinel', 'sessions', 'list', filters] as const,
  sentinelIncidentsRoot: ['admin', 'sentinel', 'incidents'] as const,
  sentinelIncidentsList: (filters: Record<string, unknown>) =>
    ['admin', 'sentinel', 'incidents', 'list', filters] as const,
  sentinelSessionDetail: (id: string) => ['admin', 'sentinel', 'session', id] as const,
};

export function useDebouncedValue<T>(value: T, delayMs = 250): T {
  const [debounced, setDebounced] = useState<T>(value);
  useEffect(() => {
    const tid = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(tid);
  }, [value, delayMs]);
  return debounced;
}

function mergeAssessmentFields(
  existing: AdminAssessment,
  patch: Partial<AdminAssessment> | AdminAssessmentDetail
): AdminAssessment {
  return {
    ...existing,
    ...patch,
  };
}

export function patchAssessmentInCaches(updated: AdminAssessment | AdminAssessmentDetail): void {
  queryClient.setQueryData<AdminAssessmentDetail>(adminKeys.assessmentDetail(updated.id), (prev) =>
    prev ? ({ ...prev, ...updated } as AdminAssessmentDetail) : (updated as AdminAssessmentDetail)
  );
  queryClient.setQueriesData<AdminAssessment[]>(
    { queryKey: adminKeys.assessmentsRoot },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      const idx = prev.findIndex((a) => a.id === updated.id);
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = mergeAssessmentFields(prev[idx], updated);
      return next;
    }
  );
}

export function prependAssessmentInCaches(created: AdminAssessmentDetail): void {
  queryClient.setQueryData(adminKeys.assessmentDetail(created.id), created);
  queryClient.setQueriesData<AdminAssessment[]>(
    { queryKey: adminKeys.assessmentsRoot },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      if (prev.some((a) => a.id === created.id)) return prev;
      return [created, ...prev];
    }
  );
  queryClient.setQueryData<AdminStats>(adminKeys.stats, (prev) =>
    prev ? { ...prev, assessments_count: (prev.assessments_count || 0) + 1 } : prev
  );
}

export function removeAssessmentsFromCaches(ids: string[]): void {
  const idSet = new Set(ids);
  for (const id of ids) {
    queryClient.removeQueries({ queryKey: adminKeys.assessmentDetail(id), exact: true });
    queryClient.removeQueries({ queryKey: ['admin', 'assessment', id], exact: false });
  }
  queryClient.setQueriesData<AdminAssessment[]>(
    { queryKey: adminKeys.assessmentsRoot },
    (prev) => (Array.isArray(prev) ? prev.filter((a) => !idSet.has(a.id)) : prev)
  );
}

export function patchDriveInCaches(updated: AdminDrive | AdminDriveDetail): void {
  queryClient.setQueryData<AdminDriveDetail>(adminKeys.driveDetail(updated.id), (prev) =>
    prev ? ({ ...prev, ...updated } as AdminDriveDetail) : (updated as AdminDriveDetail)
  );
  queryClient.setQueryData<AdminDrive[]>(adminKeys.drivesRoot, (prev) => {
    if (!Array.isArray(prev)) return prev;
    const idx = prev.findIndex((d) => d.id === updated.id);
    if (idx === -1) return prev;
    const next = [...prev];
    const detail = updated as Partial<AdminDriveDetail>;
    next[idx] = {
      ...prev[idx],
      ...updated,
      assessments_count: Array.isArray(detail.drive_assessments)
        ? detail.drive_assessments.length
        : updated.assessments_count ?? prev[idx].assessments_count,
    };
    return next;
  });
}

export function prependDriveInCaches(created: AdminDrive | AdminDriveDetail): void {
  queryClient.setQueryData(adminKeys.driveDetail(created.id), created);
  queryClient.setQueryData<AdminDrive[]>(adminKeys.drivesRoot, (prev) => {
    if (!Array.isArray(prev)) return prev;
    if (prev.some((d) => d.id === created.id)) return prev;
    return [created, ...prev];
  });
}

export function patchCollegeInCaches(updated: AdminCollege | AdminCollegeDetail): void {
  queryClient.setQueryData<AdminCollegeDetail>(adminKeys.collegeDetail(updated.id), (prev) =>
    prev ? ({ ...prev, ...updated } as AdminCollegeDetail) : (updated as AdminCollegeDetail)
  );
  queryClient.setQueriesData<AdminCollege[]>(
    { queryKey: adminKeys.collegesRoot },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      const idx = prev.findIndex((c) => c.id === updated.id);
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = { ...prev[idx], ...updated };
      return next;
    }
  );
}

export function prependCollegeInCaches(created: AdminCollege): void {
  queryClient.setQueriesData<AdminCollege[]>(
    { queryKey: adminKeys.collegesRoot },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      if (prev.some((c) => c.id === created.id)) return prev;
      return [created, ...prev];
    }
  );
}

export function removeCollegesFromCaches(ids: number[]): void {
  const idSet = new Set(ids);
  for (const id of ids) {
    queryClient.removeQueries({ queryKey: adminKeys.collegeDetail(id), exact: true });
  }
  queryClient.setQueriesData<AdminCollege[]>(
    { queryKey: adminKeys.collegesRoot },
    (prev) => (Array.isArray(prev) ? prev.filter((c) => !idSet.has(c.id)) : prev)
  );
}

export function patchCandidateInCaches(candidateId: string, patch: Partial<AdminCandidate>): void {
  queryClient.setQueriesData<AdminCandidate[] | { count: number; results: AdminCandidate[] }>(
    { queryKey: adminKeys.candidatesRoot },
    (prev) => {
      if (Array.isArray(prev)) {
        const idx = prev.findIndex((c) => c.id === candidateId);
        if (idx === -1) return prev;
        const next = [...prev];
        next[idx] = { ...prev[idx], ...patch };
        return next;
      }
      if (prev && typeof prev === 'object' && Array.isArray(prev.results)) {
        const idx = prev.results.findIndex((c) => c.id === candidateId);
        if (idx === -1) return prev;
        const nextResults = [...prev.results];
        nextResults[idx] = { ...prev.results[idx], ...patch };
        return { ...prev, results: nextResults };
      }
      return prev;
    }
  );
}

export function removeCandidatesFromCaches(ids: string[]): void {
  const idSet = new Set(ids);
  queryClient.setQueriesData<AdminCandidate[] | { count: number; results: AdminCandidate[] }>(
    { queryKey: adminKeys.candidatesRoot },
    (prev) => {
      if (Array.isArray(prev)) {
        return prev.filter((c) => !idSet.has(c.id));
      }
      if (prev && typeof prev === 'object' && Array.isArray(prev.results)) {
        const filtered = prev.results.filter((c) => !idSet.has(c.id));
        const removedCount = prev.results.length - filtered.length;
        return {
          ...prev,
          count: Math.max(0, (prev.count ?? filtered.length) - removedCount),
          results: filtered,
        };
      }
      return prev;
    }
  );
}

export function patchPoolInCaches(updated: AdminQuestionPool): void {
  queryClient.setQueryData(adminKeys.questionPoolDetail(updated.id), updated);
  queryClient.setQueriesData<AdminQuestionPool[]>(
    { queryKey: adminKeys.questionPoolsRoot },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      const idx = prev.findIndex((p) => p.id === updated.id);
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = { ...prev[idx], ...updated };
      return next;
    }
  );
}

export function prependPoolInCaches(created: AdminQuestionPool): void {
  queryClient.setQueryData(adminKeys.questionPoolDetail(created.id), created);
  queryClient.setQueriesData<AdminQuestionPool[]>(
    { queryKey: adminKeys.questionPoolsRoot },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      if (prev.some((p) => p.id === created.id)) return prev;
      return [created, ...prev];
    }
  );
}

export function removePoolFromCaches(id: string): void {
  queryClient.removeQueries({ queryKey: adminKeys.questionPoolDetail(id), exact: true });
  queryClient.setQueriesData<AdminQuestionPool[]>(
    { queryKey: adminKeys.questionPoolsRoot },
    (prev) => (Array.isArray(prev) ? prev.filter((p) => p.id !== id) : prev)
  );
}

export function patchQuestionInCaches(
  idOrQuestion: number | AdminQuestion,
  patch?: Partial<AdminQuestion>
): void {
  const id = typeof idOrQuestion === 'number' ? idOrQuestion : idOrQuestion.id;
  const fields: Partial<AdminQuestion> =
    typeof idOrQuestion === 'number' ? patch || {} : idOrQuestion;
  queryClient.setQueriesData<AdminQuestion[]>(
    { queryKey: adminKeys.questionsRoot },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      const idx = prev.findIndex((q) => q.id === id);
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = { ...prev[idx], ...fields };
      return next;
    }
  );
}

export function prependQuestionInCaches(created: AdminQuestion): void {
  queryClient.setQueriesData<AdminQuestion[]>(
    { queryKey: adminKeys.questionsRoot },
    (prev) => {
      if (!Array.isArray(prev)) return prev;
      if (prev.some((q) => q.id === created.id)) return prev;
      return [created, ...prev];
    }
  );
}

export function removeQuestionsFromCaches(ids: number[]): void {
  const idSet = new Set(ids);
  queryClient.setQueriesData<AdminQuestion[]>(
    { queryKey: adminKeys.questionsRoot },
    (prev) => (Array.isArray(prev) ? prev.filter((q) => !idSet.has(q.id)) : prev)
  );
}

export function prependSectionInCache(created: AdminSection): void {
  queryClient.setQueryData<AdminSection[]>(adminKeys.sections, (prev) => {
    if (!Array.isArray(prev)) return [created];
    if (prev.some((s) => s.id === created.id)) return prev;
    return [...prev, created];
  });
}

export function setConfigInCache(updated: AdminAssessmentConfig): void {
  queryClient.setQueryData(adminKeys.config, updated);
}

export function setAuthUserInCache(user: AdminUser | null): void {
  queryClient.setQueryData(adminKeys.me, user);
}

export type { AdminAssessmentPoolSource, AdminLiveAttempt, AdminStaffUser };
