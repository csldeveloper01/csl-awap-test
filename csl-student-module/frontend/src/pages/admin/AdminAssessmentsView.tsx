import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { queryClient } from '../../main';
import {
  adminKeys,
  patchAssessmentInCaches,
  prependAssessmentInCaches,
  prependDriveInCaches,
  prependSectionInCache,
  removeAssessmentsFromCaches,
  useDebouncedValue,
} from '../../api/adminQueries';
import { formatApiError } from '../../utils/errorFormatter';
import { OdometerCard } from '../../components/admin/OdometerCard';
import { ModalPortal } from '../../components/admin/ModalPortal';
import { CardGridSkeleton, TableSkeleton } from '../../components/admin/SkeletonLoaders';
import { useAdminTheme } from '../../utils/adminTheme';
import { AsyncButton, PageContainer, SectionHeader, StatusBadge, SearchToolbar, EmptyState, InformationPanel, useToast } from '../../components/ui';
import { PlusIcon, AssessmentsIcon } from '../../components/common/Icons';
import { generateCodeFromTitle } from '../../utils/codeGenerator';
import {
  toggleAssessmentSelection,
  toggleSelectAllAssessments,
  areAllVisibleAssessmentsSelected,
  areSomeVisibleAssessmentsSelected,
  getAssessmentLifecycleAction,
  getAssessmentQuestionCount,
  formatAssessmentScheduleLabel,
} from './assessmentSelection';
import {
  getAdminAssessments,
  getAdminAssessmentDetail,
  createAdminAssessment,
  updateAdminAssessment,
  deleteAdminAssessment,
  bulkDeleteAdminAssessments,
  prepareAdminAssessment,
  openAdminAssessment,
  closeAdminAssessment,
  archiveAdminAssessment,
  assignAdminAssessmentColleges,
  getAdminColleges,
  getAdminQuestions,
  removeAdminAssessmentQuestion,
  addAdminAssessmentQuestions,
  replaceAdminAssessmentQuestion,
  type AdminQuestion,
  type AdminAssessmentSectionAllocation,
  getAdminSections,
  createAdminSection,
  uploadAdminAssessmentPdf,
  fetchAdminAssessmentPdfBlob,
  getAdminAssessmentCandidates,
  assignAdminAssessmentCandidates,
  getAdminCandidates,
  getAdminQuestionPools,
  getAdminAssessmentPoolSources,
  linkAdminAssessmentPoolSource,
  unlinkAdminAssessmentPoolSource,
  getAdminAssessmentPoolMappings,
  saveAdminAssessmentPoolMappings,
  reconcileAdminAssessmentPoolMappings,
  startAdminTestRun,
  downloadAdminAssessmentSebConfig,
  type AdminAssessment,
  type AdminAssessmentDetail,
  type AdminCollege,
  type AdminSection,
  type AdminQuestionPool,
  type AdminAssessmentPoolSource,
  type AdminAssessmentPoolMappingsWorkspace,
  type AdminAssessmentPoolSectionMapping,
  fetchAdminDrives,
  createAdminDrive,
  archiveAdminDrive,
  type AdminDrive,
} from '../../api/admin';

interface AdminAssessmentsViewProps {
  onNavigateToQuestions?: (assessmentId?: string) => void;
  initialAssessmentId?: string;
  onClearAssessmentId?: () => void;
  initialCreateMode?: boolean;
  initialDriveId?: string;
}

interface AssessmentSectionDraft {
  section_id: number;
  name: string;
  code: string;
  question_count: number;
  marks_per_question: number;
}

export function AdminAssessmentsView({
  onNavigateToQuestions,
  initialAssessmentId,
  onClearAssessmentId,
  initialCreateMode,
  initialDriveId,
}: AdminAssessmentsViewProps) {
  const { tokens } = useAdminTheme();
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim(), 250);
  const [statusFilter, setStatusFilter] = useState<string>('all');

  const {
    data: assessments = [],
    isLoading: loading,
  } = useQuery<AdminAssessment[]>({
    queryKey: adminKeys.assessmentsList({ search: debouncedSearch, status: statusFilter }),
    queryFn: () =>
      getAdminAssessments({
        search: debouncedSearch || undefined,
        status: statusFilter === 'all' ? undefined : statusFilter,
      }),
    placeholderData: keepPreviousData,
    staleTime: 45_000,
  });

  const { data: colleges = [] } = useQuery<AdminCollege[]>({
    queryKey: adminKeys.collegesList({ is_active: 'true' }),
    queryFn: () => getAdminColleges({ is_active: 'true' }),
    staleTime: 60_000,
  });

  const { data: availableSections = [] } = useQuery<AdminSection[]>({
    queryKey: adminKeys.sections,
    queryFn: () => getAdminSections(),
    staleTime: 120_000,
  });

  // Full-Page 6-Step Assessment Creation Wizard State
  const [isCreatingWizard, setIsCreatingWizard] = useState(false);
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3 | 4 | 5 | 6>(1);
  const [createdAssessmentInfo, setCreatedAssessmentInfo] = useState<{ id: string; title: string; code: string; is_seb_required?: boolean } | null>(null);
  const [runningTestSimulation, setRunningTestSimulation] = useState<string | null>(null);
  const [isEditLocked, setIsEditLocked] = useState(false);

  // View Mode: Grid (3/2/1 Responsive) vs List
  const [viewLayout, setViewLayout] = useState<'GRID' | 'LIST'>('GRID');

  // Frontend-only Bulk Selection & Deletion State (completely decoupled from lifecycle status & Open navigation)
  const [selectedAssessmentIds, setSelectedAssessmentIds] = useState<string[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Modals state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showCloseModal, setShowCloseModal] = useState(false);

  // Inline Section Creation Modal
  const [showInlineSectionModal, setShowInlineSectionModal] = useState(false);
  const [inlineSectionForm, setInlineSectionForm] = useState({ name: '', code: '', description: '' });
  const [inlineSectionSaving, setInlineSectionSaving] = useState(false);
  const [inlineSectionError, setInlineSectionError] = useState('');
  const [inlineSectionTarget, setInlineSectionTarget] = useState<'create' | 'edit'>('create');

  // Selected assessment for actions
  const [selectedAssessment, setSelectedAssessment] = useState<AdminAssessment | null>(null);
  const [assessmentDetail, setAssessmentDetail] = useState<AdminAssessmentDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Drive hierarchy state (Phase 2.2.2) - cached via React Query
  const { data: availableDrives = [] } = useQuery<AdminDrive[]>({
    queryKey: adminKeys.drivesRoot,
    queryFn: () => fetchAdminDrives(),
    staleTime: 60_000,
  });
  const [driveFilter, setDriveFilter] = useState<'ALL' | 'STANDALONE' | 'DRIVE' | string>('ALL');
  const [createIsStandalone, setCreateIsStandalone] = useState(true);
  const [createSelectedDriveIds, setCreateSelectedDriveIds] = useState<string[]>([]);
  const [editSelectedDriveIds, setEditSelectedDriveIds] = useState<string[]>([]);
  const [editIsStandalone, setEditIsStandalone] = useState<boolean>(true);
  const [editEligibleCollegeIds, setEditEligibleCollegeIds] = useState<number[]>([]);

  // Inline Drive Creation Modal State (Phase 5)
  const [showInlineDriveModal, setShowInlineDriveModal] = useState(false);
  const [inlineDriveTarget, setInlineDriveTarget] = useState<'create' | 'edit'>('create');
  const [inlineDriveSaving, setInlineDriveSaving] = useState(false);
  const [inlineDriveError, setInlineDriveError] = useState('');
  const [inlineDriveUseCustomCode, setInlineDriveUseCustomCode] = useState(false);
  const [wizardCreatedDriveIds, setWizardCreatedDriveIds] = useState<string[]>([]);
  const [inlineDriveForm, setInlineDriveForm] = useState<{
    name: string;
    code: string;
    description: string;
    visibility: 'PUBLIC' | 'INVITE_ONLY';
    status: 'ACTIVE' | 'DRAFT';
    start_date: string;
    end_date: string;
    eligible_college_ids: number[];
  }>({
    name: '',
    code: '',
    description: '',
    visibility: 'PUBLIC',
    status: 'ACTIVE',
    start_date: '',
    end_date: '',
    eligible_college_ids: [],
  });

  // Close Assessment policy selection
  const [closePolicy, setClosePolicy] = useState<'ALLOW_FINISH' | 'STRICT_CUTOFF'>('ALLOW_FINISH');
  const [closing, setClosing] = useState(false);

  // Detail tab state
  const [detailTab, setDetailTab] = useState<'overview' | 'questions' | 'colleges' | 'candidates' | 'audit'>('overview');
    const [allCandidates, setAllCandidates] = useState<any[]>([]);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [savingCandidates, setSavingCandidates] = useState(false);
  const [candidateSearchQuery, setCandidateSearchQuery] = useState('');
  const [selectedCandidateIdsForAssign, setSelectedCandidateIdsForAssign] = useState<string[]>([]);
  const [selectedCollegeIdsForAssign, setSelectedCollegeIdsForAssign] = useState<number[]>([]);
  const [savingColleges, setSavingColleges] = useState(false);
  const [collegeAssignError, setCollegeAssignError] = useState<string | null>(null);
  const [collegeSearchQuery, setCollegeSearchQuery] = useState('');

  // Reusable Question Pools & Per-Assessment Section Mappings (Phase 6/7)
  const [poolSources, setPoolSources] = useState<AdminAssessmentPoolSource[]>([]);
  const [poolMappingsWorkspace, setPoolMappingsWorkspace] = useState<AdminAssessmentPoolMappingsWorkspace | null>(null);
  const [draftPoolMappings, setDraftPoolMappings] = useState<AdminAssessmentPoolSectionMapping[]>([]);
  const [savingPoolMappings, setSavingPoolMappings] = useState(false);
  const [poolMappingsNotice, setPoolMappingsNotice] = useState<{ text: string; type: 'success' | 'error' | 'warning' } | null>(null);
  const [wizardPoolMappings, setWizardPoolMappings] = useState<
    Record<string, { target_section_id: number; is_enabled: boolean; question_quota: string }>
  >({});
  const [linkPoolCustomMappings, setLinkPoolCustomMappings] = useState<
    Record<number, { target_section_id: number; is_enabled: boolean; question_quota: string }>
  >({});
  const { data: allQuestionPools = [] } = useQuery<AdminQuestionPool[]>({
    queryKey: adminKeys.questionPoolsList({}),
    queryFn: () => getAdminQuestionPools(),
    staleTime: 60_000,
  });
  const availableQuestionPools = useMemo(
    () => allQuestionPools.filter((p) => p.is_active !== false),
    [allQuestionPools]
  );
  const [loadingPoolSources, setLoadingPoolSources] = useState(false);
  const [showLinkPoolModal, setShowLinkPoolModal] = useState(false);
  const [linkPoolForm, setLinkPoolForm] = useState({
    pool_id: '',
    section_id: '',
    question_count: 5,
    randomize: true,
  });
  const [linkingPool, setLinkingPool] = useState(false);
  const [linkPoolError, setLinkPoolError] = useState('');

  // Dynamic Section Pool Questions Management State (Phase 2.1)
  const [expandedSectionId, setExpandedSectionId] = useState<number | null>(null);
  const [sectionQuestions, setSectionQuestions] = useState<Record<number, AdminQuestion[]>>({});
  const [loadingSectionQuestions, setLoadingSectionQuestions] = useState<Record<number, boolean>>({});
  const [previewQuestion, setPreviewQuestion] = useState<AdminQuestion | null>(null);

  // Add questions to section modal state
  const [showAddQuestionsModal, setShowAddQuestionsModal] = useState(false);
  const [targetSectionForAdd, setTargetSectionForAdd] = useState<AdminAssessmentSectionAllocation | null>(null);
  const [bankQuestionsForAdd, setBankQuestionsForAdd] = useState<AdminQuestion[]>([]);
  const [selectedBankQuestionIds, setSelectedBankQuestionIds] = useState<number[]>([]);
  const [loadingBankQuestions, setLoadingBankQuestions] = useState(false);
  const [addingBankQuestions, setAddingBankQuestions] = useState(false);

  // Replace question modal state
  const [showReplaceQuestionModal, setShowReplaceQuestionModal] = useState(false);
  const [replacingQuestion, setReplacingQuestion] = useState<AdminQuestion | null>(null);
  const [targetSectionForReplace, setTargetSectionForReplace] = useState<AdminAssessmentSectionAllocation | null>(null);
  const [replacementOptions, setReplacementOptions] = useState<AdminQuestion[]>([]);
  const [selectedReplacementId, setSelectedReplacementId] = useState<number | null>(null);
  const [replacingAction, setReplacingAction] = useState(false);

  // Dynamic Section Allocation states for Create & Edit
  const [createSections, setCreateSections] = useState<AssessmentSectionDraft[]>([]);
  const [editSections, setEditSections] = useState<AssessmentSectionDraft[]>([]);

  // Create Form State
  const [createForm, setCreateForm] = useState({
    code: '',
    title: '',
    description: '',
    duration_minutes: 60,
    max_attempts: 1,
    max_tab_switches_warning: 2,
    auto_submit_on_tab_limit: true,
    close_policy: 'ALLOW_FINISH' as 'ALLOW_FINISH' | 'STRICT_CUTOFF',
    eligible_college_ids: [] as number[],
    passing_cutoff_marks: '' as number | '',
    passing_percentage: '' as number | '',
    is_seb_required: false,
    selected_pool_ids: [] as string[],
  });
  const [createError, setCreateError] = useState('');
  const [createSubmitting, setCreateSubmitting] = useState(false);

  const handleTestRun = async (assessmentId: string) => {
    try {
      setRunningTestSimulation(assessmentId);
      const res = await startAdminTestRun(assessmentId);
      // Pass simulation token solely via URL query param to child simulation window so shared origin storage is not overwritten
      window.open(`/assessment/exam/${res.attempt_id}?simulation=true&token=${encodeURIComponent(res.token || '')}`, '_blank');
    } catch (err: any) {
      alert(formatApiError(err, 'Failed to launch isolated test run simulation.'));
    } finally {
      setRunningTestSimulation(null);
    }
  };

  // Edit Form State
  const [editForm, setEditForm] = useState({
    id: '',
    code: '',
    title: '',
    description: '',
    duration_minutes: 60,
    max_attempts: 1,
    max_tab_switches_warning: 2,
    auto_submit_on_tab_limit: true,
    close_policy: 'ALLOW_FINISH' as 'ALLOW_FINISH' | 'STRICT_CUTOFF',
  });
  const [editError, setEditError] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);

  // PDF Assessment Mode State
  const [createDeliveryMode, setCreateDeliveryMode] = useState<'MCQ' | 'CODING' | 'PDF_CODING'>('MCQ');
  const [createUseCustomCode, setCreateUseCustomCode] = useState(false);
  const [createPdfFile, setCreatePdfFile] = useState<File | null>(null);
  const [createPdfTotalMarks, setCreatePdfTotalMarks] = useState<number>(100);
  const [showWizardCancelModal, setShowWizardCancelModal] = useState<boolean>(false);

  const wizardFilteredPools = useMemo(() => {
    if (createDeliveryMode === 'CODING') {
      return availableQuestionPools.filter((p) => p.question_type === 'CODING');
    }
    if (createDeliveryMode === 'MCQ') {
      return availableQuestionPools.filter((p) => p.question_type === 'MCQ');
    }
    return availableQuestionPools;
  }, [availableQuestionPools, createDeliveryMode]);

  useEffect(() => {
    const allowedIds = new Set(wizardFilteredPools.map((p) => p.id));
    setCreateForm((prev) => {
      const filtered = prev.selected_pool_ids.filter((id) => allowedIds.has(id));
      if (filtered.length === prev.selected_pool_ids.length) return prev;
      return { ...prev, selected_pool_ids: filtered };
    });
  }, [wizardFilteredPools]);

  const [editDeliveryMode, setEditDeliveryMode] = useState<'MCQ' | 'CODING' | 'PDF_CODING'>('MCQ');
  const [editPdfFile, setEditPdfFile] = useState<File | null>(null);
  const [editPdfFilename, setEditPdfFilename] = useState<string | null>(null);
  const [editPdfTotalMarks, setEditPdfTotalMarks] = useState<number>(100);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const handleDownloadPdf = async (assessmentId: string, filename?: string) => {
    try {
      setDownloadingPdf(true);
      const blob = await fetchAdminAssessmentPdfBlob(assessmentId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || 'question_paper.pdf';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err: any) {
      alert(formatApiError(err, 'Failed to download question paper PDF.'));
    } finally {
      setDownloadingPdf(false);
    }
  };
  const { showToast } = useToast();
  const [pendingLifecycleId, setPendingLifecycleId] = useState<string | null>(null);
  const setActionMessage = (msg: { text: string; type: 'success' | 'error' } | null) => {
    if (!msg) return;
    showToast({
      type: msg.type,
      title: msg.type === 'success' ? 'Assessment Updated' : 'Action Failed',
      message: formatApiError(msg.text),
    });
  };

  useEffect(() => {
    if (searchParams.get('create') === 'true' || initialCreateMode) {
      const driveIdFromParam = searchParams.get('driveId') || initialDriveId;
      handleStartCreateWizard(driveIdFromParam || undefined);
    }
  }, [searchParams, initialCreateMode, initialDriveId]);

  const handleOpenDetail = async (
    assessmentOrId: AdminAssessment | string,
    initialTab: 'overview' | 'questions' | 'colleges' | 'candidates' | 'audit' = 'overview',
    forceRefresh = false
  ) => {
    const assessmentId = typeof assessmentOrId === 'string' ? assessmentOrId : assessmentOrId.id;
    if (!assessmentId) return;

    // Strict UUID format validation
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuidRegex.test(assessmentId)) {
      setDetailError(`Invalid assessment ID "${assessmentId}". A valid UUID is required.`);
      setSelectedAssessment(null);
      setAssessmentDetail(null);
      setShowDetailModal(true);
      return;
    }

    const summaryMatch =
      typeof assessmentOrId !== 'string'
        ? assessmentOrId
        : assessments.find((a) => a.id === assessmentId) || null;
    if (summaryMatch) {
      setSelectedAssessment(summaryMatch);
      setSelectedCollegeIdsForAssign(
        Array.isArray(summaryMatch.eligible_colleges) ? summaryMatch.eligible_colleges.map((c) => c.id) : []
      );
    }

    const cachedDetail = queryClient.getQueryData<AdminAssessmentDetail>(adminKeys.assessmentDetail(assessmentId));
    const cachedPools = queryClient.getQueryData<AdminAssessmentPoolSource[]>(adminKeys.assessmentPoolSources(assessmentId));
    if (cachedDetail) {
      setAssessmentDetail(cachedDetail);
      setSelectedAssessment(cachedDetail);
      if (Array.isArray(cachedDetail.eligible_colleges)) {
        setSelectedCollegeIdsForAssign(cachedDetail.eligible_colleges.map((c) => c.id));
      }
    }
    if (cachedPools) {
      setPoolSources(cachedPools);
    }

    setDetailTab(initialTab);
    setCollegeAssignError(null);
    setCollegeSearchQuery('');
    setShowDetailModal(true);
    setDetailError(null);
    if (!cachedDetail || forceRefresh) {
      setLoadingDetail(true);
    }

    try {
      const [detail, poolsData, mappingsWs] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: adminKeys.assessmentDetail(assessmentId),
          queryFn: () => getAdminAssessmentDetail(assessmentId),
          staleTime: forceRefresh ? 0 : 45_000,
        }),
        queryClient.fetchQuery({
          queryKey: adminKeys.assessmentPoolSources(assessmentId),
          queryFn: () => getAdminAssessmentPoolSources(assessmentId),
          staleTime: forceRefresh ? 0 : 45_000,
        }),
        getAdminAssessmentPoolMappings(assessmentId).catch(() => null),
      ]);
      setAssessmentDetail(detail);
      setSelectedAssessment(detail);
      setPoolSources(poolsData);
      if (mappingsWs) {
        setPoolMappingsWorkspace(mappingsWs);
        setDraftPoolMappings(mappingsWs.mappings || []);
      } else {
        setPoolMappingsWorkspace(null);
        setDraftPoolMappings([]);
      }
      const colIds = Array.isArray(detail.eligible_colleges)
        ? detail.eligible_colleges.map((c) => c.id)
        : [];
      setSelectedCollegeIdsForAssign(colIds);
      if (initialTab === 'candidates') {
        void fetchCandidatesForAssessment(assessmentId);
      }
    } catch (err: any) {
      console.error('Failed to fetch assessment detail:', err);
      const status = err?.response?.status;
      if (status === 404) {
        setDetailError('Assessment not found. It may have been archived or deleted.');
      } else if (status === 401 || status === 403) {
        setDetailError('Access denied: Administrator permissions required.');
      } else {
        setDetailError(
          formatApiError(err, 'Failed to load assessment details from server. Please check your connection and retry.')
        );
      }
    } finally {
      setLoadingDetail(false);
    }
  };

  // Auto-open assessment detail if initialAssessmentId was provided via route/query
  useEffect(() => {
    if (initialAssessmentId) {
      handleOpenDetail(initialAssessmentId);
    }
  }, [initialAssessmentId]);

  const handleCloseDetail = () => {
    setShowDetailModal(false);
    setSelectedAssessment(null);
    setAssessmentDetail(null);
    setDetailError(null);
    setCollegeAssignError(null);
    setCollegeSearchQuery('');
    if (onClearAssessmentId) {
      onClearAssessmentId();
    }
  };

  const handlePrepare = async (assessment: AdminAssessment) => {
    if (pendingLifecycleId === assessment.id) return;
    setPendingLifecycleId(assessment.id);
    try {
      const res = await prepareAdminAssessment(assessment.id);
      setActionMessage({ text: res.message, type: 'success' });
      const nextStatus = (res.status || 'READY') as AdminAssessment['status'];
      patchAssessmentInCaches({ id: assessment.id, status: nextStatus } as AdminAssessment);
      if (assessmentDetail && assessmentDetail.id === assessment.id) {
        setAssessmentDetail((prev) => (prev ? { ...prev, status: nextStatus } : prev));
        setSelectedAssessment((prev) => (prev ? { ...prev, status: nextStatus } : prev));
      }
    } catch (err: any) {
      setActionMessage({ text: formatApiError(err, 'Failed to prepare assessment.'), type: 'error' });
    } finally {
      setPendingLifecycleId(null);
    }
  };

  const handleOpen = async (assessment: AdminAssessment) => {
    if (pendingLifecycleId === assessment.id) return;
    setPendingLifecycleId(assessment.id);
    try {
      const res = await openAdminAssessment(assessment.id);
      setActionMessage({ text: res.message, type: 'success' });
      const patch = {
        id: assessment.id,
        status: res.status || 'OPEN',
        is_open: true,
        opened_at: res.opened_at,
      } as Partial<AdminAssessment>;
      patchAssessmentInCaches(patch as AdminAssessment);
      if (assessmentDetail && assessmentDetail.id === assessment.id) {
        setAssessmentDetail((prev) => (prev ? { ...prev, ...patch } : prev));
        setSelectedAssessment((prev) => (prev ? { ...prev, ...patch } : prev));
      }
    } catch (err: any) {
      setActionMessage({ text: formatApiError(err, 'Failed to open assessment.'), type: 'error' });
    } finally {
      setPendingLifecycleId(null);
    }
  };

  const handleOpenCloseModal = (assessment: AdminAssessment) => {
    setSelectedAssessment(assessment);
    setClosePolicy(assessment.close_policy || 'ALLOW_FINISH');
    setShowCloseModal(true);
  };

  const handleConfirmClose = async () => {
    if (!selectedAssessment) return;
    setClosing(true);
    setActionMessage(null);
    try {
      const res = await closeAdminAssessment(selectedAssessment.id, closePolicy);
      setActionMessage({ text: res.message, type: 'success' });
      setShowCloseModal(false);
      const patch = {
        id: selectedAssessment.id,
        status: res.status || 'CLOSED',
        is_open: false,
        closed_at: res.closed_at,
        close_policy: res.close_policy,
      } as Partial<AdminAssessment>;
      patchAssessmentInCaches(patch as AdminAssessment);
      if (assessmentDetail && assessmentDetail.id === selectedAssessment.id) {
        setAssessmentDetail((prev) => (prev ? { ...prev, ...patch } : prev));
      }
      setSelectedAssessment((prev) => (prev ? { ...prev, ...patch } : prev));
    } catch (err: any) {
      setActionMessage({ text: formatApiError(err, 'Failed to close assessment.'), type: 'error' });
    } finally {
      setClosing(false);
    }
  };

  const handleDeleteAssessment = async (assessment: AdminAssessment) => {
    const confirmed = window.confirm(
      `Are you sure you want to permanently delete '${assessment.title}' (${assessment.code})?\n\nThis action cannot be undone.`
    );
    if (!confirmed) return;

    setActionMessage(null);
    try {
      const res = await deleteAdminAssessment(assessment.id);
      setActionMessage({ text: res.message, type: 'success' });
      removeAssessmentsFromCaches([assessment.id]);
      setSelectedAssessmentIds((prev) => prev.filter((id) => id !== assessment.id));
      if (selectedAssessment?.id === assessment.id) {
        setShowDetailModal(false);
        setSelectedAssessment(null);
      }
    } catch (err: any) {
      const msg = formatApiError(err, 'Failed to delete assessment.');
      setActionMessage({ text: msg, type: 'error' });
      alert(`Delete Error: ${msg}`);
    }
  };

  const handleToggleSelectAllAssessments = () => {
    setSelectedAssessmentIds((prev) => toggleSelectAllAssessments(displayedAssessments, prev));
  };

  const handleToggleSelectAssessment = (id: string) => {
    setSelectedAssessmentIds((prev) => toggleAssessmentSelection(prev, id));
  };

  const handleBulkDeleteAssessments = async () => {
    if (selectedAssessmentIds.length === 0) return;
    const confirmed = window.confirm(
      `Are you sure you want to delete ${selectedAssessmentIds.length} selected assessment(s)?\n\nAssessments with existing candidate attempts will be safely archived instead of permanently deleted to protect candidate records.`
    );
    if (!confirmed) return;

    try {
      setBulkDeleting(true);
      const res = await bulkDeleteAdminAssessments(selectedAssessmentIds);
      setActionMessage({ text: res.message, type: 'success' });
      setSelectedAssessmentIds([]);
      if (Array.isArray(res.deleted_ids) && res.deleted_ids.length > 0) {
        removeAssessmentsFromCaches(res.deleted_ids);
      }
      if (res.archived_count > 0 || !res.deleted_ids) {
        void queryClient.invalidateQueries({ queryKey: adminKeys.assessmentsRoot });
      }
    } catch (err: any) {
      const msg = formatApiError(err, 'Failed to delete assessments.');
      setActionMessage({ text: msg, type: 'error' });
      alert(`Delete Error: ${msg}`);
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleArchive = async (assessment: AdminAssessment) => {
    if (pendingLifecycleId === assessment.id) return;
    if (!window.confirm(`Archive assessment "${assessment.title}"?`)) return;
    setPendingLifecycleId(assessment.id);
    try {
      const res = await archiveAdminAssessment(assessment.id);
      setActionMessage({ text: res.message, type: 'success' });
      patchAssessmentInCaches({ id: assessment.id, status: res.status || 'ARCHIVED', is_open: false } as AdminAssessment);
    } catch (err: any) {
      setActionMessage({ text: formatApiError(err, 'Failed to archive assessment.'), type: 'error' });
    } finally {
      setPendingLifecycleId(null);
    }
  };

  const fetchCandidatesForAssessment = async (assessmentId: string, force = false) => {
    try {
      setLoadingCandidates(true);
      const [assignedRes, candidatesRes] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: adminKeys.assessmentCandidates(assessmentId),
          queryFn: () => getAdminAssessmentCandidates(assessmentId),
          staleTime: force ? 0 : 45_000,
        }),
        queryClient.fetchQuery({
          queryKey: adminKeys.candidatesList('', ''),
          queryFn: () => getAdminCandidates(),
          staleTime: force ? 0 : 45_000,
        }),
      ]);
      setSelectedCandidateIdsForAssign((assignedRes.candidates || []).map((c: any) => c.id));
      setAllCandidates(candidatesRes || []);
    } catch (err) {
      console.error('Failed to load candidate assignments:', err);
    } finally {
      setLoadingCandidates(false);
    }
  };

  const handleSaveCandidates = async () => {
    if (!assessmentDetail) return;
    setSavingCandidates(true);
    try {
      const res = await assignAdminAssessmentCandidates(assessmentDetail.id, selectedCandidateIdsForAssign);
      setActionMessage({ text: res.message || 'Direct candidate eligibility updated successfully.', type: 'success' });
      await fetchCandidatesForAssessment(assessmentDetail.id, true);
    } catch (err: any) {
      setActionMessage({ text: formatApiError(err, 'Failed to update candidate assignments.'), type: 'error' });
    } finally {
      setSavingCandidates(false);
    }
  };

  const handleSaveColleges = async () => {
    if (!assessmentDetail) return;
    setSavingColleges(true);
    setCollegeAssignError(null);
    try {
      const res = await assignAdminAssessmentColleges(assessmentDetail.id, selectedCollegeIdsForAssign);
      setActionMessage({ text: res.message || 'College assignments saved successfully.', type: 'success' });
      const freshDetail =
        res.assessment ||
        (await queryClient.fetchQuery({
          queryKey: adminKeys.assessmentDetail(assessmentDetail.id),
          queryFn: () => getAdminAssessmentDetail(assessmentDetail.id),
          staleTime: 0,
        }));
      if (freshDetail) {
        setAssessmentDetail(freshDetail);
        setSelectedAssessment(freshDetail);
        patchAssessmentInCaches(freshDetail);
      }
      const updatedColleges = res.eligible_colleges || freshDetail?.eligible_colleges || [];
      setSelectedCollegeIdsForAssign(updatedColleges.map((c) => c.id));
    } catch (err: any) {
      const errFormatted = formatApiError(err, 'Failed to assign colleges.');
      setCollegeAssignError(errFormatted);
      setActionMessage({ text: errFormatted, type: 'error' });
    } finally {
      setSavingColleges(false);
    }
  };

  // Reusable Question Pools Handlers (Phase 2.1 & Phase 6/7 Mappings)
  const fetchPoolSourcesForAssessment = async (assessmentId: string, force = false) => {
    try {
      setLoadingPoolSources(true);
      setPoolMappingsNotice(null);
      const [sourcesData, workspaceData] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: adminKeys.assessmentPoolSources(assessmentId),
          queryFn: () => getAdminAssessmentPoolSources(assessmentId),
          staleTime: force ? 0 : 45_000,
        }),
        getAdminAssessmentPoolMappings(assessmentId).catch(() => null),
      ]);
      setPoolSources(sourcesData);
      if (workspaceData) {
        setPoolMappingsWorkspace(workspaceData);
        setDraftPoolMappings(workspaceData.mappings || []);
      }
    } catch {
      // ignore
    } finally {
      setLoadingPoolSources(false);
    }
  };

  const handleOpenLinkPool = () => {
    const firstPool = availableQuestionPools[0];
    const initialMap: Record<number, { target_section_id: number; is_enabled: boolean; question_quota: string }> = {};
    if (firstPool?.section_breakdown) {
      firstPool.section_breakdown.forEach((sb) => {
        const matchedExisting = (assessmentDetail?.sections || []).find(
          (s) => s.section_id === sb.section_id || s.section_code?.toUpperCase() === sb.section_code.toUpperCase()
        );
        initialMap[sb.section_id] = {
          target_section_id: matchedExisting ? matchedExisting.section_id : sb.section_id,
          is_enabled: true,
          question_quota: '',
        };
      });
    }
    setLinkPoolCustomMappings(initialMap);
    setLinkPoolForm({
      pool_id: firstPool?.id || '',
      section_id: '',
      question_count: 5,
      randomize: true,
    });
    setLinkPoolError('');
    setShowLinkPoolModal(true);
  };

  const handleLinkPoolSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assessmentDetail || !linkPoolForm.pool_id) return;
    try {
      setLinkingPool(true);
      setLinkPoolError('');
      const selectedPoolObj = availableQuestionPools.find((p) => p.id === linkPoolForm.pool_id);
      const customMappingsPayload =
        !linkPoolForm.section_id && selectedPoolObj?.section_breakdown
          ? selectedPoolObj.section_breakdown.map((sb) => {
              const entry = linkPoolCustomMappings[sb.section_id];
              return {
                source_section_id: sb.section_id,
                target_section_id: entry?.target_section_id || sb.section_id,
                is_enabled: entry ? entry.is_enabled : true,
                question_quota: entry?.question_quota ? Number(entry.question_quota) : null,
              };
            })
          : undefined;

      await linkAdminAssessmentPoolSource(assessmentDetail.id, {
        pool_id: linkPoolForm.pool_id,
        section_id: linkPoolForm.section_id ? Number(linkPoolForm.section_id) : undefined,
        question_count: Number(linkPoolForm.question_count) || 1,
        randomize: linkPoolForm.randomize,
        mappings: customMappingsPayload,
      });
      setShowLinkPoolModal(false);
      const [_, freshDetail] = await Promise.all([
        fetchPoolSourcesForAssessment(assessmentDetail.id, true),
        queryClient.fetchQuery({
          queryKey: adminKeys.assessmentDetail(assessmentDetail.id),
          queryFn: () => getAdminAssessmentDetail(assessmentDetail.id),
          staleTime: 0,
        }),
      ]);
      setAssessmentDetail(freshDetail);
      setSelectedAssessment(freshDetail);
      patchAssessmentInCaches(freshDetail);
    } catch (err: unknown) {
      setLinkPoolError(formatApiError(err, 'Failed to link question pool.'));
    } finally {
      setLinkingPool(false);
    }
  };

  const handleSavePoolSectionMappings = async () => {
    if (!assessmentDetail) return;
    try {
      setSavingPoolMappings(true);
      setPoolMappingsNotice(null);
      const res = await saveAdminAssessmentPoolMappings(assessmentDetail.id, {
        mappings: draftPoolMappings.map((m) => ({
          id: m.id,
          pool_source_id: m.pool_source_id,
          source_section_id: m.source_section_id,
          target_section_id: m.target_section_id,
          is_enabled: m.is_enabled,
          question_quota: m.question_quota ?? null,
        })),
      });
      setPoolMappingsWorkspace(res);
      setDraftPoolMappings(res.mappings || []);
      const freshDetail = await queryClient.fetchQuery({
        queryKey: adminKeys.assessmentDetail(assessmentDetail.id),
        queryFn: () => getAdminAssessmentDetail(assessmentDetail.id),
        staleTime: 0,
      });
      setAssessmentDetail(freshDetail);
      setSelectedAssessment(freshDetail);
      patchAssessmentInCaches(freshDetail);
      setPoolMappingsNotice({ text: 'Section mappings saved and post-mapping availability updated.', type: 'success' });
    } catch (err: unknown) {
      setPoolMappingsNotice({ text: formatApiError(err, 'Failed to save section mappings.'), type: 'error' });
    } finally {
      setSavingPoolMappings(false);
    }
  };

  const handleReconcilePoolMappings = async (confirmDestructive: boolean) => {
    if (!assessmentDetail) return;
    try {
      setSavingPoolMappings(true);
      setPoolMappingsNotice(null);
      const res = await reconcileAdminAssessmentPoolMappings(assessmentDetail.id, confirmDestructive);
      setPoolMappingsWorkspace(res);
      setDraftPoolMappings(res.mappings || []);
      const freshDetail = await queryClient.fetchQuery({
        queryKey: adminKeys.assessmentDetail(assessmentDetail.id),
        queryFn: () => getAdminAssessmentDetail(assessmentDetail.id),
        staleTime: 0,
      });
      setAssessmentDetail(freshDetail);
      setSelectedAssessment(freshDetail);
      patchAssessmentInCaches(freshDetail);
      setPoolMappingsNotice({ text: 'Linked pool changes reconciled safely without altering historical attempts.', type: 'success' });
    } catch (err: any) {
      if (err?.response?.status === 409 && err?.response?.data?.reconciliation) {
        setPoolMappingsNotice({
          text: err.response.data.detail || 'Confirm destructive reconciliation to update removed source groups.',
          type: 'warning',
        });
      } else {
        setPoolMappingsNotice({ text: formatApiError(err, 'Failed to reconcile pool changes.'), type: 'error' });
      }
    } finally {
      setSavingPoolMappings(false);
    }
  };

  const handleUnlinkPool = async (sourceId: number) => {
    if (!assessmentDetail) return;
    if (!window.confirm('Unlink this question pool from the assessment?')) return;
    try {
      await unlinkAdminAssessmentPoolSource(assessmentDetail.id, sourceId);
      const [_, freshDetail] = await Promise.all([
        fetchPoolSourcesForAssessment(assessmentDetail.id, true),
        queryClient.fetchQuery({
          queryKey: adminKeys.assessmentDetail(assessmentDetail.id),
          queryFn: () => getAdminAssessmentDetail(assessmentDetail.id),
          staleTime: 0,
        }),
      ]);
      setAssessmentDetail(freshDetail);
      setSelectedAssessment(freshDetail);
      patchAssessmentInCaches(freshDetail);
    } catch (err: unknown) {
      alert(formatApiError(err, 'Failed to unlink question pool.'));
    }
  };

  // Section Pool Questions Handlers
  const handleToggleExpandSection = async (sec: AdminAssessmentSectionAllocation) => {
    if (expandedSectionId === sec.section_id) {
      setExpandedSectionId(null);
      return;
    }
    setExpandedSectionId(sec.section_id);
    if (!sectionQuestions[sec.section_id] && assessmentDetail) {
      setLoadingSectionQuestions((prev) => ({ ...prev, [sec.section_id]: true }));
      try {
        const qs = await getAdminQuestions({ assessment_id: assessmentDetail.id, section_id: sec.section_id });
        setSectionQuestions((prev) => ({ ...prev, [sec.section_id]: qs }));
      } catch (err) {
        console.error('Failed to load section questions:', err);
      } finally {
        setLoadingSectionQuestions((prev) => ({ ...prev, [sec.section_id]: false }));
      }
    }
  };

  const handleRemoveQuestionFromSection = async (sec: AdminAssessmentSectionAllocation, questionId: number) => {
    if (!assessmentDetail) return;
    if (!window.confirm(`Remove question #${questionId} from this assessment pool?\n\nThe question will remain safely in the Question Bank.`)) return;
    try {
      await removeAdminAssessmentQuestion(assessmentDetail.id, questionId);
      const [freshDetail, qs] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: adminKeys.assessmentDetail(assessmentDetail.id),
          queryFn: () => getAdminAssessmentDetail(assessmentDetail.id),
          staleTime: 0,
        }),
        getAdminQuestions({ assessment_id: assessmentDetail.id, section_id: sec.section_id }),
      ]);
      setAssessmentDetail(freshDetail);
      setSelectedAssessment(freshDetail);
      patchAssessmentInCaches(freshDetail);
      setSectionQuestions((prev) => ({ ...prev, [sec.section_id]: qs }));
    } catch (err: any) {
      alert(formatApiError(err, 'Failed to remove question from assessment pool.'));
    }
  };

  const handleOpenAddQuestions = async (sec: AdminAssessmentSectionAllocation) => {
    if (!assessmentDetail) return;
    setTargetSectionForAdd(sec);
    setSelectedBankQuestionIds([]);
    setShowAddQuestionsModal(true);
    setLoadingBankQuestions(true);
    try {
      const allSecQuestions = await getAdminQuestions({ section_id: sec.section_id, is_active: 'true' });
      const currentAssignedIds = (sectionQuestions[sec.section_id] || []).map((q) => q.id);
      const available = allSecQuestions.filter((q) => !currentAssignedIds.includes(q.id));
      setBankQuestionsForAdd(available);
    } catch (err) {
      console.error('Failed to load bank questions for add:', err);
    } finally {
      setLoadingBankQuestions(false);
    }
  };

  const handleAddQuestionsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assessmentDetail || !targetSectionForAdd || selectedBankQuestionIds.length === 0) return;
    setAddingBankQuestions(true);
    try {
      await addAdminAssessmentQuestions(assessmentDetail.id, selectedBankQuestionIds);
      const [freshDetail, qs] = await Promise.all([
        queryClient.fetchQuery({
          queryKey: adminKeys.assessmentDetail(assessmentDetail.id),
          queryFn: () => getAdminAssessmentDetail(assessmentDetail.id),
          staleTime: 0,
        }),
        getAdminQuestions({ assessment_id: assessmentDetail.id, section_id: targetSectionForAdd.section_id }),
      ]);
      setAssessmentDetail(freshDetail);
      setSelectedAssessment(freshDetail);
      patchAssessmentInCaches(freshDetail);
      setSectionQuestions((prev) => ({ ...prev, [targetSectionForAdd.section_id]: qs }));
      setShowAddQuestionsModal(false);
      setTargetSectionForAdd(null);
    } catch (err: any) {
      alert(formatApiError(err, 'Failed to add questions to pool.'));
    } finally {
      setAddingBankQuestions(false);
    }
  };

  const handleOpenReplaceQuestion = async (sec: AdminAssessmentSectionAllocation, q: AdminQuestion) => {
    if (!assessmentDetail) return;
    setTargetSectionForReplace(sec);
    setReplacingQuestion(q);
    setSelectedReplacementId(null);
    setShowReplaceQuestionModal(true);
    try {
      const allSecQuestions = await getAdminQuestions({ section_id: sec.section_id, is_active: 'true' });
      const currentAssignedIds = (sectionQuestions[sec.section_id] || []).map((item) => item.id);
      const available = allSecQuestions.filter((item) => !currentAssignedIds.includes(item.id) && item.id !== q.id);
      setReplacementOptions(available);
    } catch (err) {
      console.error('Failed to load replacement options:', err);
    }
  };

  const handleReplaceQuestionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assessmentDetail || !replacingQuestion || !selectedReplacementId) return;
    setReplacingAction(true);
    try {
      await replaceAdminAssessmentQuestion(assessmentDetail.id, replacingQuestion.id, selectedReplacementId);
      const freshDetail = await queryClient.fetchQuery({
        queryKey: adminKeys.assessmentDetail(assessmentDetail.id),
        queryFn: () => getAdminAssessmentDetail(assessmentDetail.id),
        staleTime: 0,
      });
      setAssessmentDetail(freshDetail);
      setSelectedAssessment(freshDetail);
      patchAssessmentInCaches(freshDetail);
      if (targetSectionForReplace) {
        const qs = await getAdminQuestions({ assessment_id: assessmentDetail.id, section_id: targetSectionForReplace.section_id });
        setSectionQuestions((prev) => ({ ...prev, [targetSectionForReplace.section_id]: qs }));
      }
      setShowReplaceQuestionModal(false);
      setReplacingQuestion(null);
    } catch (err: any) {
      alert(formatApiError(err, 'Failed to replace question.'));
    } finally {
      setReplacingAction(false);
    }
  };

  // Section Allocation Helpers
  const handleStartCreateWizard = (preselectedDriveId?: string) => {
    setCreateError('');
    setCreateDeliveryMode('MCQ');
    setCreatePdfFile(null);
    setCreatePdfTotalMarks(100);
    setShowWizardCancelModal(false);
    setCreateForm({
      code: '',
      title: '',
      description: '',
      duration_minutes: 60,
      max_attempts: 1,
      max_tab_switches_warning: 2,
      auto_submit_on_tab_limit: true,
      close_policy: 'ALLOW_FINISH',
      eligible_college_ids: [],
      passing_cutoff_marks: '',
      passing_percentage: '',
      is_seb_required: false,
      selected_pool_ids: [],
    });

    if (preselectedDriveId) {
      setCreateIsStandalone(false);
      setCreateSelectedDriveIds([preselectedDriveId]);
    } else {
      setCreateIsStandalone(true);
      setCreateSelectedDriveIds([]);
    }

    setCreateSections([]);
    setWizardCreatedDriveIds([]);
    setWizardStep(1);
    setIsCreatingWizard(true);
    setShowCreateModal(false);
  };

  const handleOpenCreateModal = () => {
    handleStartCreateWizard();
  };

  const handleCreateSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setCreateError('');
    if (!createForm.code.trim()) {
      setCreateError('Assessment code is required.');
      setWizardStep(1);
      return;
    }
    if (!createForm.title.trim()) {
      setCreateError('Assessment title is required.');
      setWizardStep(1);
      return;
    }
    if (createDeliveryMode === 'PDF_CODING') {
      if (!createPdfFile) {
        setCreateError('Please select a valid PDF question paper to create a PDF Assessment Mode round.');
        setWizardStep(1);
        return;
      }
      if (!Number.isFinite(createPdfTotalMarks) || createPdfTotalMarks <= 0) {
        setCreateError('Total marks must be greater than 0 for PDF assessments.');
        setWizardStep(1);
        return;
      }
    } else {
      if (createSections.length === 0) {
        setCreateError('Please configure at least one section for this assessment.');
        setWizardStep(2);
        return;
      }
    }

    const totalQuestions = createDeliveryMode === 'PDF_CODING'
      ? 0
      : createSections.reduce((sum, s) => sum + Number(s.question_count || 0), 0);
    const totalMarks = createDeliveryMode === 'PDF_CODING'
      ? Number(createPdfTotalMarks)
      : createSections.reduce(
          (sum, s) => sum + Number(s.question_count || 0) * Number(s.marks_per_question || 1),
          0
        );

    if (createDeliveryMode !== 'PDF_CODING' && totalQuestions <= 0) {
      setCreateError('Total questions must be greater than 0.');
      setWizardStep(2);
      return;
    }

    const payloadSections = createDeliveryMode === 'PDF_CODING'
      ? []
      : createSections.map((s, idx) => ({
          section_id: s.section_id,
          question_count: Number(s.question_count),
          marks_per_question: Number(s.marks_per_question || 1),
          order: idx,
        }));

    // Find aptitude and coding counts for legacy fallback
    const aptSec = createSections.find((s) => s.code.toUpperCase() === 'APTITUDE');
    const codSec = createSections.find((s) => s.code.toUpperCase() === 'CODING');

    setCreateSubmitting(true);
    try {
      let created: any;
      if (createDeliveryMode === 'PDF_CODING') {
        const formData = new FormData();
        formData.append('code', createForm.code.trim().toUpperCase());
        formData.append('title', createForm.title.trim());
        formData.append('description', createForm.description || '');
        formData.append('delivery_mode', 'PDF_CODING');
        formData.append('duration_minutes', String(createForm.duration_minutes));
        formData.append('total_marks', String(totalMarks));
        formData.append('aptitude_count', '0');
        formData.append('coding_count', '0');
        formData.append('max_attempts', String(createForm.max_attempts));
        formData.append('max_tab_switches_warning', String(createForm.max_tab_switches_warning));
        formData.append('auto_submit_on_tab_limit', String(createForm.auto_submit_on_tab_limit));
        formData.append('close_policy', createForm.close_policy);
        formData.append('is_seb_required', String(createForm.is_seb_required));
        if (createForm.passing_cutoff_marks !== '') {
          formData.append('passing_marks', String(createForm.passing_cutoff_marks));
        }
        if (createForm.passing_percentage !== '') {
          formData.append('passing_percentage', String(createForm.passing_percentage));
        }
        if (createPdfFile) {
          formData.append('pdf_file', createPdfFile);
        }
        if (!createIsStandalone && createSelectedDriveIds.length > 0) {
          createSelectedDriveIds.forEach((did) => {
            formData.append('drive_ids', did);
          });
        }

        created = await createAdminAssessment(formData);
      } else {
        if (!createIsStandalone && createSelectedDriveIds.length === 0) {
          setCreateError('Please select at least one Drive for a Drive-based assessment.');
          setCreateSubmitting(false);
          setWizardStep(1);
          return;
        }

        created = await createAdminAssessment({
          code: createForm.code.trim().toUpperCase(),
          title: createForm.title.trim(),
          description: createForm.description,
          duration_minutes: createForm.duration_minutes,
          max_attempts: createForm.max_attempts,
          max_tab_switches_warning: createForm.max_tab_switches_warning,
          auto_submit_on_tab_limit: createForm.auto_submit_on_tab_limit,
          close_policy: createForm.close_policy,
          delivery_mode: createDeliveryMode,
          total_marks: totalMarks,
          aptitude_count: aptSec ? Number(aptSec.question_count) : (payloadSections.length > 0 ? 0 : Math.floor(totalQuestions / 2)),
          coding_count: codSec ? Number(codSec.question_count) : (payloadSections.length > 0 ? 0 : Math.ceil(totalQuestions / 2)),
          sections: payloadSections,
          is_standalone: createIsStandalone,
          drive_ids: createIsStandalone ? [] : createSelectedDriveIds,
          eligible_college_ids: [],
          passing_marks: createForm.passing_cutoff_marks !== '' ? Number(createForm.passing_cutoff_marks) : null,
          passing_percentage: createForm.passing_percentage !== '' ? Number(createForm.passing_percentage) : null,
          is_seb_required: createForm.is_seb_required,
        });
      }

      // Link any selected pools with per-assessment section mappings if configured
      if (created?.id && createForm.selected_pool_ids && createForm.selected_pool_ids.length > 0) {
        for (const poolId of createForm.selected_pool_ids) {
          try {
            const poolObj = availableQuestionPools.find((p) => p.id === poolId);
            const mappingsPayload = poolObj?.section_breakdown?.map((sb) => {
              const key = `${poolId}::${sb.section_id}`;
              const cfg = wizardPoolMappings[key];
              return {
                source_section_id: sb.section_id,
                target_section_id: cfg?.target_section_id || sb.section_id,
                is_enabled: cfg ? cfg.is_enabled : true,
                question_quota: cfg?.question_quota ? Number(cfg.question_quota) : null,
              };
            });
            await linkAdminAssessmentPoolSource(created.id, {
              pool_id: poolId,
              question_count: 5,
              randomize: true,
              mappings: mappingsPayload,
            });
          } catch (e) {
            console.warn('Failed linking pool during creation:', e);
          }
        }
      }

      setCreatedAssessmentInfo({
        id: created.id,
        title: created.title || createForm.title,
        code: created.code || createForm.code,
        is_seb_required: Boolean(created.is_seb_required ?? createForm.is_seb_required),
      });
      setWizardCreatedDriveIds([]);
      setWizardStep(6);
      if (created?.id) {
        if (createForm.selected_pool_ids && createForm.selected_pool_ids.length > 0) {
          const freshCreated = await queryClient.fetchQuery({
            queryKey: adminKeys.assessmentDetail(created.id),
            queryFn: () => getAdminAssessmentDetail(created.id),
            staleTime: 0,
          });
          prependAssessmentInCaches(freshCreated);
        } else {
          prependAssessmentInCaches(created);
        }
        if (!createIsStandalone && createSelectedDriveIds.length > 0) {
          void queryClient.invalidateQueries({ queryKey: adminKeys.drivesRoot });
        }
      }
      setActionMessage({ text: `Assessment "${createForm.title}" created successfully in DRAFT state.`, type: 'success' });
    } catch (err: any) {
      setCreateError(formatApiError(err, 'Failed to create assessment.'));
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleOpenEdit = (assessment: AdminAssessment) => {
    setEditError('');
    const isLocked = Boolean((assessment.started_attempts_count || 0) > 0 || (assessment.attempts_count || 0) > 0);
    setIsEditLocked(isLocked);
    const isStandaloneVal = assessment.is_standalone ?? (!assessment.drives || assessment.drives.length === 0);
    setEditIsStandalone(isStandaloneVal);
    setEditSelectedDriveIds(assessment.drives ? assessment.drives.map((d) => d.id) : []);
    setEditEligibleCollegeIds(assessment.eligible_colleges ? assessment.eligible_colleges.map((c: any) => c.id) : []);
    setEditDeliveryMode(assessment.delivery_mode || 'MCQ');
    setEditPdfFile(null);
    setEditPdfFilename(assessment.pdf_filename || null);
    setEditPdfTotalMarks(assessment.total_marks && assessment.total_marks > 0 ? assessment.total_marks : 100);
    setEditForm({
      id: assessment.id,
      code: assessment.code,
      title: assessment.title,
      description: assessment.description || '',
      duration_minutes: assessment.duration_minutes,
      max_attempts: assessment.max_attempts,
      max_tab_switches_warning: assessment.max_tab_switches_warning,
      auto_submit_on_tab_limit: assessment.auto_submit_on_tab_limit,
      close_policy: (assessment.close_policy as any) || 'ALLOW_FINISH',
    });

    if (assessment.sections && assessment.sections.length > 0) {
      setEditSections(
        assessment.sections.map((s) => ({
          section_id: s.section_id ?? s.section ?? 0,
          name: s.section_name || s.section_code || `Section #${s.section_id ?? s.section}`,
          code: s.section_code || '',
          question_count: s.question_count,
          marks_per_question: s.marks_per_question || 1,
        }))
      );
    } else {
      // Fallback for legacy assessments without sections: look for active sections or Aptitude/Coding
      const fallbackList: AssessmentSectionDraft[] = [];
      const aptLib = availableSections.find((s) => s.code.toUpperCase() === 'APTITUDE');
      const codLib = availableSections.find((s) => s.code.toUpperCase() === 'CODING');
      if (aptLib) {
        fallbackList.push({
          section_id: aptLib.id,
          name: aptLib.name,
          code: aptLib.code,
          question_count: assessment.aptitude_count || 25,
          marks_per_question: 1,
        });
      }
      if (codLib) {
        fallbackList.push({
          section_id: codLib.id,
          name: codLib.name,
          code: codLib.code,
          question_count: assessment.coding_count || 25,
          marks_per_question: 1,
        });
      }
      if (fallbackList.length === 0 && availableSections.length > 0) {
        fallbackList.push({
          section_id: availableSections[0].id,
          name: availableSections[0].name,
          code: availableSections[0].code,
          question_count: 25,
          marks_per_question: 1,
        });
      }
      setEditSections(fallbackList);
    }
    setShowEditModal(true);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setEditError('');
    if (!editForm.title.trim()) {
      setEditError('Assessment title is required.');
      return;
    }
    if (editForm.duration_minutes < 1) {
      setEditError('Duration must be at least 1 minute.');
      return;
    }
    if (editDeliveryMode === 'PDF_CODING') {
      if (!editPdfFilename && !editPdfFile) {
        setEditError('A valid PDF question paper is required for PDF Assessment Mode.');
        return;
      }
      if (!Number.isFinite(editPdfTotalMarks) || editPdfTotalMarks <= 0) {
        setEditError('Total marks must be greater than 0 for PDF assessments.');
        return;
      }
    } else {
      if (editSections.length === 0) {
        setEditError('Assessment must include at least 1 section.');
        return;
      }
    }

    const totalQuestions = editDeliveryMode === 'PDF_CODING'
      ? 0
      : editSections.reduce((sum, s) => sum + Number(s.question_count || 0), 0);
    const totalMarks = editDeliveryMode === 'PDF_CODING'
      ? Number(editPdfTotalMarks)
      : editSections.reduce(
          (sum, s) => sum + Number(s.question_count || 0) * Number(s.marks_per_question || 1),
          0
        );

    if (editDeliveryMode !== 'PDF_CODING' && totalQuestions <= 0) {
      setEditError('Total question count across sections must be greater than 0.');
      return;
    }

    const payloadSections = editDeliveryMode === 'PDF_CODING'
      ? []
      : editSections.map((s, idx) => ({
          section_id: s.section_id,
          question_count: Number(s.question_count),
          marks_per_question: Number(s.marks_per_question || 1),
          order: idx,
        }));

    const aptSec = editSections.find((s) => s.code.toUpperCase() === 'APTITUDE');
    const codSec = editSections.find((s) => s.code.toUpperCase() === 'CODING');

    setEditSubmitting(true);
    try {
      const updated = await updateAdminAssessment(editForm.id, {
        code: editForm.code.trim().toUpperCase(),
        title: editForm.title.trim(),
        description: editForm.description,
        duration_minutes: Number(editForm.duration_minutes),
        total_marks: totalMarks,
        delivery_mode: editDeliveryMode,
        aptitude_count: editDeliveryMode === 'PDF_CODING' ? 0 : (aptSec ? Number(aptSec.question_count) : (payloadSections.length > 0 ? 0 : Math.floor(totalQuestions / 2))),
        coding_count: editDeliveryMode === 'PDF_CODING' ? 0 : (codSec ? Number(codSec.question_count) : (payloadSections.length > 0 ? 0 : Math.ceil(totalQuestions / 2))),
        max_attempts: Number(editForm.max_attempts),
        max_tab_switches_warning: Number(editForm.max_tab_switches_warning),
        auto_submit_on_tab_limit: editForm.auto_submit_on_tab_limit,
        close_policy: editForm.close_policy,
        sections: payloadSections,
        is_standalone: editIsStandalone,
        drive_ids: editIsStandalone ? [] : editSelectedDriveIds,
        eligible_college_ids: editEligibleCollegeIds,
      });

      if (editDeliveryMode === 'PDF_CODING' && editPdfFile) {
        await uploadAdminAssessmentPdf(editForm.id, editPdfFile);
      }
      setShowEditModal(false);
      patchAssessmentInCaches(updated);
      if (selectedAssessment?.id === editForm.id) {
        setSelectedAssessment(updated);
      }
      if (assessmentDetail?.id === editForm.id) {
        setAssessmentDetail(updated);
      }
      setActionMessage({ text: `Assessment "${editForm.title}" updated successfully.`, type: 'success' });
    } catch (err: any) {
      setEditError(formatApiError(err, 'Failed to update assessment.'));
    } finally {
      setEditSubmitting(false);
    }
  };

  // Inline Section Creation Submit (without losing assessment form state)
  const handleInlineSectionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inlineSectionSaving) return;
    if (!inlineSectionForm.name.trim() || !inlineSectionForm.code.trim()) {
      setInlineSectionError('Name and unique code are required.');
      return;
    }

    setInlineSectionSaving(true);
    setInlineSectionError('');
    try {
      const newSec = await createAdminSection({
        name: inlineSectionForm.name.trim(),
        code: inlineSectionForm.code.trim().toUpperCase(),
        description: inlineSectionForm.description.trim(),
        is_active: true,
      });

      prependSectionInCache(newSec);

      // Automatically add new section to the active modal's draft allocations without duplicates
      const draftItem: AssessmentSectionDraft = {
        section_id: newSec.id,
        name: newSec.name,
        code: newSec.code,
        question_count: 10,
        marks_per_question: 1,
      };

      if (inlineSectionTarget === 'create') {
        setCreateSections((prev) => {
          if (prev.some((s) => s.section_id === newSec.id)) return prev;
          return [...prev, draftItem];
        });
      } else {
        setEditSections((prev) => {
          if (prev.some((s) => s.section_id === newSec.id)) return prev;
          return [...prev, draftItem];
        });
      }

      setShowInlineSectionModal(false);
      setInlineSectionForm({ name: '', code: '', description: '' });
    } catch (err: any) {
      const apiMsg =
        err?.response?.data?.code?.[0] ||
        err?.response?.data?.name?.[0] ||
        err?.response?.data?.detail ||
        formatApiError(err, 'Failed to create reusable section.');
      setInlineSectionError(apiMsg);
    } finally {
      setInlineSectionSaving(false);
    }
  };

  const renderInlineSectionModal = () => {
    return (
      <ModalPortal isOpen={showInlineSectionModal} onClose={() => setShowInlineSectionModal(false)} backdropColor="rgba(0,0,0,0.6)">
        <div
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '12px',
            padding: '24px',
            width: '440px',
            maxWidth: '90vw',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.15)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
            <h3 style={{ fontSize: '16px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
              Define New Reusable Section
            </h3>
            <button
              type="button"
              onClick={() => setShowInlineSectionModal(false)}
              style={{ background: 'none', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#94A3B8' }}
            >
              ✕
            </button>
          </div>

          {inlineSectionError && (
            <div style={{ padding: '8px 12px', backgroundColor: '#FEF2F2', border: '1px solid #FCA5A5', color: '#B91C1C', borderRadius: '6px', fontSize: '12px', marginBottom: '12px' }}>
              {inlineSectionError}
            </div>
          )}

          <form onSubmit={handleInlineSectionSubmit}>
            <div style={{ marginBottom: '12px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                Section Name *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Verbal Ability, System Architecture"
                value={inlineSectionForm.name}
                onChange={(e) => setInlineSectionForm({ ...inlineSectionForm, name: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ marginBottom: '12px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                Unique Section Code * (Uppercase)
              </label>
              <input
                type="text"
                required
                placeholder="e.g. VERBAL, ARCHITECTURE"
                value={inlineSectionForm.code}
                onChange={(e) => setInlineSectionForm({ ...inlineSectionForm, code: e.target.value.toUpperCase() })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', boxSizing: 'border-box', textTransform: 'uppercase' }}
              />
            </div>

            <div style={{ marginBottom: '18px' }}>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                Description (Optional)
              </label>
              <textarea
                rows={2}
                placeholder="Topics covered..."
                value={inlineSectionForm.description}
                onChange={(e) => setInlineSectionForm({ ...inlineSectionForm, description: e.target.value })}
                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setShowInlineSectionModal(false)}
                style={{ backgroundColor: '#F1F5F9', color: '#475569', border: 'none', borderRadius: '6px', padding: '8px 12px', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={inlineSectionSaving}
                style={{ backgroundColor: '#0B2E6F', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '8px 16px', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
              >
                {inlineSectionSaving ? 'Saving...' : 'Save & Allocate'}
              </button>
            </div>
          </form>
        </div>
      </ModalPortal>
    );
  };

  const handleOpenInlineDriveModal = (target: 'create' | 'edit') => {
    setInlineDriveTarget(target);
    setInlineDriveError('');
    setInlineDriveUseCustomCode(false);
    setInlineDriveForm({
      name: '',
      code: '',
      description: '',
      visibility: 'PUBLIC',
      status: 'ACTIVE',
      start_date: '',
      end_date: '',
      eligible_college_ids: [],
    });
    setShowInlineDriveModal(true);
  };

  const handleInlineDriveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inlineDriveSaving) return;
    if (!inlineDriveForm.name.trim() || !inlineDriveForm.code.trim()) {
      setInlineDriveError('Drive name and unique code are required.');
      return;
    }

    setInlineDriveSaving(true);
    setInlineDriveError('');
    try {
      const created = await createAdminDrive({
        name: inlineDriveForm.name.trim(),
        code: inlineDriveForm.code.trim().toUpperCase(),
        description: inlineDriveForm.description.trim(),
        visibility: inlineDriveForm.visibility,
        status: inlineDriveForm.status,
        start_date: inlineDriveForm.start_date ? new Date(inlineDriveForm.start_date).toISOString() : null,
        end_date: inlineDriveForm.end_date ? new Date(inlineDriveForm.end_date).toISOString() : null,
        eligible_college_ids: inlineDriveForm.eligible_college_ids,
      });

      if (created) {
        prependDriveInCaches(created);
      }

      if (created?.id) {
        if (inlineDriveTarget === 'create') {
          setCreateIsStandalone(false);
          setCreateSelectedDriveIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
          setWizardCreatedDriveIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
        } else {
          setEditIsStandalone(false);
          setEditSelectedDriveIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
        }
      }
      setShowInlineDriveModal(false);
    } catch (err: any) {
      setInlineDriveError(formatApiError(err, 'Failed to create recruitment drive.'));
    } finally {
      setInlineDriveSaving(false);
    }
  };

  const handleCancelWizard = async () => {
    if (wizardStep < 6 && wizardCreatedDriveIds.length > 0) {
      const removeOrphans = window.confirm(
        `You created ${wizardCreatedDriveIds.length} new Drive(s) inline while configuring this assessment.\n\nClick OK to discard those unlinked Drives, or Cancel to keep them in Drives Management.`
      );
      if (removeOrphans) {
        for (const driveId of wizardCreatedDriveIds) {
          try {
            await archiveAdminDrive(driveId);
          } catch {
            // ignore if already removed or linked
          }
        }
        queryClient.invalidateQueries({ queryKey: adminKeys.drivesRoot });
      }
    }
    setWizardCreatedDriveIds([]);
    setIsCreatingWizard(false);
    setSearchParams({ tab: 'assessments' });
  };

  const renderPoolSectionMappingMatrix = (canEdit: boolean) => {
    if (!assessmentDetail || !poolSources.length) return null;
    const workspace = poolMappingsWorkspace;
    const recon = workspace?.reconciliation;
    const hasAddedGroups = (recon?.added_groups?.length || 0) > 0;
    const hasRemovedGroups = (recon?.removed_groups?.length || 0) > 0;
    const targetOptions = Array.from(
      new Map(
        [
          ...(assessmentDetail.sections || []).map((s) => ({
            id: s.section_id,
            name: s.section_name || s.section_code || `Section ${s.section_id}`,
            code: s.section_code || '',
            inAssessment: true,
          })),
          ...availableSections.map((s) => ({
            id: s.id,
            name: s.name,
            code: s.code,
            inAssessment: (assessmentDetail.sections || []).some((es) => es.section_id === s.id),
          })),
        ].map((opt) => [opt.id, opt])
      ).values()
    );

    return (
      <div
        data-testid="pool-section-mappings-panel"
        style={{
          marginTop: '14px',
          padding: '14px',
          borderRadius: '10px',
          backgroundColor: '#F8FAFC',
          border: '1px solid #CBD5E1',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0B2E6F' }}>
              Pool Source -&gt; Target Section Mapping
            </div>
            <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '2px' }}>
              Map each pool's canonical section groups independently into target assessment sections without altering questions in the Question Pool.
            </div>
          </div>
          {canEdit && (
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => {
                  setInlineSectionTarget('edit');
                  setInlineSectionError('');
                  setShowInlineSectionModal(true);
                }}
                style={{
                  padding: '5px 10px',
                  backgroundColor: '#EEF2FF',
                  color: '#3730A3',
                  border: '1px solid #C7D2FE',
                  borderRadius: '6px',
                  fontSize: '11.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                + Define New Section
              </button>
              <button
                type="button"
                data-testid="save-pool-mappings-btn"
                disabled={savingPoolMappings || workspace?.is_locked_by_attempts}
                onClick={handleSavePoolSectionMappings}
                style={{
                  padding: '6px 14px',
                  backgroundColor: savingPoolMappings || workspace?.is_locked_by_attempts ? '#94A3B8' : '#1455B8',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontWeight: 700,
                  cursor: savingPoolMappings || workspace?.is_locked_by_attempts ? 'not-allowed' : 'pointer',
                }}
              >
                {savingPoolMappings ? 'Saving...' : 'Save Section Mappings'}
              </button>
            </div>
          )}
        </div>

        {poolMappingsNotice && (
          <div
            style={{
              padding: '8px 12px',
              borderRadius: '7px',
              marginBottom: '10px',
              fontSize: '12px',
              fontWeight: 600,
              backgroundColor:
                poolMappingsNotice.type === 'error'
                  ? '#FEF2F2'
                  : poolMappingsNotice.type === 'warning'
                  ? '#FFFBEB'
                  : '#ECFDF5',
              border: `1px solid ${
                poolMappingsNotice.type === 'error'
                  ? '#FECACA'
                  : poolMappingsNotice.type === 'warning'
                  ? '#FCD34D'
                  : '#A7F3D0'
              }`,
              color:
                poolMappingsNotice.type === 'error'
                  ? '#991B1B'
                  : poolMappingsNotice.type === 'warning'
                  ? '#92400E'
                  : '#065F46',
            }}
          >
            {poolMappingsNotice.text}
          </div>
        )}

        {(hasAddedGroups || hasRemovedGroups) && (
          <div
            data-testid="pool-reconciliation-alert"
            style={{
              padding: '10px 12px',
              borderRadius: '8px',
              marginBottom: '10px',
              backgroundColor: '#FFFBEB',
              border: '1px solid #F59E0B',
              color: '#92400E',
              fontSize: '12px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '10px',
              flexWrap: 'wrap',
            }}
          >
            <div>
              <strong>Linked Pool Changes Detected:</strong>{' '}
              {hasAddedGroups ? `${recon?.added_groups.length} new source section group(s) found. ` : ''}
              {hasRemovedGroups ? `${recon?.removed_groups.length} mapped group(s) no longer have active questions. ` : ''}
              Review carefully — existing section allocations and historical attempts are preserved.
            </div>
            {canEdit && (
              <button
                type="button"
                disabled={savingPoolMappings}
                onClick={() => handleReconcilePoolMappings(true)}
                style={{
                  padding: '5px 12px',
                  backgroundColor: '#D97706',
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '6px',
                  fontSize: '11.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Reconcile Pool Changes
              </button>
            )}
          </div>
        )}

        {draftPoolMappings.length === 0 ? (
          <div style={{ fontSize: '12px', color: '#64748B', padding: '10px 0' }}>
            No source section groups discovered in the linked pools yet.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px', textAlign: 'left', backgroundColor: '#FFFFFF', borderRadius: '8px', overflow: 'hidden' }}>
              <thead>
                <tr style={{ backgroundColor: '#F1F5F9', borderBottom: '1px solid #E2E8F0' }}>
                  <th style={{ padding: '8px 10px', fontWeight: 700, color: '#475569' }}>Pool</th>
                  <th style={{ padding: '8px 10px', fontWeight: 700, color: '#475569' }}>Source Group</th>
                  <th style={{ padding: '8px 10px', fontWeight: 700, color: '#475569' }}>Available</th>
                  <th style={{ padding: '8px 10px', fontWeight: 700, color: '#475569' }}>Target Assessment Section</th>
                  <th style={{ padding: '8px 10px', fontWeight: 700, color: '#475569' }}>Group Quota</th>
                  <th style={{ padding: '8px 10px', fontWeight: 700, color: '#475569', textAlign: 'center' }}>Active</th>
                </tr>
              </thead>
              <tbody>
                {draftPoolMappings.map((m, idx) => (
                  <tr key={m.id || `${m.pool_source_id}-${m.source_section_id}`} style={{ borderBottom: '1px solid #F1F5F9' }}>
                    <td style={{ padding: '8px 10px' }}>
                      <div style={{ fontWeight: 700, color: '#0F172A' }}>{m.pool_name}</div>
                      <span style={{ fontFamily: 'monospace', fontSize: '10.5px', color: '#64748B' }}>{m.pool_code}</span>
                    </td>
                    <td style={{ padding: '8px 10px' }}>
                      <span style={{ backgroundColor: '#EFF6FF', color: '#1D4ED8', padding: '2px 7px', borderRadius: '4px', fontWeight: 700, fontSize: '11px' }}>
                        {m.source_section_name} ({m.source_section_code})
                      </span>
                    </td>
                    <td style={{ padding: '8px 10px', fontWeight: 700, color: m.available_count > 0 ? '#0B2E6F' : '#DC2626' }}>
                      {m.available_count} Qs
                    </td>
                    <td style={{ padding: '8px 10px' }}>
                      <select
                        disabled={!canEdit || workspace?.is_locked_by_attempts}
                        value={m.target_section_id}
                        onChange={(e) => {
                          const targetId = Number(e.target.value);
                          const matchOpt = targetOptions.find((o) => o.id === targetId);
                          setDraftPoolMappings((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? {
                                    ...row,
                                    target_section_id: targetId,
                                    target_section_name: matchOpt?.name || row.target_section_name,
                                    target_section_code: matchOpt?.code || row.target_section_code,
                                  }
                                : row
                            )
                          );
                        }}
                        style={{
                          padding: '5px 8px',
                          borderRadius: '6px',
                          border: '1px solid #CBD5E1',
                          fontSize: '12px',
                          backgroundColor: !canEdit ? '#F1F5F9' : '#FFFFFF',
                        }}
                      >
                        {targetOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.name} ({opt.code}){opt.inAssessment ? ' ★' : ''}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td style={{ padding: '8px 10px' }}>
                      <input
                        type="number"
                        min={0}
                        placeholder="Auto"
                        disabled={!canEdit || workspace?.is_locked_by_attempts}
                        value={m.question_quota ?? ''}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const nextVal = raw === '' ? null : Math.max(0, parseInt(raw, 10) || 0);
                          setDraftPoolMappings((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, question_quota: nextVal || null } : row))
                          );
                        }}
                        style={{
                          width: '72px',
                          padding: '4px 7px',
                          borderRadius: '5px',
                          border: '1px solid #CBD5E1',
                          fontSize: '12px',
                        }}
                      />
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        disabled={!canEdit || workspace?.is_locked_by_attempts}
                        checked={m.is_enabled}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setDraftPoolMappings((prev) =>
                            prev.map((row, i) => (i === idx ? { ...row, is_enabled: checked } : row))
                          );
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  const renderInlineDriveModal = () => {
    return (
      <ModalPortal isOpen={showInlineDriveModal} onClose={() => setShowInlineDriveModal(false)}>
        <div
          style={{
            backgroundColor: '#FFFFFF',
            borderRadius: '14px',
            padding: '24px',
            width: '520px',
            maxWidth: '94vw',
            maxHeight: '90vh',
            overflowY: 'auto',
            boxShadow: '0 24px 48px rgba(15, 23, 42, 0.25)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#0B2E6F' }}>
                + Create New Recruitment Drive
              </h3>
              <p style={{ margin: '4px 0 0', fontSize: '12px', color: '#64748B' }}>
                Drive will be auto-selected in your assessment without discarding any entered assessment details.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowInlineDriveModal(false)}
              style={{ background: 'none', border: 'none', fontSize: '18px', cursor: 'pointer', color: '#64748B' }}
            >
              ✕
            </button>
          </div>

          {inlineDriveError && (
            <div style={{ backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#DC2626', padding: '10px 12px', borderRadius: '8px', fontSize: '12px', marginBottom: '14px', fontWeight: 600 }}>
              {inlineDriveError}
            </div>
          )}

          <form onSubmit={handleInlineDriveSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                Drive Name *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Campus Recruitment Drive 2026"
                value={inlineDriveForm.name}
                onChange={(e) => {
                  const val = e.target.value;
                  setInlineDriveForm((prev) => ({
                    ...prev,
                    name: val,
                    code: inlineDriveUseCustomCode ? prev.code : generateCodeFromTitle(val, 24),
                  }));
                }}
                style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <label style={{ fontSize: '12px', fontWeight: 700, color: '#334155' }}>Drive Code *</label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: '#0052CC', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={inlineDriveUseCustomCode}
                      onChange={(e) => setInlineDriveUseCustomCode(e.target.checked)}
                    />
                    Custom
                  </label>
                </div>
                <input
                  type="text"
                  required
                  placeholder="CAMPUS-2026"
                  value={inlineDriveForm.code}
                  onChange={(e) =>
                    setInlineDriveForm((prev) => ({
                      ...prev,
                      code: e.target.value.toUpperCase().replace(/\s+/g, '-'),
                    }))
                  }
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px', fontFamily: 'monospace', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Visibility *
                </label>
                <select
                  value={inlineDriveForm.visibility}
                  onChange={(e) =>
                    setInlineDriveForm((prev) => ({ ...prev, visibility: e.target.value as 'PUBLIC' | 'INVITE_ONLY' }))
                  }
                  style={{ width: '100%', padding: '9px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: '#FFFFFF' }}
                >
                  <option value="PUBLIC">Public (Open College Registration)</option>
                  <option value="INVITE_ONLY">Invite Only (8-Digit Access Code)</option>
                </select>
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                Description
              </label>
              <textarea
                rows={2}
                placeholder="Optional drive summary or eligibility notes..."
                value={inlineDriveForm.description}
                onChange={(e) => setInlineDriveForm((prev) => ({ ...prev, description: e.target.value }))}
                style={{ width: '100%', padding: '8px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px', boxSizing: 'border-box' }}
              />
            </div>

            {colleges.length > 0 && (
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Eligible Colleges (Optional — {inlineDriveForm.eligible_college_ids.length} selected)
                </label>
                <div style={{ maxHeight: '110px', overflowY: 'auto', border: '1px solid #CBD5E1', borderRadius: '8px', padding: '8px', backgroundColor: '#F8FAFC' }}>
                  {colleges.map((c) => {
                    const checked = inlineDriveForm.eligible_college_ids.includes(c.id);
                    return (
                      <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '3px 0', fontSize: '12px', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            setInlineDriveForm((prev) => ({
                              ...prev,
                              eligible_college_ids: e.target.checked
                                ? [...prev.eligible_college_ids, c.id]
                                : prev.eligible_college_ids.filter((id) => id !== c.id),
                            }))
                          }
                        />
                        <span>[{c.code}] {c.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '6px' }}>
              <button
                type="button"
                onClick={() => setShowInlineDriveModal(false)}
                style={{ backgroundColor: '#F1F5F9', color: '#475569', border: 'none', borderRadius: '8px', padding: '9px 14px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={inlineDriveSaving}
                style={{ backgroundColor: '#0D52D6', color: '#FFFFFF', border: 'none', borderRadius: '8px', padding: '9px 18px', fontSize: '13px', fontWeight: 700, cursor: inlineDriveSaving ? 'not-allowed' : 'pointer' }}
              >
                {inlineDriveSaving ? 'Creating Drive...' : 'Create & Select Drive'}
              </button>
            </div>
          </form>
        </div>
      </ModalPortal>
    );
  };

  // Drive hierarchy filtered assessments (Phase 2.2.2)
  const displayedAssessments: AdminAssessment[] = useMemo(() => {
    return assessments.filter((a: AdminAssessment) => {
      if (driveFilter === 'ALL') return true;
      if (driveFilter === 'STANDALONE') {
        return a.is_standalone || !a.drives || a.drives.length === 0;
      }
      if (driveFilter === 'DRIVE') {
        return !a.is_standalone && a.drives && a.drives.length > 0;
      }
      return a.drives?.some((d: { id: string; code: string }) => d.id === driveFilter || d.code === driveFilter);
    });
  }, [assessments, driveFilter]);

  // Metrics
  const totalCount = displayedAssessments.length;
  const openCount = assessments.filter((a) => a.is_open).length;
  const totalAttempts = assessments.reduce((acc, a) => acc + (a.attempts_count || 0), 0);

  const getStatusBadge = (status: string, isOpen: boolean) => {
    const label = isOpen && status !== 'OPEN' ? `${status} (Open)` : status;
    return <StatusBadge status={isOpen ? 'OPEN' : status} label={label} />;
  };

  if (isCreatingWizard) {
    const totalWizardQuestions = createDeliveryMode === 'PDF_CODING'
      ? 0
      : createSections.reduce((sum, s) => sum + Number(s.question_count || 0), 0);
    const totalWizardMarks = createDeliveryMode === 'PDF_CODING'
      ? Number(createPdfTotalMarks || 0)
      : createSections.reduce(
          (sum, s) => sum + Number(s.question_count || 0) * Number(s.marks_per_question || 1),
          0
        );

    return (
      <PageContainer maxWidth="960px" style={{ paddingBottom: '60px' }}>
        {/* Navigation & Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <button
              type="button"
              onClick={handleCancelWizard}
              style={{
                background: 'none',
                border: 'none',
                color: tokens.textMuted,
                fontSize: '13px',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '0 0 8px 0',
              }}
            >
              ← Back to Assessments Directory
            </button>
            <h1 style={{ fontSize: '24px', fontWeight: 700, color: tokens.textPrimary, margin: 0, letterSpacing: '-0.02em' }}>
              Create Assessment — 6-Step Setup Wizard
            </h1>
          </div>

          <div className="csl-tabular" style={{ fontSize: '13px', fontWeight: 600, color: tokens.textSecondary }}>
            Step <strong style={{ color: tokens.cslBlue, fontSize: '18px' }}>{wizardStep}</strong> of 6
          </div>
        </div>

        {/* 6 Steps Progress Bar */}
        <div style={{ marginBottom: '8px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '8px', marginBottom: '8px' }}>
            {[
              { num: 1, label: '1. Details' },
              { num: 2, label: '2. Questions & Pools' },
              { num: 3, label: '3. Marks & Rules' },
              { num: 4, label: '4. Preview' },
              { num: 5, label: '5. Review' },
              { num: 6, label: '6. Confirmation' },
            ].map((step) => (
              <div
                key={step.num}
                style={{
                  height: '6px',
                  borderRadius: '3px',
                  backgroundColor: wizardStep >= step.num ? tokens.cslBlue : tokens.border,
                  transition: 'background-color 0.2s ease',
                }}
              />
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: '8px', fontSize: '11px', fontWeight: 600, color: tokens.textMuted, textAlign: 'center' }}>
            <span style={{ color: wizardStep === 1 ? tokens.cslBlue : undefined }}>1. Details</span>
            <span style={{ color: wizardStep === 2 ? tokens.cslBlue : undefined }}>2. Questions & Pools</span>
            <span style={{ color: wizardStep === 3 ? tokens.cslBlue : undefined }}>3. Marks & Rules</span>
            <span style={{ color: wizardStep === 4 ? tokens.cslBlue : undefined }}>4. Preview</span>
            <span style={{ color: wizardStep === 5 ? tokens.cslBlue : undefined }}>5. Review</span>
            <span style={{ color: wizardStep === 6 ? tokens.cslBlue : undefined }}>6. Confirmation</span>
          </div>
        </div>

        {/* Error Alert */}
        {createError && (
          <div
            style={{
              padding: '12px 16px',
              backgroundColor: '#FEF2F2',
              border: '1.5px solid #FCA5A5',
              color: '#B91C1C',
              borderRadius: '10px',
              fontSize: '13px',
              fontWeight: 600,
              marginBottom: '20px',
            }}
          >
            ⚠️ {createError}
          </div>
        )}

        {/* ─── STEP 1: DETAILS ─── */}
        {wizardStep === 1 && (
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1px solid #E2E8F0', padding: '32px', boxShadow: '0 4px 12px rgba(0,0,0,0.03)' }}>
            <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 4px 0' }}>
              Step 1: Assessment Details & Delivery Mode
            </h2>
            <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 24px 0' }}>
              Define the title, code, delivery mode, duration, qualifying criteria, and drive scope.
            </p>

            {/* Assessment Type Selector */}
            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#0F172A', marginBottom: '8px' }}>
                Delivery Mode *
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px' }}>
                {[
                  { mode: 'MCQ', title: '📝 MCQ Assessment', desc: 'Multiple choice questions with automated evaluation & proctoring.' },
                  { mode: 'CODING', title: '💻 Coding Assessment', desc: 'Interactive Monaco editor with test case grading in Python & Java.' },
                  { mode: 'PDF_CODING', title: '📄 PDF Paper Mode', desc: 'Candidate downloads PDF question paper for offline / paper coding.' },
                ].map((item) => (
                  <button
                    key={item.mode}
                    type="button"
                    onClick={() => setCreateDeliveryMode(item.mode as any)}
                    style={{
                      padding: '14px',
                      borderRadius: '12px',
                      border: createDeliveryMode === item.mode ? '2px solid #0D52D6' : '1px solid #CBD5E1',
                      backgroundColor: createDeliveryMode === item.mode ? '#EFF6FF' : '#FFFFFF',
                      textAlign: 'left',
                      cursor: 'pointer',
                    }}
                  >
                    <div style={{ fontWeight: 800, fontSize: '14px', color: createDeliveryMode === item.mode ? '#0D52D6' : '#0F172A', marginBottom: '4px' }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: '11px', color: '#64748B', lineHeight: 1.4 }}>
                      {item.desc}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            {/* Title & Code */}
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '16px', marginBottom: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Assessment Title *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. CSL Technical Diagnostic — Batch 2026"
                  value={createForm.title}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCreateForm((prev) => ({
                      ...prev,
                      title: val,
                      code: createUseCustomCode ? prev.code : generateCodeFromTitle(val, 20),
                    }));
                  }}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                  <label style={{ fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                    Assessment Code *
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: '#0052CC', cursor: 'pointer', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={createUseCustomCode}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setCreateUseCustomCode(checked);
                        if (!checked) {
                          setCreateForm((prev) => ({ ...prev, code: generateCodeFromTitle(prev.title, 20) }));
                        }
                      }}
                      style={{ accentColor: '#0052CC', cursor: 'pointer' }}
                    />
                    Custom
                  </label>
                </div>
                <input
                  type="text"
                  required
                  placeholder="CSL-DIAG-01"
                  value={createForm.code}
                  onChange={(e) => setCreateForm({ ...createForm, code: e.target.value.toUpperCase() })}
                  style={{
                    width: '100%',
                    padding: '10px 14px',
                    borderRadius: '8px',
                    border: '1px solid #CBD5E1',
                    fontSize: '14px',
                    fontFamily: 'monospace',
                    boxSizing: 'border-box',
                    textTransform: 'uppercase',
                    backgroundColor: createUseCustomCode ? '#FFFFFF' : '#F8FAFC',
                  }}
                />
              </div>
            </div>

            {/* PDF File Picker (if PDF mode) */}
            {createDeliveryMode === 'PDF_CODING' && (
              <div style={{ marginBottom: '16px', padding: '14px', borderRadius: '10px', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#1E40AF', marginBottom: '6px' }}>
                  Upload PDF Question Paper *
                </label>
                <input
                  type="file"
                  accept="application/pdf"
                  onChange={(e) => setCreatePdfFile(e.target.files?.[0] || null)}
                  style={{ fontSize: '13px' }}
                />
                <span style={{ fontSize: '11px', color: '#64748B', display: 'block', marginTop: '4px' }}>
                  Candidates will view this PDF document during their examination round.
                </span>
                <div style={{ marginTop: '12px' }}>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#1E40AF', marginBottom: '6px' }}>
                    Total Assessment Marks *
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={createPdfTotalMarks}
                    onChange={(e) => setCreatePdfTotalMarks(Number(e.target.value))}
                    style={{ width: '180px', padding: '8px 12px', borderRadius: '8px', border: '1px solid #93C5FD', fontSize: '14px', backgroundColor: '#FFFFFF' }}
                  />
                </div>
              </div>
            )}

            {/* Duration & Passing Criteria */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '16px', marginBottom: '16px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Duration (Minutes) *
                </label>
                <input
                  type="number"
                  min={1}
                  value={createForm.duration_minutes}
                  onChange={(e) => setCreateForm({ ...createForm, duration_minutes: Number(e.target.value) })}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Passing Cutoff Marks (Optional)
                </label>
                <input
                  type="number"
                  min={0}
                  placeholder="e.g. 50"
                  value={createForm.passing_cutoff_marks}
                  onChange={(e) => setCreateForm({ ...createForm, passing_cutoff_marks: e.target.value === '' ? '' : Number(e.target.value) })}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Passing Percentage (Optional)
                </label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  placeholder="e.g. 60%"
                  value={createForm.passing_percentage}
                  onChange={(e) => setCreateForm({ ...createForm, passing_percentage: e.target.value === '' ? '' : Number(e.target.value) })}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                />
              </div>
            </div>

            {/* Candidate Instructions */}
            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                Candidate Instructions & Description
              </label>
              <textarea
                rows={3}
                placeholder="Guidelines presented to candidates on their instruction screen before starting..."
                value={createForm.description}
                onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
                style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px', boxSizing: 'border-box', resize: 'vertical' }}
              />
            </div>

            {/* Safe Exam Browser (SEB) Toggle */}
            <div style={{ marginBottom: '20px', padding: '14px', borderRadius: '10px', backgroundColor: '#FFFBEB', border: '1px solid #FDE68A' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={createForm.is_seb_required}
                  onChange={(e) => setCreateForm({ ...createForm, is_seb_required: e.target.checked })}
                  style={{ width: '18px', height: '18px', accentColor: '#D97706', cursor: 'pointer' }}
                />
                <div>
                  <strong style={{ fontSize: '13px', color: '#92400E', display: 'block' }}>
                    🛡️ Enforce Safe Exam Browser (SEB)
                  </strong>
                  <span style={{ fontSize: '11px', color: '#B45309' }}>
                    Require candidates to launch this exam exclusively through Safe Exam Browser with BEK verification.
                  </span>
                </div>
              </label>
            </div>

            {/* Drive Association & Hierarchy */}
            <div style={{ marginBottom: '24px', padding: '16px', borderRadius: '12px', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#0F172A', margin: 0 }}>
                  Drive Association & Institutional Scope
                </label>
                <button
                  type="button"
                  onClick={() => handleOpenInlineDriveModal('create')}
                  data-testid="wizard-create-drive-btn"
                  style={{
                    padding: '6px 12px',
                    borderRadius: '8px',
                    border: '1px solid #0D52D6',
                    backgroundColor: '#EFF6FF',
                    color: '#0D52D6',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  + Create New Drive
                </button>
              </div>
              <div style={{ display: 'flex', gap: '20px', marginBottom: '12px', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="wizardDriveMode"
                    checked={createIsStandalone}
                    onChange={() => {
                      setCreateIsStandalone(true);
                      setCreateSelectedDriveIds([]);
                    }}
                  />
                  <span>Standalone Assessment (Independent)</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                  <input
                    type="radio"
                    name="wizardDriveMode"
                    checked={!createIsStandalone}
                    onChange={() => setCreateIsStandalone(false)}
                  />
                  <span>Assign to Recruitment Drive(s)</span>
                </label>
              </div>

              {!createIsStandalone && (
                <div style={{ marginTop: '10px' }}>
                  {createSelectedDriveIds.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }}>
                      {createSelectedDriveIds.map((dId) => {
                        const dObj = availableDrives.find((item) => item.id === dId);
                        if (!dObj) return null;
                        return (
                          <span
                            key={dId}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '4px 10px',
                              borderRadius: '999px',
                              backgroundColor: '#DBEAFE',
                              color: '#1E40AF',
                              fontSize: '12px',
                              fontWeight: 700,
                            }}
                          >
                            <span>[{dObj.code}] {dObj.name}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setCreateSelectedDriveIds((prev) => prev.filter((id) => id !== dId))
                              }
                              style={{ background: 'none', border: 'none', color: '#1E3A8A', cursor: 'pointer', fontWeight: 900, padding: 0 }}
                              title="Remove drive"
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  <label style={{ display: 'block', fontSize: '12px', color: '#64748B', marginBottom: '6px' }}>
                    Select Participating Recruitment Drive(s):
                  </label>
                  {availableDrives.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '12px', color: '#64748B' }}>
                      No active drives found. Click <strong>+ Create New Drive</strong> above to create one without leaving the wizard.
                    </p>
                  ) : (
                    <div style={{ border: '1px solid #CBD5E1', borderRadius: '8px', padding: '8px', maxHeight: '140px', overflowY: 'auto', backgroundColor: '#FFFFFF', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                      {availableDrives.map((d) => {
                        const isChecked = createSelectedDriveIds.includes(d.id);
                        return (
                          <label key={d.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 6px', fontSize: '12.5px', cursor: 'pointer', borderRadius: '6px', backgroundColor: isChecked ? '#EFF6FF' : 'transparent' }}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setCreateSelectedDriveIds((prev) => (prev.includes(d.id) ? prev : [...prev, d.id]));
                                } else {
                                  setCreateSelectedDriveIds((prev) => prev.filter((id) => id !== d.id));
                                }
                              }}
                            />
                            <strong style={{ color: '#0052CC' }}>[{d.code}]</strong>
                            <span style={{ color: '#0F172A', fontWeight: 600 }}>{d.name}</span>
                            <span style={{ fontSize: '11px', color: '#64748B' }}>
                              ({d.visibility}{d.drive_code ? ` • Code: ${d.drive_code}` : ''})
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <div style={{ fontSize: '11px', color: '#64748B', marginTop: '8px' }}>
                ℹ Participating colleges are managed at the Drive level. Standalone assessments can be linked to drives at any time.
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setShowWizardCancelModal(true)}
                style={{
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  padding: '12px 22px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!createForm.title.trim()) {
                    setCreateError('Assessment title is required.');
                    return;
                  }
                  if (!createForm.code.trim()) {
                    setCreateError('Assessment code is required.');
                    return;
                  }
                  setCreateError('');
                  setWizardStep(2);
                }}
                style={{
                  backgroundColor: '#0D52D6',
                  color: '#FFFFFF',
                  padding: '12px 28px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Next: Questions & Pools →
              </button>
            </div>
          </div>
        )}

        {/* ─── STEP 2: QUESTIONS & POOLS ─── */}
        {wizardStep === 2 && (
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1px solid #E2E8F0', padding: '32px', boxShadow: '0 4px 12px rgba(0,0,0,0.03)' }}>
            <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 4px 0' }}>
              Step 2: Sections & Question Pool Allocation
            </h2>
            <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 24px 0' }}>
              Configure independent sections, allocate question quotas, and select reusable Question Pools.
            </p>

            {createDeliveryMode === 'PDF_CODING' ? (
              <div style={{ padding: '24px', backgroundColor: '#EFF6FF', borderRadius: '12px', textAlign: 'center', marginBottom: '24px' }}>
                <p style={{ fontSize: '14px', color: '#1E40AF', fontWeight: 600, margin: 0 }}>
                  📄 In PDF Paper Mode, all problem statements are contained inside your uploaded question paper PDF. Dynamic section questions are not required.
                </p>
              </div>
            ) : (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                  <strong style={{ fontSize: '14px', color: '#0F172A' }}>Configured Sections ({createSections.length})</strong>
                  <button
                    type="button"
                    onClick={() => {
                      setInlineSectionTarget('create');
                      setInlineSectionError('');
                      setShowInlineSectionModal(true);
                    }}
                    style={{
                      padding: '6px 12px',
                      backgroundColor: '#EEF2FF',
                      color: '#3730A3',
                      border: '1px solid #C7D2FE',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    + Define New Section
                  </button>
                </div>

                {createSections.length === 0 ? (
                  <div style={{ padding: '24px', textAlign: 'center', backgroundColor: '#F8FAFC', borderRadius: '10px', border: '1px dashed #CBD5E1', marginBottom: '16px', color: '#64748B', fontSize: '13px' }}>
                    No sections added yet. Select a section from your library below to configure question quotas.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '16px' }}>
                    {createSections.map((sec, idx) => (
                      <div
                        key={sec.section_id}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '2fr 1fr 1fr 36px',
                          gap: '12px',
                          alignItems: 'center',
                          backgroundColor: '#F8FAFC',
                          padding: '12px 16px',
                          borderRadius: '10px',
                          border: '1px solid #E2E8F0',
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 800, fontSize: '13px', color: '#0F172A' }}>{sec.name}</div>
                          <span style={{ fontSize: '11px', color: '#3730A3', fontWeight: 600 }}>{sec.code}</span>
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '11px', color: '#64748B', fontWeight: 600 }}>Question Count</label>
                          <input
                            type="number"
                            min={1}
                            value={sec.question_count}
                            onChange={(e) => {
                              const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setCreateSections((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, question_count: val } : s))
                              );
                            }}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '11px', color: '#64748B', fontWeight: 600 }}>Marks/Q</label>
                          <input
                            type="number"
                            min={1}
                            value={sec.marks_per_question}
                            onChange={(e) => {
                              const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setCreateSections((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, marks_per_question: val } : s))
                              );
                            }}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setCreateSections((prev) => prev.filter((_, i) => i !== idx))}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#EF4444',
                            fontSize: '18px',
                            cursor: 'pointer',
                          }}
                          title="Remove section"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Add Section Dropdown */}
                <div style={{ marginBottom: '24px' }}>
                  <select
                    onChange={(e) => {
                      const selectedId = parseInt(e.target.value, 10);
                      if (!selectedId) return;
                      const match = availableSections.find((s) => s.id === selectedId);
                      if (match && !createSections.some((s) => s.section_id === match.id)) {
                        setCreateSections((prev) => [
                          ...prev,
                          {
                            section_id: match.id,
                            name: match.name,
                            code: match.code,
                            question_count: 10,
                            marks_per_question: 1,
                          },
                        ]);
                      }
                      e.target.value = '';
                    }}
                    defaultValue=""
                    style={{
                      width: '100%',
                      padding: '10px 14px',
                      borderRadius: '8px',
                      border: '1px solid #CBD5E1',
                      fontSize: '13px',
                      backgroundColor: '#FFFFFF',
                    }}
                  >
                    <option value="">+ Add Section from Library...</option>
                    {availableSections
                      .filter((s) => !createSections.some((cs) => cs.section_id === s.id))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.code}) — {s.question_count ?? 0} questions in bank
                        </option>
                      ))}
                  </select>
                </div>

                {/* Question Pools Selection */}
                <div style={{ padding: '16px', borderRadius: '12px', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', marginBottom: '20px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <strong style={{ fontSize: '13px', color: '#0F172A', margin: 0 }}>
                      Link Existing Question Pools
                    </strong>
                  </div>
                  <span style={{ fontSize: '12px', color: '#64748B', display: 'block', marginBottom: '12px' }}>
                    Select existing independent question pools to source questions for this assessment. Author or edit questions in the Question Bank or Question Pools sections.
                  </span>
                  {wizardFilteredPools.length === 0 ? (
                    <div style={{ fontSize: '12px', color: '#94A3B8' }}>No {createDeliveryMode === 'CODING' ? 'coding' : createDeliveryMode === 'MCQ' ? 'MCQ' : ''} question pools found. Questions will be sampled from the central bank.</div>
                  ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px', maxHeight: '140px', overflowY: 'auto' }}>
                      {wizardFilteredPools.map((pool) => {
                        const isChecked = createForm.selected_pool_ids.includes(pool.id);
                        return (
                          <label key={pool.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px', borderRadius: '6px', backgroundColor: '#FFFFFF', border: '1px solid #E2E8F0', fontSize: '12px', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setCreateForm({ ...createForm, selected_pool_ids: [...createForm.selected_pool_ids, pool.id] });
                                } else {
                                  setCreateForm({ ...createForm, selected_pool_ids: createForm.selected_pool_ids.filter((id) => id !== pool.id) });
                                }
                              }}
                            />
                            <div>
                              <strong style={{ color: '#0D52D6' }}>{pool.name}</strong>
                              <span
                                style={{
                                  marginLeft: '6px',
                                  padding: '1px 6px',
                                  borderRadius: '9999px',
                                  fontSize: '10px',
                                  fontWeight: 800,
                                  backgroundColor:
                                    pool.question_type === 'CODING'
                                      ? '#E0F2FE'
                                      : pool.question_type === 'MCQ'
                                      ? '#EFF6FF'
                                      : '#FEF3C7',
                                  color:
                                    pool.question_type === 'CODING'
                                      ? '#0369A1'
                                      : pool.question_type === 'MCQ'
                                      ? '#1455B8'
                                      : '#92400E',
                                }}
                              >
                                {pool.question_type || (pool.is_mixed ? 'MIXED' : 'UNSET')}
                              </span>
                              <span style={{ color: '#64748B', marginLeft: '4px' }}>({pool.questions_count ?? 0} Qs)</span>
                              {Array.isArray(pool.section_breakdown) && pool.section_breakdown.length > 0 && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: '4px' }}>
                                  {pool.section_breakdown.map((sb) => (
                                    <span
                                      key={sb.section_id}
                                      style={{
                                        fontSize: '10px',
                                        fontWeight: 700,
                                        padding: '1px 5px',
                                        borderRadius: '4px',
                                        backgroundColor: '#EFF6FF',
                                        color: '#1D4ED8',
                                      }}
                                    >
                                      {sb.section_name}: {sb.question_count}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}

                  {createForm.selected_pool_ids.length > 0 && (
                    <div
                      data-testid="wizard-pool-mapping-table"
                      style={{
                        marginTop: '14px',
                        paddingTop: '12px',
                        borderTop: '1px solid #CBD5E1',
                      }}
                    >
                      <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0B2E6F', marginBottom: '6px' }}>
                        Source Section -&gt; Assessment Section Mapping
                      </div>
                      <div style={{ fontSize: '11.5px', color: '#64748B', marginBottom: '8px' }}>
                        Choose which assessment section each inherited pool group contributes to. Overlapping pools are automatically deduplicated.
                      </div>
                      <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', backgroundColor: '#FFFFFF', borderRadius: '8px' }}>
                          <thead>
                            <tr style={{ backgroundColor: '#F1F5F9', borderBottom: '1px solid #E2E8F0' }}>
                              <th style={{ padding: '7px 10px', textAlign: 'left', color: '#475569' }}>Pool</th>
                              <th style={{ padding: '7px 10px', textAlign: 'left', color: '#475569' }}>Source Group</th>
                              <th style={{ padding: '7px 10px', textAlign: 'left', color: '#475569' }}>Available</th>
                              <th style={{ padding: '7px 10px', textAlign: 'left', color: '#475569' }}>Target Assessment Section</th>
                            </tr>
                          </thead>
                          <tbody>
                            {createForm.selected_pool_ids.flatMap((poolId) => {
                              const poolObj = availableQuestionPools.find((p) => p.id === poolId);
                              if (!poolObj || !poolObj.section_breakdown?.length) return [];
                              return poolObj.section_breakdown.map((sb) => {
                                const key = `${poolId}::${sb.section_id}`;
                                const currentTarget = wizardPoolMappings[key]?.target_section_id ?? sb.section_id;
                                const wizardTargetOpts = Array.from(
                                  new Map(
                                    [
                                      ...createSections.map((cs) => ({ id: cs.section_id, name: cs.name, code: cs.code })),
                                      ...availableSections.map((as) => ({ id: as.id, name: as.name, code: as.code })),
                                    ].map((opt) => [opt.id, opt])
                                  ).values()
                                );
                                return (
                                  <tr key={key} style={{ borderBottom: '1px solid #F1F5F9' }}>
                                    <td style={{ padding: '7px 10px', fontWeight: 700, color: '#0F172A' }}>{poolObj.name}</td>
                                    <td style={{ padding: '7px 10px' }}>
                                      <span style={{ backgroundColor: '#EFF6FF', color: '#1D4ED8', padding: '2px 6px', borderRadius: '4px', fontWeight: 700, fontSize: '11px' }}>
                                        {sb.section_name} ({sb.section_code})
                                      </span>
                                    </td>
                                    <td style={{ padding: '7px 10px', fontWeight: 700, color: '#0B2E6F' }}>{sb.question_count} Qs</td>
                                    <td style={{ padding: '7px 10px' }}>
                                      <select
                                        value={currentTarget}
                                        onChange={(e) => {
                                          const targetId = Number(e.target.value);
                                          setWizardPoolMappings((prev) => ({
                                            ...prev,
                                            [key]: {
                                              target_section_id: targetId,
                                              is_enabled: true,
                                              question_quota: prev[key]?.question_quota || '',
                                            },
                                          }));
                                          if (!createSections.some((cs) => cs.section_id === targetId)) {
                                            const secMeta = availableSections.find((s) => s.id === targetId);
                                            if (secMeta) {
                                              setCreateSections((prev) => [
                                                ...prev,
                                                {
                                                  section_id: secMeta.id,
                                                  name: secMeta.name,
                                                  code: secMeta.code,
                                                  question_count: Math.min(5, sb.question_count || 5),
                                                  marks_per_question: poolObj.question_type === 'CODING' ? 10 : 1,
                                                },
                                              ]);
                                            }
                                          }
                                        }}
                                        style={{ padding: '4px 8px', borderRadius: '5px', border: '1px solid #CBD5E1', fontSize: '12px', backgroundColor: '#FFFFFF' }}
                                      >
                                        {wizardTargetOpts.map((opt) => (
                                          <option key={opt.id} value={opt.id}>
                                            {opt.name} ({opt.code})
                                          </option>
                                        ))}
                                      </select>
                                    </td>
                                  </tr>
                                );
                              });
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setWizardStep(1)}
                style={{
                  backgroundColor: '#F1F5F9',
                  color: '#475569',
                  padding: '12px 20px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ← Back: Details
              </button>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={() => setShowWizardCancelModal(true)}
                  style={{
                    backgroundColor: '#FFFFFF',
                    color: '#475569',
                    padding: '12px 22px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    fontSize: '14px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                  if (createDeliveryMode !== 'PDF_CODING' && createSections.length === 0) {
                    setCreateError('Please configure at least one section for this assessment.');
                    return;
                  }
                  setCreateError('');
                  setWizardStep(3);
                }}
                style={{
                  backgroundColor: '#0D52D6',
                  color: '#FFFFFF',
                  padding: '12px 28px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Next: Marks & Rules →
              </button>
              </div>
            </div>
          </div>
        )}

        {/* ─── STEP 3: MARKS & RULES ─── */}
        {wizardStep === 3 && (
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1px solid #E2E8F0', padding: '32px', boxShadow: '0 4px 12px rgba(0,0,0,0.03)' }}>
            <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 4px 0' }}>
              Step 3: Scoring & Proctoring Rules
            </h2>
            <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 24px 0' }}>
              Review total marks calculation, tab switch warning thresholds, and submission policies.
            </p>

            {/* Total Marks Pill */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '16px', marginBottom: '24px' }}>
              <div style={{ padding: '16px', borderRadius: '12px', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE' }}>
                <span style={{ fontSize: '12px', color: '#1E40AF', fontWeight: 700, textTransform: 'uppercase' }}>
                  Total Questions
                </span>
                <div style={{ fontSize: '26px', fontWeight: 900, color: '#1D4ED8', marginTop: '4px' }}>
                  {totalWizardQuestions} Questions
                </div>
              </div>

              <div style={{ padding: '16px', borderRadius: '12px', backgroundColor: '#F0FDF4', border: '1px solid #BBF7D0' }}>
                <span style={{ fontSize: '12px', color: '#166534', fontWeight: 700, textTransform: 'uppercase' }}>
                  Computed Total Marks
                </span>
                <div style={{ fontSize: '26px', fontWeight: 900, color: '#15803D', marginTop: '4px' }}>
                  {totalWizardMarks} Marks
                </div>
              </div>
            </div>

            {/* Proctoring Constraints */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '20px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Permitted Tab Switch Warnings
                </label>
                <input
                  type="number"
                  min={1}
                  value={createForm.max_tab_switches_warning}
                  onChange={(e) => setCreateForm({ ...createForm, max_tab_switches_warning: Number(e.target.value) })}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                />
                <span style={{ fontSize: '11px', color: '#64748B', marginTop: '4px', display: 'block' }}>
                  Default: 2 warnings (exceeding limit auto-submits attempt).
                </span>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Max Permitted Attempts
                </label>
                <input
                  type="number"
                  min={1}
                  value={createForm.max_attempts}
                  onChange={(e) => setCreateForm({ ...createForm, max_attempts: Number(e.target.value) })}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                />
              </div>
            </div>

            {/* Auto Submit & Close Policy */}
            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: 'pointer', marginBottom: '14px' }}>
                <input
                  type="checkbox"
                  checked={createForm.auto_submit_on_tab_limit}
                  onChange={(e) => setCreateForm({ ...createForm, auto_submit_on_tab_limit: e.target.checked })}
                  style={{ width: '18px', height: '18px', accentColor: '#0D52D6', cursor: 'pointer' }}
                />
                <span style={{ fontSize: '13px', fontWeight: 600, color: '#1E293B' }}>
                  Auto-submit assessment attempt when tab switch warning limit is reached
                </span>
              </label>

              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Assessment Close Policy
                </label>
                <select
                  value={createForm.close_policy}
                  onChange={(e) => setCreateForm({ ...createForm, close_policy: e.target.value as any })}
                  style={{ width: '100%', padding: '10px 14px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '14px', backgroundColor: '#FFFFFF' }}
                >
                  <option value="ALLOW_FINISH">Allow in-progress candidate attempts to complete normally</option>
                  <option value="STRICT_CUTOFF">Strict cutoff (terminate active candidate attempts immediately)</option>
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setWizardStep(2)}
                style={{
                  backgroundColor: '#F1F5F9',
                  color: '#475569',
                  padding: '12px 20px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ← Back: Questions
              </button>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={() => setShowWizardCancelModal(true)}
                  style={{
                    backgroundColor: '#FFFFFF',
                    color: '#475569',
                    padding: '12px 22px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    fontSize: '14px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCreateError('');
                    setWizardStep(4);
                  }}
                style={{
                  backgroundColor: '#0D52D6',
                  color: '#FFFFFF',
                  padding: '12px 28px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Next: Preview →
              </button>
              </div>
            </div>
          </div>
        )}

        {/* ─── STEP 4: PREVIEW ─── */}
        {wizardStep === 4 && (
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1px solid #E2E8F0', padding: '32px', boxShadow: '0 4px 12px rgba(0,0,0,0.03)' }}>
            <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 4px 0' }}>
              Step 4: Candidate Experience Preview
            </h2>
            <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 24px 0' }}>
              Visual mockup of how candidates will see and experience this assessment round.
            </p>

            {/* Candidate View Card Mockup */}
            <div
              style={{
                backgroundColor: '#FAF7F3',
                borderRadius: '16px',
                border: '1px solid rgba(245, 184, 61, 0.4)',
                padding: '24px',
                marginBottom: '24px',
                boxShadow: '0 8px 24px -4px rgba(11, 46, 111, 0.06)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                    <span style={{ backgroundColor: '#0B2E6F', color: '#FFD45C', fontSize: '11px', fontWeight: 800, padding: '2px 8px', borderRadius: '4px' }}>
                      CSL
                    </span>
                    <span style={{ fontSize: '12px', fontWeight: 700, color: '#1455B8', textTransform: 'uppercase' }}>
                      {createForm.code || 'CODE-PENDING'}
                    </span>
                    <span style={{ fontSize: '11px', fontWeight: 700, backgroundColor: '#EFF6FF', color: '#1E40AF', padding: '2px 8px', borderRadius: '4px' }}>
                      {createDeliveryMode}
                    </span>
                    {createForm.is_seb_required && (
                      <span style={{ fontSize: '11px', fontWeight: 700, backgroundColor: '#FEF3C7', color: '#92400E', padding: '2px 8px', borderRadius: '4px' }}>
                        🛡️ SEB Enforced
                      </span>
                    )}
                  </div>
                  <h3 style={{ fontSize: '20px', fontWeight: 900, color: '#0B2E6F', margin: 0 }}>
                    {createForm.title || 'Untitled Assessment'}
                  </h3>
                </div>

                <span style={{ fontSize: '12px', fontWeight: 700, color: '#15803D', backgroundColor: '#DCFCE7', padding: '4px 10px', borderRadius: '6px' }}>
                  DRAFT STATE
                </span>
              </div>

              {/* Metrics */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px', marginBottom: '16px' }}>
                <div style={{ backgroundColor: '#FFFFFF', padding: '12px', borderRadius: '8px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                  <span style={{ fontSize: '10px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>Duration</span>
                  <div style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A' }}>{createForm.duration_minutes} Mins</div>
                </div>
                <div style={{ backgroundColor: '#FFFFFF', padding: '12px', borderRadius: '8px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                  <span style={{ fontSize: '10px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>Questions</span>
                  <div style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A' }}>{totalWizardQuestions} Qs</div>
                </div>
                <div style={{ backgroundColor: '#FFFFFF', padding: '12px', borderRadius: '8px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                  <span style={{ fontSize: '10px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>Total Marks</span>
                  <div style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A' }}>{totalWizardMarks} Marks</div>
                </div>
                <div style={{ backgroundColor: '#FFFFFF', padding: '12px', borderRadius: '8px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                  <span style={{ fontSize: '10px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>Passing Criteria</span>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0F172A' }}>
                    {createForm.passing_cutoff_marks ? `${createForm.passing_cutoff_marks} Marks` : createForm.passing_percentage ? `${createForm.passing_percentage}%` : 'Standard'}
                  </div>
                </div>
              </div>

              {/* Section Breakdown Preview */}
              {createSections.length > 0 && (
                <div style={{ backgroundColor: '#FFFFFF', borderRadius: '10px', padding: '12px 16px', border: '1px solid #E2E8F0' }}>
                  <strong style={{ fontSize: '12px', color: '#0F172A', display: 'block', marginBottom: '6px' }}>Section Breakdown:</strong>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                    {createSections.map((s, idx) => (
                      <span key={idx} style={{ fontSize: '12px', padding: '3px 8px', borderRadius: '4px', backgroundColor: '#EFF6FF', color: '#1D4ED8', fontWeight: 600 }}>
                        {s.name} ({s.question_count} Qs, {s.question_count * s.marks_per_question} marks)
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setWizardStep(3)}
                style={{
                  backgroundColor: '#F1F5F9',
                  color: '#475569',
                  padding: '12px 20px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ← Back: Marks & Rules
              </button>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={() => setShowWizardCancelModal(true)}
                  style={{
                    backgroundColor: '#FFFFFF',
                    color: '#475569',
                    padding: '12px 22px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    fontSize: '14px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => setWizardStep(5)}
                style={{
                  backgroundColor: '#0D52D6',
                  color: '#FFFFFF',
                  padding: '12px 28px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Next: Review & Confirm →
              </button>
              </div>
            </div>
          </div>
        )}

        {/* ─── STEP 5: REVIEW & FINALIZE ─── */}
        {wizardStep === 5 && (
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1px solid #E2E8F0', padding: '32px', boxShadow: '0 4px 12px rgba(0,0,0,0.03)' }}>
            <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 4px 0' }}>
              Step 5: Pre-Flight Review & Confirmation
            </h2>
            <p style={{ fontSize: '13px', color: '#64748B', margin: '0 0 24px 0' }}>
              Verify all configured parameters before finalizing assessment creation.
            </p>

            {/* Checklist */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '24px' }}>
              <div style={{ padding: '12px 16px', borderRadius: '10px', backgroundColor: '#F0FDF4', border: '1px solid #BBF7D0', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ color: '#15803D', fontWeight: 900 }}>✓</span>
                <div>
                  <strong style={{ fontSize: '13px', color: '#15803D' }}>Assessment Identity</strong>
                  <div style={{ fontSize: '12px', color: '#166534' }}>
                    Title: <strong>{createForm.title}</strong> · Code: <strong>{createForm.code}</strong> · Mode: <strong>{createDeliveryMode}</strong>
                  </div>
                </div>
              </div>

              <div style={{ padding: '12px 16px', borderRadius: '10px', backgroundColor: '#F0FDF4', border: '1px solid #BBF7D0', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ color: '#15803D', fontWeight: 900 }}>✓</span>
                <div>
                  <strong style={{ fontSize: '13px', color: '#15803D' }}>Structure & Scoring</strong>
                  <div style={{ fontSize: '12px', color: '#166534' }}>
                    {totalWizardQuestions} Questions · {totalWizardMarks} Total Marks · Duration: {createForm.duration_minutes} Mins
                  </div>
                </div>
              </div>

              <div style={{ padding: '12px 16px', borderRadius: '10px', backgroundColor: '#F0FDF4', border: '1px solid #BBF7D0', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ color: '#15803D', fontWeight: 900 }}>✓</span>
                <div>
                  <strong style={{ fontSize: '13px', color: '#15803D' }}>Drive Scope & Hierarchy</strong>
                  <div style={{ fontSize: '12px', color: '#166534' }}>
                    {createIsStandalone ? 'Standalone Assessment (Independent)' : `Assigned to Drive #${createSelectedDriveIds[0] || 'Unknown'}`}
                  </div>
                </div>
              </div>

              <div style={{ padding: '12px 16px', borderRadius: '10px', backgroundColor: '#F0FDF4', border: '1px solid #BBF7D0', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ color: '#15803D', fontWeight: 900 }}>✓</span>
                <div>
                  <strong style={{ fontSize: '13px', color: '#15803D' }}>Integrity & Security Deterrents</strong>
                  <div style={{ fontSize: '12px', color: '#166534' }}>
                    Tab Switches Limit: {createForm.max_tab_switches_warning} · SEB Required: {createForm.is_seb_required ? 'Yes' : 'No'}
                  </div>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setWizardStep(4)}
                disabled={createSubmitting}
                style={{
                  backgroundColor: '#F1F5F9',
                  color: '#475569',
                  padding: '12px 20px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ← Back: Preview
              </button>
              <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={() => setShowWizardCancelModal(true)}
                  disabled={createSubmitting}
                  style={{
                    backgroundColor: '#FFFFFF',
                    color: '#475569',
                    padding: '12px 22px',
                    borderRadius: '10px',
                    border: '1px solid #CBD5E1',
                    fontSize: '14px',
                    fontWeight: 600,
                    cursor: createSubmitting ? 'not-allowed' : 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => handleCreateSubmit()}
                disabled={createSubmitting}
                style={{
                  backgroundColor: '#0D52D6',
                  color: '#FFFFFF',
                  padding: '14px 36px',
                  borderRadius: '10px',
                  border: 'none',
                  fontSize: '15px',
                  fontWeight: 800,
                  cursor: createSubmitting ? 'wait' : 'pointer',
                  boxShadow: '0 4px 14px rgba(13,82,214,0.3)',
                }}
              >
                {createSubmitting ? 'Creating Assessment...' : 'Create Assessment Round'}
              </button>
              </div>
            </div>
          </div>
        )}

        {/* ─── STEP 6: CONFIRMATION & ACTIONS ─── */}
        {wizardStep === 6 && createdAssessmentInfo && (
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '16px', border: '1px solid #E2E8F0', padding: '40px 32px', textAlign: 'center', boxShadow: '0 6px 20px rgba(0,0,0,0.04)' }}>
            <div style={{ width: '64px', height: '64px', borderRadius: '50%', backgroundColor: '#DCFCE7', color: '#15803D', fontSize: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
              ✓
            </div>

            <h2 style={{ fontSize: '24px', fontWeight: 900, color: '#0B2E6F', margin: '0 0 8px 0' }}>
              Assessment Created Successfully!
            </h2>
            <p style={{ fontSize: '14px', color: '#64748B', maxWidth: '500px', margin: '0 auto 24px', lineHeight: 1.5 }}>
              Your assessment <strong>"{createdAssessmentInfo.title}"</strong> ({createdAssessmentInfo.code}) has been created in DRAFT state.
            </p>

            <div style={{ display: 'flex', justifyContent: 'center', gap: '14px', flexWrap: 'wrap' }}>
              {/* Isolated Test Simulation */}
              <button
                type="button"
                onClick={() => handleTestRun(createdAssessmentInfo.id)}
                disabled={runningTestSimulation === createdAssessmentInfo.id}
                style={{
                  padding: '12px 24px',
                  borderRadius: '10px',
                  border: 'none',
                  backgroundColor: '#4338CA',
                  color: '#FFFFFF',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: runningTestSimulation === createdAssessmentInfo.id ? 'wait' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  boxShadow: '0 2px 8px rgba(67,56,202,0.3)',
                }}
              >
                🧪 {runningTestSimulation === createdAssessmentInfo.id ? 'Launching...' : 'Run Simulation Test'}
              </button>

              {/* SEB Config Download if required */}
              {createdAssessmentInfo.is_seb_required && (
                <button
                  type="button"
                  onClick={() => downloadAdminAssessmentSebConfig(createdAssessmentInfo.id, `${createdAssessmentInfo.code}.seb`)}
                  style={{
                    padding: '12px 20px',
                    borderRadius: '10px',
                    border: '1px solid #D97706',
                    backgroundColor: '#FEF3C7',
                    color: '#92400E',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  🛡️ Download .seb Config
                </button>
              )}

              {/* Manage Question Pool */}
              <button
                type="button"
                onClick={() => {
                  setIsCreatingWizard(false);
                  onNavigateToQuestions?.(createdAssessmentInfo.id);
                }}
                style={{
                  padding: '12px 20px',
                  borderRadius: '10px',
                  border: '1px solid #0D52D6',
                  backgroundColor: '#EFF6FF',
                  color: '#0D52D6',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                📂 Manage Question Pool
              </button>

              {/* Return to Drive Workspace if originating from a Drive (Phase 3) */}
              {(searchParams.get('driveId') || (createSelectedDriveIds && createSelectedDriveIds.length > 0)) && (
                <button
                  type="button"
                  onClick={() => {
                    const targetDriveId = searchParams.get('driveId') || createSelectedDriveIds[0];
                    setIsCreatingWizard(false);
                    setSearchParams({ tab: 'drives', driveId: targetDriveId });
                  }}
                  style={{
                    padding: '12px 20px',
                    borderRadius: '10px',
                    border: '1px solid #0052CC',
                    backgroundColor: '#EFF6FF',
                    color: '#0052CC',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  🏢 Return to Drive Workspace
                </button>
              )}

              {/* Return to Assessments */}
              <button
                type="button"
                onClick={() => {
                  setIsCreatingWizard(false);
                  setSearchParams({ tab: 'assessments' });
                }}
                style={{
                  padding: '12px 20px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  backgroundColor: '#FFFFFF',
                  color: '#334155',
                  fontSize: '14px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                📋 View Assessments Directory
              </button>
            </div>
          </div>
        )}
        {/* Inline Section & Drive Modals mounted inside wizard */}
        {renderInlineSectionModal()}
        {renderInlineDriveModal()}
        <ModalPortal isOpen={showWizardCancelModal} onClose={() => setShowWizardCancelModal(false)}>
          <div style={{ backgroundColor: '#FFFFFF', borderRadius: '14px', width: '100%', maxWidth: '440px', padding: '24px', boxShadow: '0 20px 50px rgba(0,0,0,0.2)' }}>
            <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0F172A', margin: '0 0 8px 0' }}>
              Exit Assessment Creation?
            </h3>
            <p style={{ fontSize: '14px', color: '#475569', margin: '0 0 20px 0', lineHeight: 1.5 }}>
              Are you sure you want to leave this wizard? Any unsaved changes may be lost.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setShowWizardCancelModal(false)}
                style={{
                  backgroundColor: '#F1F5F9',
                  color: '#334155',
                  padding: '10px 18px',
                  borderRadius: '8px',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Stay Here
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowWizardCancelModal(false);
                  setIsCreatingWizard(false);
                  setWizardStep(1);
                }}
                style={{
                  backgroundColor: '#DC2626',
                  color: '#FFFFFF',
                  padding: '10px 18px',
                  borderRadius: '8px',
                  border: 'none',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Exit Wizard
              </button>
            </div>
          </div>
        </ModalPortal>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      {/* ─── HEADER & ACTIONS ─────────────────────────────────────────── */}
      <SectionHeader
        title="Assessments"
        description="Create, manage, and monitor all standalone and drive-linked assessments."
        actions={
          <button
            type="button"
            onClick={handleOpenCreateModal}
            className="csl-btn-primary"
          >
            <PlusIcon size={16} color={tokens.onPrimary} />
            <span>Create New Assessment</span>
          </button>
        }
      />

      {/* ─── 4 METRIC CARDS ───────────────────────────────────────────── */}
      <section
        aria-label="Assessment metrics"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '16px',
        }}
      >
        <OdometerCard
          label="Total Assessments"
          value={totalCount}
          icon={<AssessmentsIcon size={18} />}
        />
        <OdometerCard
          label="Active / Open"
          value={openCount}
          valueTone="primary"
          subtitle={`${openCount} open now`}
          subtitleTone="success"
        />
        <OdometerCard
          label="Total Attempts"
          value={totalAttempts}
        />
        <OdometerCard
          label="Participating Colleges"
          value={colleges.length}
        />
      </section>

      {/* ─── SEARCH & FILTERING TOOLBAR ───────────────────────────────── */}
      <SearchToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search assessments by title, code, or tag..."
        filters={
          <>
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{
                padding: '8px 12px',
                borderRadius: '8px',
                border: `1px solid ${tokens.border}`,
                backgroundColor: tokens.inputBg,
                color: tokens.textPrimary,
                fontSize: '13px',
                fontWeight: 500,
                outline: 'none',
                cursor: 'pointer',
              }}
            >
              <option value="all">Status: All</option>
              <option value="OPEN">Open</option>
              <option value="READY">Ready</option>
              <option value="DRAFT">Draft</option>
              <option value="CLOSED">Closed</option>
              <option value="ARCHIVED">Archived</option>
            </select>

            <select
              aria-label="Filter by drive hierarchy"
              value={driveFilter}
              onChange={(e) => setDriveFilter(e.target.value)}
              style={{
                padding: '8px 12px',
                borderRadius: '8px',
                border: `1px solid ${tokens.border}`,
                backgroundColor: tokens.inputBg,
                color: tokens.textPrimary,
                fontSize: '13px',
                fontWeight: 500,
                outline: 'none',
                cursor: 'pointer',
                maxWidth: '240px',
              }}
            >
              <option value="ALL">All Hierarchy (Drives &amp; Standalone)</option>
              <option value="STANDALONE">Standalone Only</option>
              <option value="DRIVE">Drive Associated Only</option>
              {availableDrives.map((d) => (
                <option key={d.id} value={d.id}>
                  Drive: {d.name} ({d.code})
                </option>
              ))}
            </select>
          </>
        }
        rightSlot={
          <>
            <label
              title="Select or deselect all currently visible assessments for bulk operations"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 10px',
                borderRadius: '8px',
                border: `1px solid ${tokens.border}`,
                backgroundColor: tokens.inputBg,
                color: tokens.textSecondary,
                fontSize: '12.5px',
                fontWeight: 500,
                cursor: 'pointer',
              }}
            >
              <input
                type="checkbox"
                data-testid="assessments-select-all"
                checked={areAllVisibleAssessmentsSelected(displayedAssessments, selectedAssessmentIds)}
                ref={(el) => {
                  if (el) {
                    el.indeterminate = areSomeVisibleAssessmentsSelected(displayedAssessments, selectedAssessmentIds);
                  }
                }}
                onChange={handleToggleSelectAllAssessments}
                style={{ cursor: 'pointer', accentColor: tokens.cslBlue }}
              />
              <span>Select All ({displayedAssessments.length})</span>
            </label>

            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '3px',
                borderRadius: '8px',
                border: `1px solid ${tokens.border}`,
                backgroundColor: tokens.inputBg,
                gap: '2px',
              }}
            >
              <button
                type="button"
                onClick={() => setViewLayout('GRID')}
                title="Grid View"
                aria-label="Grid View"
                style={{
                  width: '30px',
                  height: '28px',
                  borderRadius: '6px',
                  border: viewLayout === 'GRID' ? `1px solid ${tokens.border}` : '1px solid transparent',
                  backgroundColor: viewLayout === 'GRID' ? tokens.surfaceCard : 'transparent',
                  color: viewLayout === 'GRID' ? tokens.textPrimary : tokens.textMuted,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7"></rect>
                  <rect x="14" y="3" width="7" height="7"></rect>
                  <rect x="14" y="14" width="7" height="7"></rect>
                  <rect x="3" y="14" width="7" height="7"></rect>
                </svg>
              </button>
              <button
                type="button"
                onClick={() => setViewLayout('LIST')}
                title="List View"
                aria-label="List View"
                style={{
                  width: '30px',
                  height: '28px',
                  borderRadius: '6px',
                  border: viewLayout === 'LIST' ? `1px solid ${tokens.border}` : '1px solid transparent',
                  backgroundColor: viewLayout === 'LIST' ? tokens.surfaceCard : 'transparent',
                  color: viewLayout === 'LIST' ? tokens.textPrimary : tokens.textMuted,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="8" y1="6" x2="21" y2="6"></line>
                  <line x1="8" y1="12" x2="21" y2="12"></line>
                  <line x1="8" y1="18" x2="21" y2="18"></line>
                  <line x1="3" y1="6" x2="3.01" y2="6"></line>
                  <line x1="3" y1="12" x2="3.01" y2="12"></line>
                  <line x1="3" y1="18" x2="3.01" y2="18"></line>
                </svg>
              </button>
            </div>
          </>
        }
      />

      {/* ─── BULK ACTIONS BAR ─────────────────────────────────────────── */}
      {selectedAssessmentIds.length > 0 && (
        <InformationPanel
          tone="info"
          title={`${selectedAssessmentIds.length} selected`}
          description="Rounds with existing candidate attempts will be safely archived instead of deleted."
          actions={
            <>
              <button
                type="button"
                onClick={() => setSelectedAssessmentIds([])}
                className="csl-btn-secondary"
              >
                Deselect All
              </button>
              <button
                type="button"
                onClick={handleBulkDeleteAssessments}
                disabled={bulkDeleting}
                style={{
                  padding: '7px 14px',
                  backgroundColor: tokens.danger,
                  color: '#FFFFFF',
                  border: 'none',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: bulkDeleting ? 'not-allowed' : 'pointer',
                }}
              >
                {bulkDeleting ? 'Processing...' : `Delete / Archive (${selectedAssessmentIds.length})`}
              </button>
            </>
          }
        />
      )}

      {/* ─── ASSESSMENTS DISPLAY: GRID OR LIST ────────────────────────── */}
      {loading ? (
        <CardGridSkeleton count={6} />
      ) : displayedAssessments.length === 0 ? (
        <EmptyState
          title="No Assessments Found"
          description="Try adjusting your search or filter criteria, or create your first assessment round."
          action={
            <button type="button" onClick={handleOpenCreateModal} className="csl-btn-primary">
              Create New Assessment
            </button>
          }
        />
      ) : viewLayout === 'GRID' ? (
        /* ─── COMPACT RESPONSIVE ASSESSMENT CARDS GRID (3 / 2 / 1 cols) ─── */
        <section
          aria-label="Assessment list"
          className="csl-assessment-grid"
          data-testid="assessments-responsive-grid"
        >
          {displayedAssessments.map((a: AdminAssessment) => {
            const poolSufficient = a.pool_sufficient ?? true;
            const isSelected = selectedAssessmentIds.includes(a.id);
            const lifecycleAction = getAssessmentLifecycleAction(a);
            const questionCount = getAssessmentQuestionCount(a);
            const scheduleLabel = formatAssessmentScheduleLabel(a);

            return (
              <article
                key={a.id}
                data-testid={`assessment-card-${a.id}`}
                style={{
                  backgroundColor: tokens.surfaceCard,
                  borderRadius: '10px',
                  border: `1px solid ${isSelected ? tokens.cslBlue : tokens.border}`,
                  padding: '14px 16px',
                  boxShadow: tokens.cardShadow,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '10px',
                  height: '100%',
                  minWidth: 0,
                  boxSizing: 'border-box',
                }}
              >
                {/* Header: Bulk Checkbox (selection-only) + Title + StatusBadge */}
                <header style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', minWidth: 0, flex: 1 }}>
                    <input
                      type="checkbox"
                      data-testid={`assessment-select-${a.id}`}
                      checked={isSelected}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => handleToggleSelectAssessment(a.id)}
                      aria-label={`Select ${a.title}`}
                      title="Select assessment for bulk operations"
                      style={{
                        marginTop: '3px',
                        width: '15px',
                        height: '15px',
                        flexShrink: 0,
                        cursor: 'pointer',
                        accentColor: tokens.cslBlue,
                      }}
                    />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', minWidth: 0, flex: 1 }}>
                      <h3
                        style={{
                          margin: 0,
                          fontSize: '15px',
                          fontWeight: 600,
                          color: tokens.textPrimary,
                          lineHeight: '20px',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                        }}
                      >
                        {a.title}
                      </h3>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '11px', fontFamily: tokens.monoFamily, color: tokens.textMuted }}>
                          {a.code}
                        </span>
                        <span style={{ fontSize: '11px', color: tokens.textMuted }}>•</span>
                        <span style={{ fontSize: '11px', color: tokens.textSecondary }}>{scheduleLabel}</span>
                      </div>
                    </div>
                  </div>

                  <div style={{ flexShrink: 0 }}>{getStatusBadge(a.status, a.is_open)}</div>
                </header>

                {/* Hierarchy & Delivery Mode Badges */}
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '5px' }}>
                  {a.is_standalone || !a.drives || a.drives.length === 0 ? (
                    <StatusBadge label="Standalone" variant="neutral" size="sm" />
                  ) : (
                    <StatusBadge
                      label={`Drive: ${a.drives[0].name}${a.drives.length > 1 ? ` (+${a.drives.length - 1})` : ''}`}
                      variant="info"
                      size="sm"
                    />
                  )}
                  {a.delivery_mode === 'PDF_CODING' ? (
                    <StatusBadge label="PDF Coding" variant="coding" size="sm" />
                  ) : a.sections && a.sections.length > 0 ? (
                    a.sections.slice(0, 2).map((s) => (
                      <StatusBadge
                        key={s.id || s.section_code}
                        label={s.section_name || s.section_code}
                        variant="neutral"
                        size="sm"
                      />
                    ))
                  ) : null}
                  {a.delivery_mode !== 'PDF_CODING' && (
                    <StatusBadge
                      label={poolSufficient ? 'Pool Ready' : 'Pool Low'}
                      variant={poolSufficient ? 'success' : 'warning'}
                      size="sm"
                      dot
                    />
                  )}
                </div>

                {/* Compact 4-Column Tabular Metrics Strip */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                    gap: '6px',
                    padding: '8px 0',
                    borderTop: `1px solid ${tokens.border}`,
                    borderBottom: `1px solid ${tokens.border}`,
                  }}
                >
                  <div>
                    <div style={{ fontSize: '10.5px', fontWeight: 500, color: tokens.textMuted }}>Questions</div>
                    <div className="csl-tabular" style={{ fontSize: '13px', fontWeight: 600, color: tokens.textPrimary }}>
                      {questionCount} <span style={{ fontSize: '10.5px', color: tokens.textMuted, fontWeight: 400 }}>({a.pool_questions_count || 0})</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '10.5px', fontWeight: 500, color: tokens.textMuted }}>Marks</div>
                    <div className="csl-tabular" style={{ fontSize: '13px', fontWeight: 600, color: tokens.textPrimary }}>
                      {a.total_marks || 0}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '10.5px', fontWeight: 500, color: tokens.textMuted }}>Duration</div>
                    <div className="csl-tabular" style={{ fontSize: '13px', fontWeight: 600, color: tokens.textPrimary }}>
                      {a.duration_minutes || 0}m
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '10.5px', fontWeight: 500, color: tokens.textMuted }}>Attempts</div>
                    <div className="csl-tabular" style={{ fontSize: '13px', fontWeight: 600, color: tokens.textPrimary }}>
                      {a.attempts_count || 0}
                    </div>
                  </div>
                </div>

                {/* Card Footer: Explicit Open + Explicit Lifecycle + Management Controls */}
                <footer
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      data-testid={`assessment-open-${a.id}`}
                      onClick={() => handleOpenDetail(a)}
                      className="csl-btn-primary"
                      style={{ padding: '4px 10px', fontSize: '12px' }}
                      title="View assessment details"
                      aria-label="View assessment details"
                    >
                      View
                    </button>

                    {lifecycleAction?.type === 'PREPARE' && (
                      <AsyncButton
                        size="xs"
                        variant="secondary"
                        data-testid={`assessment-lifecycle-${a.id}`}
                        isLoading={pendingLifecycleId === a.id}
                        loadingText="Verifying..."
                        onClick={() => handlePrepare(a)}
                        title={lifecycleAction.title}
                        style={{ color: tokens.cslBlue }}
                      >
                        {lifecycleAction.label}
                      </AsyncButton>
                    )}
                    {lifecycleAction?.type === 'ACTIVATE' && (
                      <AsyncButton
                        size="xs"
                        variant="success"
                        data-testid={`assessment-lifecycle-${a.id}`}
                        isLoading={pendingLifecycleId === a.id}
                        loadingText="Opening..."
                        onClick={() => handleOpen(a)}
                        title={lifecycleAction.title}
                      >
                        {lifecycleAction.label}
                      </AsyncButton>
                    )}
                    {lifecycleAction?.type === 'DEACTIVATE' && (
                      <AsyncButton
                        size="xs"
                        variant="danger"
                        data-testid={`assessment-lifecycle-${a.id}`}
                        isLoading={closing && selectedAssessment?.id === a.id}
                        loadingText="Closing..."
                        onClick={() => handleOpenCloseModal(a)}
                        title={lifecycleAction.title}
                      >
                        {lifecycleAction.label}
                      </AsyncButton>
                    )}

                    <button
                      type="button"
                      onClick={() => handleOpenEdit(a)}
                      className="csl-btn-secondary"
                      style={{ padding: '4px 8px', fontSize: '11.5px' }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenDetail(a, 'questions')}
                      className="csl-btn-secondary"
                      style={{ padding: '4px 8px', fontSize: '11.5px' }}
                    >
                      Pool
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                    {a.is_seb_required && (
                      <button
                        type="button"
                        onClick={() => downloadAdminAssessmentSebConfig(a.id, `${a.code}.seb`)}
                        className="csl-btn-secondary"
                        style={{ padding: '4px 7px', fontSize: '11px' }}
                        title="Download Safe Exam Browser (.seb) config"
                      >
                        .seb
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleTestRun(a.id)}
                      disabled={runningTestSimulation === a.id}
                      className="csl-btn-secondary"
                      style={{
                        padding: '4px 8px',
                        fontSize: '11.5px',
                        color: tokens.cslBlue,
                        cursor: runningTestSimulation === a.id ? 'wait' : 'pointer',
                      }}
                      title="Run an isolated admin simulation attempt"
                    >
                      {runningTestSimulation === a.id ? '...' : '▶ Test Run'}
                    </button>
                    {a.status !== 'ARCHIVED' && (
                      <button
                        type="button"
                        onClick={() => handleArchive(a)}
                        className="csl-btn-secondary"
                        style={{ padding: '4px 7px', fontSize: '11px', color: tokens.textMuted }}
                        title="Archive assessment"
                      >
                        Archive
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDeleteAssessment(a)}
                      className="csl-btn-secondary"
                      style={{ padding: '4px 7px', fontSize: '11px', color: tokens.danger }}
                      title="Delete assessment"
                    >
                      Del
                    </button>
                  </div>
                </footer>
              </article>
            );
          })}
        </section>
      ) : (
      <div style={{ backgroundColor: tokens.surfaceCard, borderRadius: '10px', border: `1px solid ${tokens.border}`, overflowX: 'auto', boxShadow: tokens.cardShadow }}>
        {loading ? (
          <div style={{ padding: '16px' }}>
            <TableSkeleton rows={6} columns={7} />
          </div>
        ) : displayedAssessments.length === 0 ? (
          <EmptyState
            title="No assessments found"
            description="Click Create New Assessment to configure your first round."
            style={{ border: 'none', boxShadow: 'none' }}
          />
        ) : (
          <table style={{ width: '100%', minWidth: '1040px', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13.5px' }}>
            <thead>
              <tr style={{ backgroundColor: tokens.pageBg, borderBottom: `1px solid ${tokens.border}` }}>
                <th style={{ padding: '12px 16px', width: '40px', textAlign: 'center' }}>
                  <input
                    type="checkbox"
                    checked={areAllVisibleAssessmentsSelected(displayedAssessments, selectedAssessmentIds)}
                    ref={(el) => {
                      if (el) {
                        el.indeterminate = areSomeVisibleAssessmentsSelected(displayedAssessments, selectedAssessmentIds);
                      }
                    }}
                    onChange={handleToggleSelectAllAssessments}
                    style={{ cursor: 'pointer', width: '15px', height: '15px', accentColor: tokens.cslBlue }}
                    title="Select / Deselect All Visible Assessments"
                  />
                </th>
                <th style={{ padding: '12px 16px', fontSize: '12px', fontWeight: 500, color: tokens.textSecondary, width: '120px' }}>Code</th>
                <th style={{ padding: '12px 16px', fontSize: '12px', fontWeight: 500, color: tokens.textSecondary }}>Assessment Title</th>
                <th style={{ padding: '12px 16px', fontSize: '12px', fontWeight: 500, color: tokens.textSecondary, textAlign: 'center' }}>Status</th>
                <th style={{ padding: '12px 16px', fontSize: '12px', fontWeight: 500, color: tokens.textSecondary }}>Duration &amp; Allocations</th>
                <th style={{ padding: '12px 16px', fontSize: '12px', fontWeight: 500, color: tokens.textSecondary, textAlign: 'center' }}>Colleges</th>
                <th style={{ padding: '12px 16px', fontSize: '12px', fontWeight: 500, color: tokens.textSecondary, textAlign: 'center' }}>Attempts</th>
                <th style={{ padding: '12px 16px', fontSize: '12px', fontWeight: 500, color: tokens.textSecondary, textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {displayedAssessments.map((a) => {
                const isSelected = selectedAssessmentIds.includes(a.id);
                return (
                <tr
                  key={a.id}
                  style={{
                    borderBottom: `1px solid ${tokens.border}`,
                    backgroundColor: isSelected ? tokens.cslBlueSoftBg : 'transparent',
                    transition: 'background-color 120ms ease-out',
                  }}
                  onMouseEnter={(e) => {
                    if (!isSelected) e.currentTarget.style.backgroundColor = tokens.surfaceHover;
                  }}
                  onMouseLeave={(e) => {
                    if (!isSelected) e.currentTarget.style.backgroundColor = 'transparent';
                  }}
                >
                  <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => handleToggleSelectAssessment(a.id)}
                      style={{ cursor: 'pointer', width: '15px', height: '15px', accentColor: tokens.cslBlue }}
                    />
                  </td>
                  <td style={{ padding: '14px 16px' }}>
                    <span
                      onClick={() => handleOpenDetail(a)}
                      title="Click to view assessment details"
                      style={{
                        backgroundColor: tokens.surfaceElevated,
                        color: tokens.textPrimary,
                        border: `1px solid ${tokens.border}`,
                        fontFamily: tokens.monoFamily,
                        fontWeight: 500,
                        fontSize: '12px',
                        padding: '3px 8px',
                        borderRadius: '6px',
                        cursor: 'pointer',
                      }}
                    >
                      {a.code}
                    </span>
                  </td>
                  <td style={{ padding: '14px 16px' }}>
                    <div
                      onClick={() => handleOpenDetail(a)}
                      title="Click to view assessment details and statistics"
                      style={{ fontWeight: 600, color: tokens.textPrimary, cursor: 'pointer' }}
                    >
                      {a.title}
                    </div>
                    {a.description && (
                      <div style={{ fontSize: '12px', color: tokens.textSecondary, marginTop: '2px', maxWidth: '300px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {a.description}
                      </div>
                    )}
                    {a.delivery_mode === 'PDF_CODING' && (
                      <div style={{ marginTop: '4px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <StatusBadge label="PDF Mode" variant="coding" size="sm" />
                        {a.pdf_filename && (
                          <span style={{ fontSize: '11px', color: tokens.textMuted, fontFamily: tokens.monoFamily }}>
                            {a.pdf_filename}
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                    {getStatusBadge(a.status, a.is_open)}
                  </td>
                  <td style={{ padding: '14px 16px', color: tokens.textSecondary }}>
                    <div className="csl-tabular">
                      <strong style={{ color: tokens.textPrimary }}>{a.duration_minutes}</strong> mins •{' '}
                      <strong style={{ color: tokens.textPrimary }}>{a.total_marks}</strong> marks
                    </div>
                    {a.delivery_mode === 'PDF_CODING' ? (
                      <div style={{ fontSize: '12px', color: tokens.codingText, fontWeight: 500, marginTop: '2px' }}>
                        Physical Paper Coding • On-Screen PDF
                      </div>
                    ) : (
                      <>
                        <div style={{ fontSize: '12px', color: tokens.textMuted, marginTop: '2px' }}>
                          {a.sections && a.sections.length > 0 ? (
                            a.sections.map((s) => `${s.question_count} ${s.section_name || s.section_code}`).join(' + ')
                          ) : (
                            `${a.aptitude_count} Aptitude + ${a.coding_count} Coding`
                          )}
                        </div>
                        <div style={{ fontSize: '11.5px', marginTop: '3px', color: a.pool_sufficient ? tokens.successText : tokens.warningText, fontWeight: 500 }}>
                          Pool: {a.pool_questions_count || 0} Qs ({a.pool_sufficient ? 'Sufficient' : 'Insufficient'})
                        </div>
                      </>
                    )}
                  </td>
                  <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                    <button
                      type="button"
                      onClick={() => handleOpenDetail(a, 'colleges')}
                      title="Click to edit college assignments for this assessment"
                      className="csl-btn-secondary"
                      style={{
                        padding: '4px 10px',
                        fontSize: '12px',
                        color: a.eligible_colleges_count > 0 ? tokens.cslBlueSoftText : tokens.dangerText,
                      }}
                    >
                      <span className="csl-tabular">{a.eligible_colleges_count} colleges</span>
                    </button>
                  </td>
                  <td style={{ padding: '14px 16px', textAlign: 'center' }}>
                    <div className="csl-tabular" style={{ fontWeight: 600, color: tokens.textPrimary }}>{a.attempts_count}</div>
                    <div className="csl-tabular" style={{ fontSize: '11px', color: tokens.textMuted }}>
                      {a.in_progress_count} active / {a.submitted_count} submitted
                    </div>
                  </td>
                  <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                    <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end', alignItems: 'center' }}>
                      {a.status === 'DRAFT' && (
                        <AsyncButton
                          size="xs"
                          variant="secondary"
                          isLoading={pendingLifecycleId === a.id}
                          loadingText="Verifying..."
                          onClick={() => handlePrepare(a)}
                          title="Verify question bank sufficiency and mark READY"
                          style={{ color: tokens.cslBlue }}
                        >
                          Verify &amp; Ready
                        </AsyncButton>
                      )}

                      {(a.status === 'READY' || a.status === 'SCHEDULED' || a.status === 'CLOSED') && (
                        <AsyncButton
                          size="xs"
                          variant="success"
                          isLoading={pendingLifecycleId === a.id}
                          loadingText="Opening..."
                          onClick={() => handleOpen(a)}
                          title="Open assessment for candidate attempts"
                        >
                          Open Now
                        </AsyncButton>
                      )}

                      {a.status === 'OPEN' && (
                        <AsyncButton
                          size="xs"
                          variant="danger"
                          isLoading={closing && selectedAssessment?.id === a.id}
                          loadingText="Closing..."
                          onClick={() => handleOpenCloseModal(a)}
                          title="Close assessment and stop new attempts"
                        >
                          Close
                        </AsyncButton>
                      )}

                      {a.status === 'CLOSED' && (
                        <AsyncButton
                          size="xs"
                          variant="secondary"
                          isLoading={pendingLifecycleId === a.id}
                          loadingText="Archiving..."
                          onClick={() => handleArchive(a)}
                          title="Archive assessment"
                        >
                          Archive
                        </AsyncButton>
                      )}

                      <button
                        type="button"
                        onClick={() => handleOpenDetail(a, 'overview')}
                        className="csl-btn-secondary"
                        style={{ padding: '5px 10px', fontSize: '12px' }}
                        title="View details & manage Question Pool"
                      >
                        Manage
                      </button>

                      <button
                        type="button"
                        onClick={() => handleTestRun(a.id)}
                        disabled={runningTestSimulation === a.id}
                        className="csl-btn-secondary"
                        style={{
                          padding: '5px 10px',
                          fontSize: '12px',
                          color: tokens.cslBlue,
                          cursor: runningTestSimulation === a.id ? 'wait' : 'pointer',
                        }}
                      >
                        {runningTestSimulation === a.id ? '...' : '▶ Test Run'}
                      </button>

                      {a.is_seb_required && (
                        <button
                          type="button"
                          onClick={() => downloadAdminAssessmentSebConfig(a.id, `${a.code}.seb`)}
                          title="Download Safe Exam Browser config"
                          className="csl-btn-secondary"
                          style={{
                            padding: '5px 10px',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          🛡️ .seb
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleOpenEdit(a)}
                        title="Edit assessment parameters, duration, sections, and policies"
                        className="csl-btn-secondary"
                        style={{
                          padding: '5px 10px',
                          fontSize: '12px',
                          color: tokens.warningText,
                        }}
                      >
                        Edit
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenDetail(a, 'colleges')}
                        title="Edit College Assignment"
                        className="csl-btn-secondary"
                        style={{
                          padding: '5px 10px',
                          fontSize: '12px',
                          color: tokens.cslBlueSoftText,
                        }}
                      >
                        Colleges
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenDetail(a)}
                        title="Manage colleges, parameters, and audit trail"
                        className="csl-btn-primary"
                        style={{
                          padding: '5px 12px',
                          fontSize: '12px',
                        }}
                      >
                        Details
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteAssessment(a)}
                        title="Permanently delete assessment"
                        style={{
                          backgroundColor: tokens.dangerBg,
                          color: tokens.dangerText,
                          border: `1px solid ${tokens.dangerBorder}`,
                          padding: '5px 10px',
                          borderRadius: '6px',
                          fontSize: '12px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      )}

      {/* ─── CREATE ASSESSMENT MODAL ─────────────────────────────────── */}
      <ModalPortal isOpen={showCreateModal} onClose={() => setShowCreateModal(false)}>
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '28px',
              width: '740px',
              maxWidth: '92vw',
              maxHeight: '92vh',
              overflowY: 'auto',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
              <div>
                <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                  Create New Assessment Round
                </h2>
                <span style={{ fontSize: '13px', color: '#64748B' }}>
                  Self-contained assessment with independent timing, dynamic section allocations, and institutional enrollment.
                </span>
              </div>
              <button
                onClick={() => setShowCreateModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94A3B8' }}
              >
                ✕
              </button>
            </div>

            {createError && (
              <div style={{ padding: '10px 14px', backgroundColor: '#FEF2F2', border: '1px solid #FCA5A5', color: '#B91C1C', borderRadius: '6px', fontSize: '13px', marginBottom: '16px' }}>
                {createError}
              </div>
            )}

            <form onSubmit={handleCreateSubmit}>
              {/* Assessment Type Selector (Phase 3.1) */}
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#0F172A', marginBottom: '8px' }}>
                  Assessment Type *
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
                  <button
                    type="button"
                    onClick={() => setCreateDeliveryMode('MCQ')}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: createDeliveryMode === 'MCQ' ? '2px solid #1455B8' : '1px solid #CBD5E1',
                      backgroundColor: createDeliveryMode === 'MCQ' ? '#EFF6FF' : '#FFFFFF',
                      color: createDeliveryMode === 'MCQ' ? '#1455B8' : '#64748B',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: 'pointer',
                      textAlign: 'center',
                    }}
                  >
                    📝 MCQ Assessment
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateDeliveryMode('CODING')}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: createDeliveryMode === 'CODING' ? '2px solid #1455B8' : '1px solid #CBD5E1',
                      backgroundColor: createDeliveryMode === 'CODING' ? '#EFF6FF' : '#FFFFFF',
                      color: createDeliveryMode === 'CODING' ? '#1455B8' : '#64748B',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: 'pointer',
                      textAlign: 'center',
                    }}
                  >
                    💻 Coding Assessment
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreateDeliveryMode('PDF_CODING')}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: createDeliveryMode === 'PDF_CODING' ? '2px solid #1455B8' : '1px solid #CBD5E1',
                      backgroundColor: createDeliveryMode === 'PDF_CODING' ? '#EFF6FF' : '#FFFFFF',
                      color: createDeliveryMode === 'PDF_CODING' ? '#1455B8' : '#64748B',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: 'pointer',
                      textAlign: 'center',
                    }}
                  >
                    📄 PDF Paper Mode
                  </button>
                </div>
                <div style={{ fontSize: '11px', color: '#64748B', marginTop: '5px' }}>
                  {createDeliveryMode === 'MCQ' && 'Multiple Choice questions with automated grading and proctoring.'}
                  {createDeliveryMode === 'CODING' && 'Interactive Monaco code playground with test case evaluation and Judge0 sandbox.'}
                  {createDeliveryMode === 'PDF_CODING' && 'Candidate downloads PDF question paper for offline or paper coding.'}
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '14px', marginBottom: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Title *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. CSL Diagnostic Assessment — Phase 2"
                    value={createForm.title}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCreateForm((prev) => ({
                        ...prev,
                        title: val,
                        code: createUseCustomCode ? prev.code : generateCodeFromTitle(val, 20),
                      }));
                    }}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                    <label style={{ fontSize: '13px', fontWeight: 700, color: '#334155' }}>
                      Code *
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: '#0052CC', cursor: 'pointer', fontWeight: 600 }}>
                      <input
                        type="checkbox"
                        checked={createUseCustomCode}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setCreateUseCustomCode(checked);
                          if (!checked) {
                            setCreateForm((prev) => ({ ...prev, code: generateCodeFromTitle(prev.title, 20) }));
                          }
                        }}
                        style={{ accentColor: '#0052CC', cursor: 'pointer' }}
                      />
                      Custom
                    </label>
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="e.g. CSL-DIAG-02"
                    value={createForm.code}
                    onChange={(e) => setCreateForm({ ...createForm, code: e.target.value.toUpperCase() })}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      borderRadius: '6px',
                      border: '1px solid #CBD5E1',
                      fontSize: '14px',
                      boxSizing: 'border-box',
                      textTransform: 'uppercase',
                      backgroundColor: createUseCustomCode ? '#FFFFFF' : '#F8FAFC',
                    }}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Candidate Instructions / Description
                </label>
                <textarea
                  rows={2}
                  placeholder="Instructions presented to candidates before starting..."
                  value={createForm.description}
                  onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Duration (Minutes) *
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={createForm.duration_minutes}
                    onChange={(e) => setCreateForm({ ...createForm, duration_minutes: Number(e.target.value) })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Permitted Tab Switch Warnings
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={createForm.max_tab_switches_warning}
                    onChange={(e) => setCreateForm({ ...createForm, max_tab_switches_warning: Number(e.target.value) })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                  <span style={{ fontSize: '11px', color: '#64748B' }}>Default: 2 warnings (3rd switch auto-submits)</span>
                </div>
              </div>

              {/* ─── DYNAMIC SECTION ALLOCATION CARD ─── */}
              {true && (
              <div
                style={{
                  backgroundColor: '#F8FAFC',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  padding: '16px',
                  marginBottom: '16px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <div>
                    <h3 style={{ fontSize: '14px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                      Assessment Sections & Question Allocation
                    </h3>
                    <p style={{ fontSize: '12px', color: '#64748B', margin: '2px 0 0 0' }}>
                      Configure sections, question counts, and marks per question.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setInlineSectionTarget('create');
                      setInlineSectionError('');
                      setShowInlineSectionModal(true);
                    }}
                    style={{
                      padding: '4px 10px',
                      backgroundColor: '#EEF2FF',
                      color: '#3730A3',
                      border: '1px solid #C7D2FE',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    + Define New Section
                  </button>
                </div>

                {/* Section selection list */}
                {createSections.length === 0 ? (
                  <div style={{ padding: '16px', textAlign: 'center', color: '#64748B', fontSize: '13px' }}>
                    No sections added yet. Select a section from the dropdown below to allocate questions.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' }}>
                    {createSections.map((sec, idx) => (
                      <div
                        key={sec.section_id}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '2fr 1fr 1fr 1fr 36px',
                          gap: '10px',
                          alignItems: 'center',
                          backgroundColor: '#FFFFFF',
                          padding: '10px 14px',
                          borderRadius: '8px',
                          border: '1px solid #E2E8F0',
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: '13px', color: '#0F172A' }}>{sec.name}</div>
                          <span style={{ fontSize: '11px', color: '#3730A3', fontWeight: 600 }}>{sec.code}</span>
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '11px', color: '#64748B', fontWeight: 600 }}>Questions</label>
                          <input
                            type="number"
                            min={1}
                            value={sec.question_count}
                            onChange={(e) => {
                              const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setCreateSections((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, question_count: val } : s))
                              );
                            }}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '11px', color: '#64748B', fontWeight: 600 }}>Marks/Q</label>
                          <input
                            type="number"
                            min={1}
                            value={sec.marks_per_question}
                            onChange={(e) => {
                              const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setCreateSections((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, marks_per_question: val } : s))
                              );
                            }}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                          />
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <span style={{ fontSize: '11px', color: '#64748B', display: 'block' }}>Subtotal</span>
                          <strong style={{ fontSize: '13px', color: '#0B2E6F' }}>
                            {sec.question_count * sec.marks_per_question} marks
                          </strong>
                        </div>
                        <button
                          type="button"
                          onClick={() => setCreateSections((prev) => prev.filter((_, i) => i !== idx))}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#EF4444',
                            fontSize: '16px',
                            cursor: 'pointer',
                            padding: '4px',
                          }}
                          title="Remove section from this assessment"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {/* Add another section dropdown */}
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <select
                    onChange={(e) => {
                      const selectedId = parseInt(e.target.value, 10);
                      if (!selectedId) return;
                      const match = availableSections.find((s) => s.id === selectedId);
                      if (match && !createSections.some((s) => s.section_id === match.id)) {
                        setCreateSections((prev) => [
                          ...prev,
                          {
                            section_id: match.id,
                            name: match.name,
                            code: match.code,
                            question_count: 10,
                            marks_per_question: 1,
                          },
                        ]);
                      }
                      e.target.value = '';
                    }}
                    defaultValue=""
                    style={{
                      padding: '8px 12px',
                      borderRadius: '6px',
                      border: '1px solid #CBD5E1',
                      fontSize: '13px',
                      backgroundColor: '#FFFFFF',
                      flex: 1,
                    }}
                  >
                    <option value="">+ Add Section from Library...</option>
                    {availableSections
                      .filter((s) => !createSections.some((cs) => cs.section_id === s.id))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.code}) — {s.question_count ?? 0} Qs in bank
                        </option>
                      ))}
                  </select>
                </div>

                {/* Summary calculation pill */}
                <div
                  style={{
                    marginTop: '12px',
                    padding: '8px 12px',
                    backgroundColor: '#EFF6FF',
                    borderRadius: '6px',
                    fontSize: '12px',
                    color: '#1E40AF',
                    display: 'flex',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>
                    Total Questions: <strong>{createSections.reduce((acc, s) => acc + Number(s.question_count || 0), 0)}</strong>
                  </span>
                  <span>
                    Computed Total Marks: <strong>{createSections.reduce((acc, s) => acc + Number(s.question_count || 0) * Number(s.marks_per_question || 1), 0)}</strong>
                  </span>
                </div>
              </div>
              )}

              {/* Close Policy */}
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Close Policy
                </label>
                <select
                  value={createForm.close_policy}
                  onChange={(e) => setCreateForm({ ...createForm, close_policy: e.target.value as any })}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                >
                  <option value="ALLOW_FINISH">Allow in-progress attempts to finish</option>
                  <option value="STRICT_CUTOFF">Strict cutoff (terminate active attempts immediately)</option>
                </select>
              </div>

                            {/* Drive Association Section (Phase 2.2.2) */}
              <div style={{ marginBottom: '20px', padding: '16px', borderRadius: '12px', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#0F172A', marginBottom: '8px' }}>
                  Drive Association & Hierarchy
                </label>
                <div style={{ display: 'flex', gap: '20px', marginBottom: '10px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="createDriveMode"
                      checked={createIsStandalone}
                      onChange={() => {
                        setCreateIsStandalone(true);
                        setCreateSelectedDriveIds([]);
                      }}
                    />
                    <span>Standalone Assessment (Independent)</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="createDriveMode"
                      checked={!createIsStandalone}
                      onChange={() => setCreateIsStandalone(false)}
                    />
                    <span>Assign to Existing Drive(s)</span>
                  </label>
                </div>
                {!createIsStandalone && (
                  <div style={{ marginTop: '10px' }}>
                    <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '6px' }}>
                      Select one or more active drives to link this assessment with:
                    </div>
                    {availableDrives.length === 0 ? (
                      <p style={{ margin: 0, fontSize: '12px', color: '#94A3B8' }}>No active drives available. You can assign this assessment to drives later.</p>
                    ) : (
                      <div style={{ border: '1px solid #CBD5E1', borderRadius: '8px', padding: '8px', maxHeight: '120px', overflowY: 'auto', backgroundColor: '#FFFFFF' }}>
                        {availableDrives.map((d) => {
                          const isChecked = createSelectedDriveIds.includes(d.id);
                          return (
                            <label key={d.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: '12px', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setCreateSelectedDriveIds([...createSelectedDriveIds, d.id]);
                                  } else {
                                    setCreateSelectedDriveIds(createSelectedDriveIds.filter((id) => id !== d.id));
                                  }
                                }}
                              />
                              <strong style={{ color: '#0052CC' }}>[{d.code}]</strong> {d.name}
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
                <div style={{ fontSize: '11px', color: '#64748B', marginTop: '8px' }}>
                  ℹ Standalone assessments can be linked to recruitment drives at any time. Removing an assessment from a drive never deletes the assessment or its candidate records.
                </div>
              </div>

              {/* Eligible Colleges Selection (Always preserved for MCQ and Coding) */}
              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Assign Participating Colleges ({createForm.eligible_college_ids.length} selected)
                </label>
                <div style={{ border: '1px solid #CBD5E1', borderRadius: '6px', padding: '10px', maxHeight: '140px', overflowY: 'auto', backgroundColor: '#F8FAFC' }}>
                  {colleges.length === 0 ? (
                    <p style={{ margin: 0, fontSize: '12px', color: '#94A3B8' }}>No active colleges found in the directory.</p>
                  ) : (
                    colleges.map((c) => {
                      const isChecked = createForm.eligible_college_ids.includes(c.id);
                      return (
                        <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: '13px', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setCreateForm({ ...createForm, eligible_college_ids: [...createForm.eligible_college_ids, c.id] });
                              } else {
                                setCreateForm({
                                  ...createForm,
                                  eligible_college_ids: createForm.eligible_college_ids.filter((id) => id !== c.id),
                                });
                              }
                            }}
                          />
                          <strong>[{c.code}]</strong> {c.name}
                        </label>
                      );
                    })
                  )}
                </div>
                <span style={{ fontSize: '11px', color: '#64748B', marginTop: '4px', display: 'block' }}>
                  Students registered from these colleges will see this assessment in their dashboard.
                </span>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  style={{ backgroundColor: '#F1F5F9', color: '#475569', border: 'none', borderRadius: '6px', padding: '10px 16px', fontWeight: 600, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createSubmitting}
                  style={{ backgroundColor: '#0B2E6F', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '10px 20px', fontWeight: 700, cursor: 'pointer' }}
                >
                  {createSubmitting ? 'Creating Assessment...' : 'Create Assessment'}
                </button>
              </div>
            </form>
          </div>
      </ModalPortal>

      {/* ─── EDIT ASSESSMENT MODAL ───────────────────────────────────── */}
      <ModalPortal isOpen={showEditModal} onClose={() => setShowEditModal(false)}>
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '28px',
              width: '740px',
              maxWidth: '92vw',
              maxHeight: '92vh',
              overflowY: 'auto',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
              <div>
                <h2 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                  Edit Assessment: {editForm.title}
                </h2>
                <span style={{ fontSize: '13px', color: '#64748B' }}>
                  Configure independent timing, marks, dynamic section question counts, and proctoring constraints.
                </span>
              </div>
              <button
                onClick={() => setShowEditModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', cursor: 'pointer', color: '#94A3B8' }}
              >
                ✕
              </button>
            </div>

            {editError && (
              <div style={{ padding: '10px 14px', backgroundColor: '#FEF2F2', border: '1px solid #FCA5A5', color: '#B91C1C', borderRadius: '6px', fontSize: '13px', marginBottom: '16px' }}>
                {editError}
              </div>
            )}

            {isEditLocked && (
              <div
                style={{
                  backgroundColor: '#FEF2F2',
                  border: '1.5px solid #FCA5A5',
                  borderRadius: '10px',
                  padding: '12px 16px',
                  marginBottom: '16px',
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '12px',
                }}
              >
                <span style={{ fontSize: '22px', lineHeight: 1 }}>🔒</span>
                <div>
                  <strong style={{ color: '#991B1B', fontSize: '13px', display: 'block' }}>
                    Assessment Configuration Locked: Candidate Attempts Have Started
                  </strong>
                  <div style={{ color: '#B91C1C', fontSize: '12px', marginTop: '2px', lineHeight: 1.4 }}>
                    Candidates have already started or submitted attempts. Core parameters (Assessment Code, Delivery Mode, Duration, Sections, and Questions) are locked to maintain grading integrity and prevent invalidation of candidate sessions.
                  </div>
                </div>
              </div>
            )}

            <form onSubmit={handleEditSubmit}>
              {/* Assessment Type Selector (Phase 3.1) */}
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#0F172A', marginBottom: '8px' }}>
                  Assessment Type * {isEditLocked && <span style={{ color: '#991B1B', fontSize: '11px' }}>(Locked)</span>}
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
                  <button
                    type="button"
                    disabled={isEditLocked}
                    onClick={() => setEditDeliveryMode('MCQ')}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: editDeliveryMode === 'MCQ' ? '2px solid #1455B8' : '1px solid #CBD5E1',
                      backgroundColor: editDeliveryMode === 'MCQ' ? '#EFF6FF' : '#FFFFFF',
                      color: editDeliveryMode === 'MCQ' ? '#1455B8' : '#64748B',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: isEditLocked ? 'not-allowed' : 'pointer',
                      opacity: isEditLocked && editDeliveryMode !== 'MCQ' ? 0.6 : 1,
                      textAlign: 'center',
                    }}
                  >
                    📝 MCQ Assessment
                  </button>
                  <button
                    type="button"
                    disabled={isEditLocked}
                    onClick={() => setEditDeliveryMode('CODING')}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: editDeliveryMode === 'CODING' ? '2px solid #1455B8' : '1px solid #CBD5E1',
                      backgroundColor: editDeliveryMode === 'CODING' ? '#EFF6FF' : '#FFFFFF',
                      color: editDeliveryMode === 'CODING' ? '#1455B8' : '#64748B',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: isEditLocked ? 'not-allowed' : 'pointer',
                      opacity: isEditLocked && editDeliveryMode !== 'CODING' ? 0.6 : 1,
                      textAlign: 'center',
                    }}
                  >
                    💻 Coding Assessment
                  </button>
                  <button
                    type="button"
                    disabled={isEditLocked}
                    onClick={() => setEditDeliveryMode('PDF_CODING')}
                    style={{
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: editDeliveryMode === 'PDF_CODING' ? '2px solid #1455B8' : '1px solid #CBD5E1',
                      backgroundColor: editDeliveryMode === 'PDF_CODING' ? '#EFF6FF' : '#FFFFFF',
                      color: editDeliveryMode === 'PDF_CODING' ? '#1455B8' : '#64748B',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: isEditLocked ? 'not-allowed' : 'pointer',
                      opacity: isEditLocked && editDeliveryMode !== 'PDF_CODING' ? 0.6 : 1,
                      textAlign: 'center',
                    }}
                  >
                    📄 PDF Paper Mode
                  </button>
                </div>
                {editDeliveryMode === 'PDF_CODING' && (
                  <div style={{ marginTop: '12px', padding: '12px', borderRadius: '8px', backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE' }}>
                    <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#1E40AF', marginBottom: '6px' }}>
                      Total Assessment Marks *
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={editPdfTotalMarks}
                      onChange={(e) => setEditPdfTotalMarks(Number(e.target.value))}
                      style={{ width: '180px', padding: '8px 12px', borderRadius: '8px', border: '1px solid #93C5FD', fontSize: '14px', backgroundColor: '#FFFFFF' }}
                    />
                  </div>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '14px', marginBottom: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Assessment Code * {isEditLocked && <span style={{ color: '#991B1B', fontSize: '11px' }}>(Locked)</span>}
                  </label>
                  <input
                    type="text"
                    required
                    disabled={isEditLocked}
                    value={editForm.code}
                    onChange={(e) => setEditForm({ ...editForm, code: e.target.value.toUpperCase() })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box', textTransform: 'uppercase', backgroundColor: isEditLocked ? '#F1F5F9' : '#FFFFFF', cursor: isEditLocked ? 'not-allowed' : 'text' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Title *
                  </label>
                  <input
                    type="text"
                    required
                    value={editForm.title}
                    onChange={(e) => setEditForm({ ...editForm, title: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Candidate Instructions / Description
                </label>
                <textarea
                  rows={2}
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Duration (Minutes) * {isEditLocked && <span style={{ color: '#991B1B', fontSize: '11px' }}>(Locked)</span>}
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    disabled={isEditLocked}
                    value={editForm.duration_minutes}
                    onChange={(e) => setEditForm({ ...editForm, duration_minutes: Number(e.target.value) })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box', backgroundColor: isEditLocked ? '#F1F5F9' : '#FFFFFF', cursor: isEditLocked ? 'not-allowed' : 'text' }}
                  />
                  <span style={{ fontSize: '11px', color: '#64748B' }}>Timer for each candidate</span>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Permitted Tab Switch Warnings
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={editForm.max_tab_switches_warning}
                    onChange={(e) => setEditForm({ ...editForm, max_tab_switches_warning: Number(e.target.value) })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>

              {/* ─── DYNAMIC SECTION ALLOCATION CARD (EDIT) ─── */}
              {true && (
              <div
                style={{
                  backgroundColor: '#F8FAFC',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  padding: '16px',
                  marginBottom: '16px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <div>
                    <h3 style={{ fontSize: '14px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                      Assessment Sections & Question Allocation
                    </h3>
                    <p style={{ fontSize: '12px', color: '#64748B', margin: '2px 0 0 0' }}>
                      Configure sections and question allocations for this assessment round.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setInlineSectionTarget('edit');
                      setInlineSectionError('');
                      setShowInlineSectionModal(true);
                    }}
                    style={{
                      padding: '4px 10px',
                      backgroundColor: '#EEF2FF',
                      color: '#3730A3',
                      border: '1px solid #C7D2FE',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    + Define New Section
                  </button>
                </div>

                {editSections.length === 0 ? (
                  <div style={{ padding: '16px', textAlign: 'center', color: '#64748B', fontSize: '13px' }}>
                    No sections configured yet. Use the dropdown below to allocate questions.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' }}>
                    {editSections.map((sec, idx) => (
                      <div
                        key={sec.section_id}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '2fr 1fr 1fr 1fr 36px',
                          gap: '10px',
                          alignItems: 'center',
                          backgroundColor: '#FFFFFF',
                          padding: '10px 14px',
                          borderRadius: '8px',
                          border: '1px solid #E2E8F0',
                        }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: '13px', color: '#0F172A' }}>{sec.name}</div>
                          <span style={{ fontSize: '11px', color: '#3730A3', fontWeight: 600 }}>{sec.code}</span>
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '11px', color: '#64748B', fontWeight: 600 }}>Questions</label>
                          <input
                            type="number"
                            min={1}
                            disabled={isEditLocked}
                            value={sec.question_count}
                            onChange={(e) => {
                              const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setEditSections((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, question_count: val } : s))
                              );
                            }}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: isEditLocked ? '#F1F5F9' : '#FFFFFF', cursor: isEditLocked ? 'not-allowed' : 'text' }}
                          />
                        </div>
                        <div>
                          <label style={{ display: 'block', fontSize: '11px', color: '#64748B', fontWeight: 600 }}>Marks/Q</label>
                          <input
                            type="number"
                            min={1}
                            disabled={isEditLocked}
                            value={sec.marks_per_question}
                            onChange={(e) => {
                              const val = Math.max(1, parseInt(e.target.value, 10) || 1);
                              setEditSections((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, marks_per_question: val } : s))
                              );
                            }}
                            style={{ width: '100%', padding: '6px 8px', borderRadius: '4px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: isEditLocked ? '#F1F5F9' : '#FFFFFF', cursor: isEditLocked ? 'not-allowed' : 'text' }}
                          />
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <span style={{ fontSize: '11px', color: '#64748B', display: 'block' }}>Subtotal</span>
                          <strong style={{ fontSize: '13px', color: '#0B2E6F' }}>
                            {sec.question_count * sec.marks_per_question} marks
                          </strong>
                        </div>
                        {!isEditLocked ? (
                          <button
                            type="button"
                            onClick={() => setEditSections((prev) => prev.filter((_, i) => i !== idx))}
                            style={{
                              background: 'none',
                              border: 'none',
                              color: '#EF4444',
                              fontSize: '16px',
                              cursor: 'pointer',
                              padding: '4px',
                            }}
                            title="Remove section association"
                          >
                            ✕
                          </button>
                        ) : (
                          <div style={{ fontSize: '12px', color: '#94A3B8' }}>🔒</div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {!isEditLocked && (
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <select
                    onChange={(e) => {
                      const selectedId = parseInt(e.target.value, 10);
                      if (!selectedId) return;
                      const match = availableSections.find((s) => s.id === selectedId);
                      if (match && !editSections.some((s) => s.section_id === match.id)) {
                        setEditSections((prev) => [
                          ...prev,
                          {
                            section_id: match.id,
                            name: match.name,
                            code: match.code,
                            question_count: 10,
                            marks_per_question: 1,
                          },
                        ]);
                      }
                      e.target.value = '';
                    }}
                    defaultValue=""
                    style={{
                      padding: '8px 12px',
                      borderRadius: '6px',
                      border: '1px solid #CBD5E1',
                      fontSize: '13px',
                      backgroundColor: '#FFFFFF',
                      flex: 1,
                    }}
                  >
                    <option value="">+ Add Section from Library...</option>
                    {availableSections
                      .filter((s) => !editSections.some((es) => es.section_id === s.id))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.code}) — {s.question_count ?? 0} Qs in bank
                        </option>
                      ))}
                  </select>
                </div>
                )}

                <div
                  style={{
                    marginTop: '12px',
                    padding: '8px 12px',
                    backgroundColor: '#EFF6FF',
                    borderRadius: '6px',
                    fontSize: '12px',
                    color: '#1E40AF',
                    display: 'flex',
                    justifyContent: 'space-between',
                  }}
                >
                  <span>
                    Total Questions: <strong>{editSections.reduce((acc, s) => acc + Number(s.question_count || 0), 0)}</strong>
                  </span>
                  <span>
                    Computed Total Marks: <strong>{editSections.reduce((acc, s) => acc + Number(s.question_count || 0) * Number(s.marks_per_question || 1), 0)}</strong>
                  </span>
                </div>
              </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '20px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Close Cutoff Policy
                  </label>
                  <select
                    value={editForm.close_policy}
                    onChange={(e) => setEditForm({ ...editForm, close_policy: e.target.value as any })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  >
                    <option value="ALLOW_FINISH">Allow in-progress attempts to finish</option>
                    <option value="STRICT_CUTOFF">Strict cutoff (terminate active attempts immediately)</option>
                  </select>
                </div>
              </div>

              {/* Drive Association & College Hierarchy in Edit Modal (Phase 2.2.4) */}
              <div style={{ marginBottom: '20px', padding: '16px', borderRadius: '12px', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 800, color: '#0F172A', margin: 0 }}>
                    Drive Association & Eligibility Hierarchy
                  </label>
                  <button
                    type="button"
                    onClick={() => handleOpenInlineDriveModal('edit')}
                    style={{
                      padding: '5px 10px',
                      borderRadius: '6px',
                      border: '1px solid #0D52D6',
                      backgroundColor: '#EFF6FF',
                      color: '#0D52D6',
                      fontSize: '11.5px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    + Create New Drive
                  </button>
                </div>
                <div style={{ display: 'flex', gap: '20px', marginBottom: '10px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="editDriveMode"
                      checked={editIsStandalone}
                      onChange={() => {
                        setEditIsStandalone(true);
                        setEditSelectedDriveIds([]);
                      }}
                    />
                    <span>Standalone Assessment (Independent)</span>
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="radio"
                      name="editDriveMode"
                      checked={!editIsStandalone}
                      onChange={() => setEditIsStandalone(false)}
                    />
                    <span>Assign to Existing Drive(s)</span>
                  </label>
                </div>

                {!editIsStandalone ? (
                  <div style={{ marginTop: '10px' }}>
                    <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '6px' }}>
                      Select one or more active drives to link this assessment with:
                    </div>
                    {availableDrives.length === 0 ? (
                      <p style={{ margin: 0, fontSize: '12px', color: '#94A3B8' }}>No active drives available.</p>
                    ) : (
                      <div style={{ border: '1px solid #CBD5E1', borderRadius: '8px', padding: '8px', maxHeight: '120px', overflowY: 'auto', backgroundColor: '#FFFFFF' }}>
                        {availableDrives.map((d) => {
                          const isChecked = editSelectedDriveIds.includes(d.id);
                          return (
                            <label key={d.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: '12px', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setEditSelectedDriveIds([...editSelectedDriveIds, d.id]);
                                  } else {
                                    setEditSelectedDriveIds(editSelectedDriveIds.filter((id) => id !== d.id));
                                  }
                                }}
                              />
                              <strong style={{ color: '#0052CC' }}>[{d.code}]</strong> {d.name}
                            </label>
                          );
                        })}
                      </div>
                    )}
                    <div style={{ fontSize: '12px', color: '#1E40AF', marginTop: '8px', backgroundColor: '#EFF6FF', padding: '8px', borderRadius: '6px' }}>
                      ℹ Participating colleges are automatically inherited from associated Drive(s). Existing registrations and attempts are preserved.
                    </div>
                  </div>
                ) : (
                  <div style={{ marginTop: '10px' }}>
                    <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                      Participating Colleges ({editEligibleCollegeIds.length} assigned)
                    </label>
                    <div style={{ border: '1px solid #CBD5E1', borderRadius: '8px', padding: '8px', maxHeight: '120px', overflowY: 'auto', backgroundColor: '#FFFFFF' }}>
                      {colleges.map((c) => {
                        const isChecked = editEligibleCollegeIds.includes(c.id);
                        return (
                          <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: '12px', cursor: 'pointer' }}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setEditEligibleCollegeIds([...editEligibleCollegeIds, c.id]);
                                } else {
                                  setEditEligibleCollegeIds(editEligibleCollegeIds.filter((id) => id !== c.id));
                                }
                              }}
                            />
                            <strong>[{c.code}]</strong> {c.name}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>


              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  style={{ backgroundColor: '#F1F5F9', color: '#475569', border: 'none', borderRadius: '6px', padding: '10px 16px', fontWeight: 600, cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSubmitting}
                  style={{ backgroundColor: '#0B2E6F', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '10px 20px', fontWeight: 700, cursor: 'pointer' }}
                >
                  {editSubmitting ? 'Saving Changes...' : 'Save Assessment Settings'}
                </button>
              </div>
            </form>
          </div>
      </ModalPortal>

      {/* ─── INLINE CREATE SECTION & DRIVE MODALS ──────────────────────────────── */}
      {renderInlineSectionModal()}
      {renderInlineDriveModal()}

      {/* ─── CLOSE ASSESSMENT CONFIRMATION MODAL ─────────────────────── */}
      <ModalPortal isOpen={Boolean(showCloseModal && selectedAssessment)} onClose={() => setShowCloseModal(false)}>
        {selectedAssessment && (
          <div
            style={{
              backgroundColor: tokens.surfaceCard,
              border: `1px solid ${tokens.border}`,
              borderRadius: '12px',
              padding: '24px 28px',
              width: '480px',
              maxWidth: '90vw',
              boxShadow: tokens.modalShadow,
            }}
          >
            <h2 style={{ fontSize: '18px', fontWeight: 700, color: tokens.dangerText, margin: '0 0 10px' }}>
              Close Assessment: {selectedAssessment.title}
            </h2>
            <p style={{ fontSize: '13px', color: tokens.textSecondary, margin: '0 0 16px', lineHeight: 1.5 }}>
              Closing this assessment will immediately prevent candidates from beginning new attempts.
              Please select the cutoff policy for candidates currently taking this assessment:
            </p>

            <div style={{ marginBottom: '20px' }}>
              <label style={{ display: 'block', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${closePolicy === 'ALLOW_FINISH' ? tokens.cslBlueSoftBorder : tokens.border}`, marginBottom: '8px', cursor: 'pointer', backgroundColor: closePolicy === 'ALLOW_FINISH' ? tokens.cslBlueSoftBg : tokens.surfaceElevated, color: tokens.textPrimary }}>
                <input
                  type="radio"
                  name="closePolicy"
                  value="ALLOW_FINISH"
                  checked={closePolicy === 'ALLOW_FINISH'}
                  onChange={() => setClosePolicy('ALLOW_FINISH')}
                  style={{ marginRight: '8px', accentColor: tokens.cslBlue }}
                />
                <strong>Allow Finish:</strong> Let candidates with active in-progress attempts complete until their deadline.
              </label>

              <label style={{ display: 'block', padding: '10px 12px', borderRadius: '8px', border: `1px solid ${closePolicy === 'STRICT_CUTOFF' ? tokens.dangerBorder : tokens.border}`, cursor: 'pointer', backgroundColor: closePolicy === 'STRICT_CUTOFF' ? tokens.dangerBg : tokens.surfaceElevated, color: tokens.textPrimary }}>
                <input
                  type="radio"
                  name="closePolicy"
                  value="STRICT_CUTOFF"
                  checked={closePolicy === 'STRICT_CUTOFF'}
                  onChange={() => setClosePolicy('STRICT_CUTOFF')}
                  style={{ marginRight: '8px', accentColor: tokens.dangerText }}
                />
                <strong>Strict Cutoff:</strong> Immediately terminate and score all active attempts right now.
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => setShowCloseModal(false)}
                className="csl-btn-secondary"
                style={{ padding: '8px 16px' }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={closing}
                onClick={handleConfirmClose}
                style={{ backgroundColor: '#DC2626', color: '#FFFFFF', border: 'none', borderRadius: '8px', padding: '8px 18px', fontWeight: 600, fontSize: '13px', cursor: 'pointer' }}
              >
                {closing ? 'Closing...' : 'Confirm Close'}
              </button>
            </div>
          </div>
        )}
      </ModalPortal>

      {/* ─── ASSESSMENT DETAIL & AUDIT MODAL ─────────────────────────── */}
      <ModalPortal isOpen={showDetailModal} onClose={handleCloseDetail}>
          <div
            style={{
              backgroundColor: tokens.surfaceCard,
              border: `1px solid ${tokens.border}`,
              color: tokens.textPrimary,
              borderRadius: '12px',
              padding: '28px',
              width: '840px',
              maxWidth: '94vw',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: tokens.modalShadow,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <h2 style={{ fontSize: '20px', fontWeight: 700, color: tokens.textPrimary, margin: 0 }}>
                    {assessmentDetail?.title || selectedAssessment?.title || (detailError ? 'Assessment Details Error' : 'Loading Assessment...')}
                  </h2>
                  {(selectedAssessment?.code || assessmentDetail?.code) && (
                    <span style={{ backgroundColor: tokens.surfaceElevated, border: `1px solid ${tokens.border}`, color: tokens.textPrimary, fontFamily: tokens.monoFamily, fontWeight: 600, fontSize: '12px', padding: '2px 8px', borderRadius: '6px' }}>
                      {assessmentDetail?.code || selectedAssessment?.code}
                    </span>
                  )}
                  {(selectedAssessment || assessmentDetail) &&
                    getStatusBadge(
                      (assessmentDetail?.status || selectedAssessment?.status) || 'DRAFT',
                      Boolean(assessmentDetail?.is_open ?? selectedAssessment?.is_open)
                    )}
                </div>
                {(selectedAssessment || assessmentDetail) && (
                  <div className="csl-tabular" style={{ fontSize: '13px', color: tokens.textMuted, marginTop: '4px' }}>
                    {assessmentDetail?.duration_minutes ?? selectedAssessment?.duration_minutes ?? 60} Minutes •{' '}
                    {assessmentDetail?.total_marks ?? selectedAssessment?.total_marks ?? 50} Marks
                    {((assessmentDetail?.sections && assessmentDetail.sections.length > 0) ||
                      (selectedAssessment?.sections && selectedAssessment.sections.length > 0)) && (
                      <span>
                        {' '}
                        (
                        {(assessmentDetail?.sections || selectedAssessment?.sections || []).map(
                          (s) => `${s.question_count || 0} ${s.section_name || s.section_code || 'Section'}`
                        ).join(' + ')}
                        )
                      </span>
                    )}
                  </div>
                )}
              </div>
              <button
                onClick={handleCloseDetail}
                className="csl-btn-secondary"
                style={{ width: '32px', height: '32px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '16px' }}
                title="Close Assessment Details"
              >
                ✕
              </button>
            </div>

            {/* TAB SELECTOR */}
            <div style={{ display: 'flex', gap: '8px', borderBottom: `1px solid ${tokens.border}`, marginBottom: '20px', overflowX: 'auto' }}>
              <button
                onClick={() => setDetailTab('overview')}
                style={{
                  padding: '8px 16px',
                  fontWeight: 600,
                  fontSize: '13px',
                  border: 'none',
                  borderBottom: detailTab === 'overview' ? `2px solid ${tokens.cslBlue}` : '2px solid transparent',
                  color: detailTab === 'overview' ? tokens.cslBlue : tokens.textMuted,
                  background: 'none',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                Overview & Sessions
              </button>
              <button
                onClick={() => setDetailTab('questions')}
                style={{
                  padding: '8px 16px',
                  fontWeight: 600,
                  fontSize: '13px',
                  border: 'none',
                  borderBottom: detailTab === 'questions' ? `2px solid ${tokens.cslBlue}` : '2px solid transparent',
                  color: detailTab === 'questions' ? tokens.cslBlue : tokens.textMuted,
                  background: 'none',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                Manage Questions & Pools ({poolSources.length})
              </button>
              <button
                onClick={() => setDetailTab('colleges')}
                style={{
                  padding: '8px 16px',
                  fontWeight: 700,
                  fontSize: '13px',
                  border: 'none',
                  borderBottom: detailTab === 'colleges' ? '2px solid #0B2E6F' : '2px solid transparent',
                  color: detailTab === 'colleges' ? '#0B2E6F' : '#64748B',
                  background: 'none',
                  cursor: 'pointer',
                }}
              >
                Assigned Colleges ({selectedCollegeIdsForAssign.length})
              </button>
              <button
                onClick={() => {
                  setDetailTab('candidates');
                  if (assessmentDetail) fetchCandidatesForAssessment(assessmentDetail.id);
                }}
                style={{
                  padding: '8px 16px',
                  fontWeight: 700,
                  fontSize: '13px',
                  border: 'none',
                  borderBottom: detailTab === 'candidates' ? '2px solid #0B2E6F' : '2px solid transparent',
                  color: detailTab === 'candidates' ? '#0B2E6F' : '#64748B',
                  background: 'none',
                  cursor: 'pointer',
                }}
              >
                Direct Candidates ({selectedCandidateIdsForAssign.length})
              </button>
              <button
                onClick={() => setDetailTab('audit')}
                style={{
                  padding: '8px 16px',
                  fontWeight: 700,
                  fontSize: '13px',
                  border: 'none',
                  borderBottom: detailTab === 'audit' ? '2px solid #0B2E6F' : '2px solid transparent',
                  color: detailTab === 'audit' ? '#0B2E6F' : '#64748B',
                  background: 'none',
                  cursor: 'pointer',
                }}
              >
                Audit Trail ({assessmentDetail?.audit_logs?.length || 0})
              </button>
            </div>

            {loadingDetail ? (
              <div style={{ padding: '48px', textAlign: 'center', color: '#64748B' }}>
                <div style={{ fontSize: '14px', fontWeight: 600 }}>Loading assessment configuration...</div>
              </div>
            ) : detailError ? (
              <div
                style={{
                  padding: '24px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FECACA',
                  borderRadius: '8px',
                  color: '#991B1B',
                  marginBottom: '20px',
                }}
              >
                <div style={{ fontWeight: 700, fontSize: '14px', marginBottom: '6px' }}>
                  Unable to Load Assessment Details
                </div>
                <p style={{ margin: '0 0 16px 0', fontSize: '13px', lineHeight: 1.5 }}>
                  {detailError}
                </p>
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button
                    onClick={() => {
                      const id = selectedAssessment?.id || initialAssessmentId;
                      if (id) handleOpenDetail(id);
                      else handleCloseDetail();
                    }}
                    style={{
                      padding: '7px 16px',
                      backgroundColor: '#0B2E6F',
                      color: '#FFFFFF',
                      border: 'none',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Retry
                  </button>
                  <button
                    onClick={handleCloseDetail}
                    style={{
                      padding: '7px 14px',
                      backgroundColor: '#FFFFFF',
                      color: '#475569',
                      border: '1px solid #CBD5E1',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Close / Back to Assessments
                  </button>
                </div>
              </div>
            ) : assessmentDetail ? (
              <div>
                {/* 1. OVERVIEW TAB */}
                {detailTab === 'overview' && (
                  <div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '12px', marginBottom: '20px' }}>
                      <div style={{ background: '#F8FAFC', padding: '12px', borderRadius: '6px', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>Total Attempts</div>
                        <div style={{ fontSize: '20px', fontWeight: 800, color: '#0B2E6F', marginTop: '4px' }}>{assessmentDetail.attempts_count ?? 0}</div>
                      </div>
                      <div style={{ background: '#F8FAFC', padding: '12px', borderRadius: '6px', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '11px', color: '#16A34A', fontWeight: 700, textTransform: 'uppercase' }}>In Progress</div>
                        <div style={{ fontSize: '20px', fontWeight: 800, color: '#16A34A', marginTop: '4px' }}>{assessmentDetail.in_progress_count ?? 0}</div>
                      </div>
                      <div style={{ background: '#F8FAFC', padding: '12px', borderRadius: '6px', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '11px', color: '#2563EB', fontWeight: 700, textTransform: 'uppercase' }}>Submitted</div>
                        <div style={{ fontSize: '20px', fontWeight: 800, color: '#2563EB', marginTop: '4px' }}>{assessmentDetail.submitted_count ?? 0}</div>
                      </div>
                    </div>

                    <div style={{ backgroundColor: '#F8FAFC', padding: '14px', borderRadius: '8px', border: '1px solid #E2E8F0', marginBottom: '16px', fontSize: '13px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                        <div style={{ fontWeight: 700, color: '#334155' }}>Proctoring & Rules Configuration</div>
                        <div style={{ display: 'flex', gap: '8px' }}>
                          {onNavigateToQuestions && (
                            <button
                              type="button"
                              onClick={() => {
                                handleCloseDetail();
                                onNavigateToQuestions(assessmentDetail.id);
                              }}
                              style={{
                                backgroundColor: '#EEF2FF',
                                color: '#4338CA',
                                border: '1px solid #C7D2FE',
                                padding: '4px 10px',
                                borderRadius: '5px',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Manage Question Pool ({assessmentDetail.pool_questions_count ?? 0})
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setDetailTab('colleges')}
                            style={{
                              backgroundColor: '#EFF6FF',
                              color: '#1D4ED8',
                              border: '1px solid #BFDBFE',
                              padding: '4px 10px',
                              borderRadius: '5px',
                              fontSize: '12px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            🏛 Edit College Assignment ({assessmentDetail.eligible_colleges_count ?? 0})
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setShowDetailModal(false);
                              handleOpenEdit(assessmentDetail);
                            }}
                            style={{
                              backgroundColor: '#FEF3C7',
                              color: '#92400E',
                              border: '1px solid #FDE68A',
                              padding: '4px 10px',
                              borderRadius: '5px',
                              fontSize: '12px',
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            ✎ Edit Assessment Parameters
                          </button>
                        </div>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                        <div>Duration: <strong>{assessmentDetail.duration_minutes ?? 60} Minutes</strong></div>
                        <div>Total Marks: <strong>{assessmentDetail.total_marks ?? 50} Marks</strong></div>
                        <div>Max Tab Warnings: <strong>{assessmentDetail.max_tab_switches_warning ?? 2}</strong> (Auto-submit: {assessmentDetail.auto_submit_on_tab_limit ? 'Yes' : 'No'})</div>
                        <div>Max Attempts per Student: <strong>{assessmentDetail.max_attempts ?? 1}</strong></div>
                        <div>Close Policy: <strong>{assessmentDetail.close_policy || 'ALLOW_FINISH'}</strong></div>
                        <div>Opened: <strong>{assessmentDetail.opened_at ? new Date(assessmentDetail.opened_at).toLocaleString() : 'Not opened yet'}</strong></div>
                        {assessmentDetail.closed_at && (
                          <div>Closed: <strong>{new Date(assessmentDetail.closed_at).toLocaleString()}</strong></div>
                        )}
                        {assessmentDetail.delivery_mode === 'PDF_CODING' ? (
                          <>
                            <div>
                              Delivery Format: <strong style={{ color: '#7C3AED' }}>📄 PDF Assessment Mode</strong>
                            </div>
                            <div style={{ gridColumn: 'span 2' }}>
                              Question Paper:{' '}
                              {assessmentDetail.pdf_filename ? (
                                <span style={{ color: '#059669', fontWeight: 700 }}>
                                  {assessmentDetail.pdf_filename} ({((assessmentDetail.pdf_file_size || 0) / 1024).toFixed(1)} KB)
                                  <button
                                    type="button"
                                    onClick={() => handleDownloadPdf(assessmentDetail.id, assessmentDetail.pdf_filename || undefined)}
                                    disabled={downloadingPdf}
                                    style={{
                                      marginLeft: '10px',
                                      padding: '3px 10px',
                                      fontSize: '11px',
                                      fontWeight: 700,
                                      backgroundColor: '#EDE9FE',
                                      color: '#6D28D9',
                                      border: '1px solid #DDD6FE',
                                      borderRadius: '4px',
                                      cursor: 'pointer',
                                    }}
                                  >
                                    {downloadingPdf ? 'Downloading...' : '⬇ Download / Preview PDF'}
                                  </button>
                                </span>
                              ) : (
                                <strong style={{ color: '#DC2626' }}>⚠ Missing Question Paper PDF</strong>
                              )}
                            </div>
                          </>
                        ) : (
                          <div>
                            Question Pool Status:{' '}
                            <strong style={{ color: assessmentDetail.pool_sufficient ? '#16A34A' : '#DC2626' }}>
                              {assessmentDetail.pool_sufficient ? '✓ Sufficient' : '⚠ Insufficient Pool'}
                            </strong>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Eligible Institutions Overview Card */}
                    <div style={{ backgroundColor: '#F8FAFC', padding: '14px', borderRadius: '8px', border: '1px solid #E2E8F0', marginBottom: '16px', fontSize: '13px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                        <div style={{ fontWeight: 700, color: '#334155' }}>
                          Eligible Institutions ({Array.isArray(assessmentDetail.eligible_colleges) ? assessmentDetail.eligible_colleges.length : (assessmentDetail.eligible_colleges_count || 0)})
                        </div>
                        <button
                          type="button"
                          onClick={() => setDetailTab('colleges')}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: '#1D4ED8',
                            fontSize: '12px',
                            fontWeight: 700,
                            cursor: 'pointer',
                            textDecoration: 'underline',
                          }}
                        >
                          Edit College Assignments →
                        </button>
                      </div>
                      {Array.isArray(assessmentDetail.eligible_colleges) && assessmentDetail.eligible_colleges.length > 0 ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          {assessmentDetail.eligible_colleges.map((col) => (
                            <span
                              key={col.id}
                              style={{
                                backgroundColor: '#EFF6FF',
                                color: '#1E40AF',
                                border: '1px solid #DBEAFE',
                                padding: '3px 8px',
                                borderRadius: '4px',
                                fontSize: '12px',
                                fontWeight: 600,
                              }}
                            >
                              <strong>{col.code}</strong> - {col.name}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div style={{ color: '#DC2626', fontWeight: 600, fontSize: '12px' }}>
                          ⚠ No colleges currently assigned. Candidates from unassigned institutions will not be eligible to register.
                        </div>
                      )}
                    </div>

                    {/* Linked Reusable Question Pools (Phase 2.1) */}
                    <div style={{ backgroundColor: '#FFFFFF', borderRadius: '10px', border: '1px solid #E2E8F0', padding: '16px', marginBottom: '16px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <h4 style={{ fontSize: '15px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                              Linked Reusable Question Pools
                            </h4>
                            <span style={{ fontSize: '11px', fontWeight: 700, backgroundColor: '#ECFDF5', color: '#059669', padding: '2px 8px', borderRadius: '12px', border: '1px solid #A7F3D0' }}>
                              {poolSources.length} Linked Pool(s)
                            </span>
                          </div>
                          <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                            Combine reusable question pools with individually assigned questions to compose assessment deliveries.
                          </div>
                        </div>

                        {(assessmentDetail.status === 'DRAFT' || assessmentDetail.status === 'SCHEDULED' || (assessmentDetail.status === 'OPEN' && Number(assessmentDetail.attempts_count || 0) === 0)) && (
                          <button
                            type="button"
                            onClick={handleOpenLinkPool}
                            style={{
                              padding: '7px 14px',
                              backgroundColor: '#1455B8',
                              color: '#FFFFFF',
                              border: 'none',
                              borderRadius: '6px',
                              fontSize: '12px',
                              fontWeight: 700,
                              cursor: 'pointer',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                            }}
                          >
                            <span>+ Link Question Pool</span>
                          </button>
                        )}
                      </div>

                      {loadingPoolSources ? (
                        <div style={{ padding: '20px', textAlign: 'center', color: '#64748B', fontSize: '12px' }}>
                          Loading linked pools...
                        </div>
                      ) : poolSources.length === 0 ? (
                        <div style={{ padding: '16px', backgroundColor: '#F8FAFC', borderRadius: '8px', border: '1px dashed #CBD5E1', textAlign: 'center' }}>
                          <span style={{ fontSize: '13px', color: '#64748B' }}>
                            No reusable question pools linked to this assessment yet. You can link curriculum pools or use individually assigned questions below.
                          </span>
                        </div>
                      ) : (
                        <div style={{ overflowX: 'auto' }}>
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                            <thead>
                              <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                                <th style={{ padding: '8px 12px', fontWeight: 700, color: '#475569' }}>Pool</th>
                                <th style={{ padding: '8px 12px', fontWeight: 700, color: '#475569' }}>Target Section</th>
                                <th style={{ padding: '8px 12px', fontWeight: 700, color: '#475569' }}>Quota</th>
                                <th style={{ padding: '8px 12px', fontWeight: 700, color: '#475569' }}>Randomize</th>
                                {(assessmentDetail.status === 'DRAFT' || assessmentDetail.status === 'SCHEDULED' || (assessmentDetail.status === 'OPEN' && Number(assessmentDetail.attempts_count || 0) === 0)) && (
                                  <th style={{ padding: '8px 12px', fontWeight: 700, color: '#475569', textAlign: 'right' }}>Action</th>
                                )}
                              </tr>
                            </thead>
                            <tbody>
                              {poolSources.map((ps) => (
                                <tr key={ps.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                                  <td style={{ padding: '10px 12px' }}>
                                    <div style={{ fontWeight: 700, color: '#0F172A' }}>{ps.pool_name}</div>
                                    <span style={{ fontFamily: 'monospace', fontSize: '11px', color: '#64748B' }}>{ps.pool_code}</span>
                                  </td>
                                  <td style={{ padding: '10px 12px', color: '#334155' }}>
                                    {ps.section_name ? (
                                      <span style={{ backgroundColor: '#F1F5F9', padding: '2px 6px', borderRadius: '4px', fontSize: '11px', fontWeight: 600 }}>
                                        {ps.section_name} ({ps.section_code})
                                      </span>
                                    ) : (
                                      <span style={{ color: '#94A3B8' }}>All Sections / Dynamic</span>
                                    )}
                                  </td>
                                  <td style={{ padding: '10px 12px', fontWeight: 600, color: '#0B2E6F' }}>
                                    {ps.question_count} question(s)
                                  </td>
                                  <td style={{ padding: '10px 12px' }}>
                                    <span style={{ fontSize: '11px', fontWeight: 600, color: ps.randomize ? '#16A34A' : '#64748B' }}>
                                      {ps.randomize ? '✓ Yes' : 'No'}
                                    </span>
                                  </td>
                                  {(assessmentDetail.status === 'DRAFT' || assessmentDetail.status === 'SCHEDULED' || (assessmentDetail.status === 'OPEN' && Number(assessmentDetail.attempts_count || 0) === 0)) && (
                                    <td style={{ padding: '10px 12px', textAlign: 'right' }}>
                                      <button
                                        type="button"
                                        onClick={() => handleUnlinkPool(ps.id)}
                                        style={{
                                          padding: '4px 8px',
                                          backgroundColor: '#FEF2F2',
                                          border: '1px solid #FECACA',
                                          color: '#DC2626',
                                          borderRadius: '4px',
                                          fontSize: '11px',
                                          fontWeight: 600,
                                          cursor: 'pointer',
                                        }}
                                      >
                                        Unlink
                                      </button>
                                    </td>
                                  )}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                      {renderPoolSectionMappingMatrix(
                        assessmentDetail.status === 'DRAFT' ||
                          assessmentDetail.status === 'SCHEDULED' ||
                          (assessmentDetail.status === 'OPEN' && Number(assessmentDetail.attempts_count || 0) === 0)
                      )}
                    </div>

                    {/* Section Questions & Question Pool Management (Phase 2.1) */}
                    <div style={{ backgroundColor: '#FFFFFF', borderRadius: '10px', border: '1px solid #E2E8F0', padding: '16px', marginBottom: '16px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                        <div>
                          <h4 style={{ fontSize: '15px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                            Curriculum Sections & Assessment Question Pool
                          </h4>
                          <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                            Inspect actual assigned questions, preview items, replace questions, or assign more from the independent Question Bank.
                          </div>
                        </div>
                      </div>

                      {Array.isArray(assessmentDetail.sections) && assessmentDetail.sections.length > 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                          {assessmentDetail.sections.map((s, idx) => {
                            const isExpanded = expandedSectionId === s.section_id;
                            const questionsInSec = sectionQuestions[s.section_id] || [];
                            const isLoadingSec = loadingSectionQuestions[s.section_id] || false;
                            const assignedCount = s.available_questions_count !== undefined ? s.available_questions_count : questionsInSec.length;
                            const isSufficient = assignedCount >= s.question_count;

                            return (
                              <div
                                key={s.id || idx}
                                style={{
                                  border: isExpanded ? '1.5px solid #1455B8' : '1px solid #CBD5E1',
                                  borderRadius: '8px',
                                  overflow: 'hidden',
                                  backgroundColor: '#FFFFFF',
                                  boxShadow: isExpanded ? '0 2px 8px rgba(20, 85, 184, 0.08)' : 'none',
                                }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    padding: '12px 16px',
                                    backgroundColor: isExpanded ? '#F0F7FF' : '#F8FAFC',
                                    flexWrap: 'wrap',
                                    gap: '10px',
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                                    <span style={{ backgroundColor: '#EEF2FF', color: '#3730A3', fontWeight: 800, fontSize: '12px', padding: '3px 8px', borderRadius: '4px' }}>
                                      {s.section_code}
                                    </span>
                                    <span style={{ fontWeight: 700, fontSize: '14px', color: '#0F172A' }}>
                                      {s.section_name}
                                    </span>
                                    <span
                                      style={{
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        padding: '2px 8px',
                                        borderRadius: '12px',
                                        backgroundColor: isSufficient ? '#DCFCE7' : '#FEF3C7',
                                        color: isSufficient ? '#166534' : '#92400E',
                                        border: `1px solid ${isSufficient ? '#BBF7D0' : '#FDE68A'}`,
                                      }}
                                    >
                                      {isSufficient ? `✓ Pool Sufficient (${assignedCount}/${s.question_count})` : `⚠ Shortage (${assignedCount}/${s.question_count} assigned)`}
                                    </span>
                                  </div>

                                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <span style={{ fontSize: '12px', color: '#64748B', marginRight: '6px' }}>
                                      Allocated: <strong>{s.question_count} Qs</strong> ({s.marks_per_question} m/Q = {s.question_count * s.marks_per_question} marks)
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleOpenAddQuestions(s)}
                                      style={{
                                        padding: '5px 10px',
                                        backgroundColor: '#FFFFFF',
                                        border: '1px solid #CBD5E1',
                                        borderRadius: '6px',
                                        fontSize: '12px',
                                        fontWeight: 700,
                                        color: '#0B2E6F',
                                        cursor: 'pointer',
                                      }}
                                    >
                                      + Add from Bank
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleToggleExpandSection(s)}
                                      style={{
                                        padding: '5px 12px',
                                        backgroundColor: isExpanded ? '#1455B8' : '#FFFFFF',
                                        color: isExpanded ? '#FFFFFF' : '#1455B8',
                                        border: '1px solid #1455B8',
                                        borderRadius: '6px',
                                        fontSize: '12px',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                      }}
                                    >
                                      {isExpanded ? '▲ Hide Questions' : `▼ View Questions (${assignedCount})`}
                                    </button>
                                  </div>
                                </div>

                                {isExpanded && (
                                  <div style={{ padding: '16px', borderTop: '1px solid #E2E8F0', backgroundColor: '#FFFFFF' }}>
                                    {isLoadingSec ? (
                                      <div style={{ textAlign: 'center', padding: '24px', color: '#64748B', fontSize: '13px' }}>
                                        Loading questions for {s.section_name}...
                                      </div>
                                    ) : questionsInSec.length === 0 ? (
                                      <div style={{ textAlign: 'center', padding: '24px', color: '#94A3B8', fontSize: '13px' }}>
                                        No questions currently assigned to this section pool. Click <strong>"+ Add from Bank"</strong> above to assign questions.
                                      </div>
                                    ) : (
                                      <div style={{ overflowX: 'auto' }}>
                                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                                          <thead>
                                            <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left' }}>
                                              <th style={{ padding: '8px 12px', width: '60px', color: '#64748B', fontWeight: 700 }}>ID</th>
                                              <th style={{ padding: '8px 12px', color: '#64748B', fontWeight: 700 }}>QUESTION PROMPT</th>
                                              <th style={{ padding: '8px 12px', width: '90px', color: '#64748B', fontWeight: 700 }}>DIFFICULTY</th>
                                              <th style={{ padding: '8px 12px', width: '70px', color: '#64748B', fontWeight: 700, textAlign: 'center' }}>MARKS</th>
                                              <th style={{ padding: '8px 12px', width: '80px', color: '#64748B', fontWeight: 700, textAlign: 'center' }}>STATUS</th>
                                              <th style={{ padding: '8px 12px', width: '180px', color: '#64748B', fontWeight: 700, textAlign: 'right' }}>ACTIONS</th>
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {questionsInSec.map((q) => (
                                              <tr key={q.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                                                <td style={{ padding: '10px 12px', fontFamily: 'monospace', color: '#64748B', fontWeight: 600 }}>
                                                  #{q.id}
                                                </td>
                                                <td style={{ padding: '10px 12px' }}>
                                                  <div style={{ color: '#0F172A', fontWeight: 600, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                                    {q.prompt}
                                                  </div>
                                                  {q.category && (
                                                    <span style={{ fontSize: '11px', color: '#64748B', marginTop: '2px', display: 'inline-block' }}>
                                                      Category: {q.category}
                                                    </span>
                                                  )}
                                                </td>
                                                <td style={{ padding: '10px 12px' }}>
                                                  <span
                                                    style={{
                                                      display: 'inline-block',
                                                      padding: '2px 8px',
                                                      borderRadius: '4px',
                                                      fontSize: '11px',
                                                      fontWeight: 700,
                                                      backgroundColor: q.difficulty === 'EASY' ? '#DCFCE7' : q.difficulty === 'MEDIUM' ? '#FEF3C7' : '#FEE2E2',
                                                      color: q.difficulty === 'EASY' ? '#166534' : q.difficulty === 'MEDIUM' ? '#92400E' : '#991B1B',
                                                    }}
                                                  >
                                                    {q.difficulty}
                                                  </span>
                                                </td>
                                                <td style={{ padding: '10px 12px', textAlign: 'center', fontWeight: 700, color: '#0B2E6F' }}>
                                                  {q.marks || 1}
                                                </td>
                                                <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                                                  <span
                                                    style={{
                                                      fontSize: '11px',
                                                      fontWeight: 600,
                                                      color: q.is_archived ? '#94A3B8' : q.is_active ? '#16A34A' : '#DC2626',
                                                    }}
                                                  >
                                                    {q.is_archived ? 'Archived' : q.is_active ? 'Active' : 'Inactive'}
                                                  </span>
                                                </td>
                                                <td style={{ padding: '10px 12px', textAlign: 'right' }}>
                                                  <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                                                    <button
                                                      type="button"
                                                      onClick={() => setPreviewQuestion(q)}
                                                      title="Preview full question prompt, options, and explanation"
                                                      style={{
                                                        padding: '4px 8px',
                                                        backgroundColor: '#F8FAFC',
                                                        border: '1px solid #CBD5E1',
                                                        borderRadius: '4px',
                                                        fontSize: '11.5px',
                                                        fontWeight: 600,
                                                        color: '#0B2E6F',
                                                        cursor: 'pointer',
                                                      }}
                                                    >
                                                      Preview
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => handleOpenReplaceQuestion(s, q)}
                                                      title="Replace this question with another item from the Question Bank"
                                                      style={{
                                                        padding: '4px 8px',
                                                        backgroundColor: '#EFF6FF',
                                                        border: '1px solid #BFDBFE',
                                                        borderRadius: '4px',
                                                        fontSize: '11.5px',
                                                        fontWeight: 600,
                                                        color: '#1D4ED8',
                                                        cursor: 'pointer',
                                                      }}
                                                    >
                                                      Replace
                                                    </button>
                                                    <button
                                                      type="button"
                                                      onClick={() => handleRemoveQuestionFromSection(s, q.id)}
                                                      title="Remove question from this assessment pool (retains in Question Bank)"
                                                      style={{
                                                        padding: '4px 8px',
                                                        backgroundColor: '#FFF1F2',
                                                        border: '1px solid #FECDD3',
                                                        borderRadius: '4px',
                                                        fontSize: '11.5px',
                                                        fontWeight: 600,
                                                        color: '#BE123C',
                                                        cursor: 'pointer',
                                                      }}
                                                    >
                                                      Remove
                                                    </button>
                                                  </div>
                                                </td>
                                              </tr>
                                            ))}
                                          </tbody>
                                        </table>
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div style={{ padding: '12px 14px', borderRadius: '8px', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: '13px', color: '#475569' }}>
                          <strong>Legacy Allocation:</strong> {assessmentDetail.aptitude_count ?? 25} Aptitude + {assessmentDetail.coding_count ?? 25} Coding Questions
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* MANAGE QUESTIONS & QUESTION POOLS TAB (Phase 2.2.4) */}
                {detailTab === 'questions' && (() => {
                  const canEdit = assessmentDetail.status === 'DRAFT' || assessmentDetail.status === 'SCHEDULED' || (assessmentDetail.status === 'OPEN' && Number(assessmentDetail.attempts_count || 0) === 0);
                  const isSufficient = assessmentDetail.pool_sufficient ?? false;

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                      {/* Lifecycle Lock / Editability Status Banner */}
                      <div
                        style={{
                          padding: '12px 16px',
                          borderRadius: '10px',
                          border: canEdit ? '1px solid #BBF7D0' : '1px solid #FED7AA',
                          backgroundColor: canEdit ? '#F0FDF4' : '#FFFBEB',
                          color: canEdit ? '#166534' : '#9A3412',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: '10px',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' }}>
                          <span style={{ fontSize: '16px' }}>{canEdit ? '✓' : '🔒'}</span>
                          <span>
                            {canEdit
                              ? 'Question configuration is active. You can link curriculum question pools, assign section quotas, and modify question items.'
                              : `Configuration locked: Assessment is ${assessmentDetail.status.toLowerCase()} or candidate sessions have commenced (${assessmentDetail.attempts_count || 0} attempt(s) recorded).`}
                          </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span
                            style={{
                              fontSize: '11px',
                              fontWeight: 800,
                              padding: '3px 10px',
                              borderRadius: '12px',
                              backgroundColor: isSufficient ? '#DCFCE7' : '#FEF3C7',
                              color: isSufficient ? '#15803D' : '#B45309',
                              border: `1px solid ${isSufficient ? '#86EFAC' : '#FCD34D'}`,
                            }}
                          >
                            {isSufficient ? 'Pool Status: Sufficient' : 'Pool Status: Insufficient'}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleOpenDetail(assessmentDetail.id, 'questions')}
                            style={{
                              fontSize: '11px',
                              fontWeight: 600,
                              color: '#0052CC',
                              background: 'none',
                              border: 'none',
                              cursor: 'pointer',
                            }}
                          >
                            ⟳ Refresh
                          </button>
                        </div>
                      </div>

                      {/* Linked Question Pools */}
                      <div style={{ backgroundColor: '#FFFFFF', borderRadius: '10px', border: '1px solid #E2E8F0', padding: '16px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <h4 style={{ fontSize: '15px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                                Linked Question Pools
                              </h4>
                              <span style={{ fontSize: '11px', fontWeight: 700, backgroundColor: '#EFF6FF', color: '#1D4ED8', padding: '2px 8px', borderRadius: '12px', border: '1px solid #BFDBFE' }}>
                                {poolSources.length} Pool(s)
                              </span>
                            </div>
                            <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                              Reusable curriculum modules supplying randomized question quotas into assessment sections.
                            </div>
                          </div>

                          {canEdit && (
                            <button
                              type="button"
                              onClick={handleOpenLinkPool}
                              style={{
                                padding: '8px 16px',
                                backgroundColor: '#0052CC',
                                color: '#FFFFFF',
                                border: 'none',
                                borderRadius: '8px',
                                fontSize: '12px',
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              + Link Question Pool
                            </button>
                          )}
                        </div>

                        {loadingPoolSources ? (
                          <div style={{ padding: '24px', textAlign: 'center', color: '#64748B', fontSize: '13px' }}>
                            Loading linked pools...
                          </div>
                        ) : poolSources.length === 0 ? (
                          <div style={{ padding: '24px', backgroundColor: '#F8FAFC', borderRadius: '8px', border: '1px dashed #CBD5E1', textAlign: 'center' }}>
                            <div style={{ fontSize: '14px', fontWeight: 600, color: '#475569', marginBottom: '4px' }}>No Question Pools Linked</div>
                            <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '12px' }}>
                              Link existing curriculum question pools to allocate questions dynamically to sections.
                            </div>
                            {canEdit && (
                              <button
                                type="button"
                                onClick={handleOpenLinkPool}
                                style={{ padding: '6px 14px', backgroundColor: '#0052CC', color: '#FFFFFF', border: 'none', borderRadius: '6px', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
                              >
                                Link Your First Pool
                              </button>
                            )}
                          </div>
                        ) : (
                          <div style={{ overflowX: 'auto' }}>
                            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' }}>
                              <thead>
                                <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                                  <th style={{ padding: '10px 12px', fontWeight: 700, color: '#475569' }}>Pool Name & Code</th>
                                  <th style={{ padding: '10px 12px', fontWeight: 700, color: '#475569' }}>Target Section</th>
                                  <th style={{ padding: '10px 12px', fontWeight: 700, color: '#475569' }}>Question Quota</th>
                                  <th style={{ padding: '10px 12px', fontWeight: 700, color: '#475569' }}>Randomize</th>
                                  {canEdit && <th style={{ padding: '10px 12px', fontWeight: 700, color: '#475569', textAlign: 'right' }}>Action</th>}
                                </tr>
                              </thead>
                              <tbody>
                                {poolSources.map((ps) => (
                                  <tr key={ps.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                                    <td style={{ padding: '12px' }}>
                                      <div style={{ fontWeight: 700, color: '#0F172A' }}>{ps.pool_name}</div>
                                      <span style={{ fontFamily: 'monospace', fontSize: '11px', color: '#64748B' }}>{ps.pool_code}</span>
                                    </td>
                                    <td style={{ padding: '12px', color: '#334155' }}>
                                      {ps.section_name ? (
                                        <span style={{ backgroundColor: '#F1F5F9', padding: '3px 8px', borderRadius: '4px', fontSize: '12px', fontWeight: 600 }}>
                                          {ps.section_name} ({ps.section_code})
                                        </span>
                                      ) : (
                                        <span style={{ color: '#94A3B8' }}>All Sections / Dynamic</span>
                                      )}
                                    </td>
                                    <td style={{ padding: '12px', fontWeight: 700, color: '#0B2E6F' }}>
                                      {ps.question_count} questions
                                    </td>
                                    <td style={{ padding: '12px' }}>
                                      <span style={{ fontSize: '11px', fontWeight: 700, color: ps.randomize ? '#16A34A' : '#64748B' }}>
                                        {ps.randomize ? '✓ Randomized' : 'Fixed Order'}
                                      </span>
                                    </td>
                                    {canEdit && (
                                      <td style={{ padding: '12px', textAlign: 'right' }}>
                                        <button
                                          type="button"
                                          onClick={() => handleUnlinkPool(ps.id)}
                                          style={{
                                            padding: '5px 10px',
                                            backgroundColor: '#FEF2F2',
                                            border: '1px solid #FECACA',
                                            color: '#DC2626',
                                            borderRadius: '6px',
                                            fontSize: '11px',
                                            fontWeight: 700,
                                            cursor: 'pointer',
                                          }}
                                        >
                                          Unlink
                                        </button>
                                      </td>
                                    )}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                        {renderPoolSectionMappingMatrix(canEdit)}
                      </div>

                      {/* Curriculum Sections & Sufficiency Breakdown */}
                      <div style={{ backgroundColor: '#FFFFFF', borderRadius: '10px', border: '1px solid #E2E8F0', padding: '16px' }}>
                        <h4 style={{ fontSize: '15px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 4px 0' }}>
                          Curriculum Sections & Question Allocation
                        </h4>
                        <div style={{ fontSize: '12px', color: '#64748B', marginBottom: '14px' }}>
                          Sections must meet their question quotas before candidate delivery preparation can succeed.
                        </div>

                        {Array.isArray(assessmentDetail.sections) && assessmentDetail.sections.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                            {assessmentDetail.sections.map((s, idx) => {
                              const assignedCount = s.available_questions_count !== undefined ? s.available_questions_count : 0;
                              const isSecSufficient = assignedCount >= s.question_count;
                              return (
                                <div
                                  key={s.id || idx}
                                  style={{
                                    border: '1px solid #E2E8F0',
                                    borderRadius: '8px',
                                    padding: '12px 16px',
                                    backgroundColor: '#F8FAFC',
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    flexWrap: 'wrap',
                                    gap: '10px',
                                  }}
                                >
                                  <div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                      <span style={{ backgroundColor: '#EEF2FF', color: '#3730A3', fontWeight: 800, fontSize: '12px', padding: '2px 8px', borderRadius: '4px' }}>
                                        {s.section_code}
                                      </span>
                                      <strong style={{ fontSize: '13px', color: '#0F172A' }}>{s.section_name}</strong>
                                    </div>
                                    <div style={{ fontSize: '11px', color: '#64748B', marginTop: '2px' }}>
                                      Target Quota: {s.question_count} Qs • Marks: {s.marks_per_question || 1} mark(s)/Q
                                    </div>
                                  </div>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                    <span
                                      style={{
                                        fontSize: '11px',
                                        fontWeight: 700,
                                        padding: '3px 10px',
                                        borderRadius: '12px',
                                        backgroundColor: isSecSufficient ? '#DCFCE7' : '#FEF3C7',
                                        color: isSecSufficient ? '#166534' : '#92400E',
                                        border: `1px solid ${isSecSufficient ? '#BBF7D0' : '#FDE68A'}`,
                                      }}
                                    >
                                      {isSecSufficient ? `✓ Sufficient (${assignedCount}/${s.question_count})` : `⚠ Shortage (${assignedCount}/${s.question_count} allocated)`}
                                    </span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <div style={{ padding: '12px', backgroundColor: '#F1F5F9', borderRadius: '6px', fontSize: '12px', color: '#475569' }}>
                            Aptitude Target: {assessmentDetail.aptitude_count ?? 25} Qs • Coding Target: {assessmentDetail.coding_count ?? 25} Qs
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}


                {/* 2. ASSIGNED COLLEGES TAB */}
                {detailTab === 'colleges' && (() => {
                  const isArchived = assessmentDetail.status === 'ARCHIVED';
                  const isOpenState = assessmentDetail.status === 'OPEN';
                  const currentlySavedIds = Array.isArray(assessmentDetail.eligible_colleges)
                    ? assessmentDetail.eligible_colleges.map((c) => c.id)
                    : [];

                  const filteredColleges = Array.isArray(colleges)
                    ? colleges.filter((c) => {
                        if (!collegeSearchQuery.trim()) return true;
                        const query = collegeSearchQuery.trim().toLowerCase();
                        return c.name.toLowerCase().includes(query) || c.code.toLowerCase().includes(query);
                      })
                    : [];

                  const assignedCount = selectedCollegeIdsForAssign.length;
                  const totalCount = Array.isArray(colleges) ? colleges.length : 0;

                  return (
                    <div>
                      {/* Lifecycle Alert Banners */}
                      {isArchived && (
                        <div
                          style={{
                            padding: '10px 14px',
                            backgroundColor: '#FEF2F2',
                            color: '#991B1B',
                            borderRadius: '8px',
                            border: '1px solid #FCA5A5',
                            marginBottom: '14px',
                            fontSize: '13px',
                            fontWeight: 500,
                          }}
                        >
                          <strong>Archived Assessment:</strong> College assignments cannot be modified while an assessment is archived. Please unarchive it first to adjust institutional eligibility.
                        </div>
                      )}

                      {isOpenState && (
                        <div
                          style={{
                            padding: '10px 14px',
                            backgroundColor: '#EFF6FF',
                            color: '#1E40AF',
                            borderRadius: '8px',
                            border: '1px solid #BFDBFE',
                            marginBottom: '14px',
                            fontSize: '13px',
                            fontWeight: 500,
                          }}
                        >
                          <strong>Active Assessment:</strong> This assessment is currently OPEN. Newly added colleges will be able to register candidates immediately. Removed colleges will be prevented from registering, while existing candidates, attempts, and submitted answers are safely preserved.
                        </div>
                      )}

                      {collegeAssignError && (
                        <div
                          style={{
                            padding: '10px 14px',
                            backgroundColor: '#FEF2F2',
                            color: '#991B1B',
                            borderRadius: '8px',
                            border: '1px solid #FCA5A5',
                            marginBottom: '14px',
                            fontSize: '13px',
                          }}
                        >
                          <strong>Error updating assignments:</strong> {collegeAssignError}
                        </div>
                      )}

                      {/* Header and Summary Statistics */}
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '12px',
                          marginBottom: '12px',
                        }}
                      >
                        <div>
                          <div style={{ fontSize: '13px', color: '#475569' }}>
                            Select participating institutions eligible to register candidates for <strong>{assessmentDetail.title}</strong>.
                          </div>
                          <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                            Currently Enrolled: <strong>{currentlySavedIds.length}</strong> | Selected for Assignment: <strong>{assignedCount}</strong> | Total Available: <strong>{totalCount}</strong>
                          </div>
                        </div>

                        {!isArchived && (
                          <div style={{ display: 'flex', gap: '8px' }}>
                            <button
                              type="button"
                              onClick={() => {
                                const allIds = filteredColleges.map((c) => c.id);
                                setSelectedCollegeIdsForAssign(Array.from(new Set([...selectedCollegeIdsForAssign, ...allIds])));
                              }}
                              style={{
                                padding: '5px 10px',
                                backgroundColor: '#F1F5F9',
                                color: '#0B2E6F',
                                border: '1px solid #CBD5E1',
                                borderRadius: '6px',
                                fontSize: '12px',
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              Select All
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedCollegeIdsForAssign([])}
                              style={{
                                padding: '5px 10px',
                                backgroundColor: '#F1F5F9',
                                color: '#475569',
                                border: '1px solid #CBD5E1',
                                borderRadius: '6px',
                                fontSize: '12px',
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              Deselect All
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedCollegeIdsForAssign(currentlySavedIds)}
                              style={{
                                padding: '5px 10px',
                                backgroundColor: '#F1F5F9',
                                color: '#475569',
                                border: '1px solid #CBD5E1',
                                borderRadius: '6px',
                                fontSize: '12px',
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              Reset to Saved
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Search Filter Input */}
                      <div style={{ marginBottom: '12px' }}>
                        <input
                          type="text"
                          placeholder="Search institutions by name or code..."
                          value={collegeSearchQuery}
                          onChange={(e) => setCollegeSearchQuery(e.target.value)}
                          style={{
                            width: '100%',
                            padding: '8px 12px',
                            border: '1px solid #CBD5E1',
                            borderRadius: '6px',
                            fontSize: '13px',
                            boxSizing: 'border-box',
                          }}
                        />
                      </div>

                      {/* College Checkbox List */}
                      <div
                        style={{
                          border: '1px solid #E2E8F0',
                          borderRadius: '8px',
                          padding: '10px 14px',
                          maxHeight: '280px',
                          overflowY: 'auto',
                          backgroundColor: '#F8FAFC',
                          marginBottom: '16px',
                        }}
                      >
                        {filteredColleges.length > 0 ? (
                          filteredColleges.map((c) => {
                            const isChecked = selectedCollegeIdsForAssign.includes(c.id);
                            const wasSaved = currentlySavedIds.includes(c.id);

                            let statusBadge = (
                              <span style={{ fontSize: '11px', color: '#64748B', backgroundColor: '#F1F5F9', padding: '2px 6px', borderRadius: '4px' }}>
                                Not Assigned
                              </span>
                            );

                            if (wasSaved && isChecked) {
                              statusBadge = (
                                <span style={{ fontSize: '11px', color: '#15803D', backgroundColor: '#DCFCE7', padding: '2px 6px', borderRadius: '4px', fontWeight: 600 }}>
                                  ✓ Currently Assigned
                                </span>
                              );
                            } else if (!wasSaved && isChecked) {
                              statusBadge = (
                                <span style={{ fontSize: '11px', color: '#1D4ED8', backgroundColor: '#DBEAFE', padding: '2px 6px', borderRadius: '4px', fontWeight: 600 }}>
                                  + Will Be Assigned
                                </span>
                              );
                            } else if (wasSaved && !isChecked) {
                              statusBadge = (
                                <span style={{ fontSize: '11px', color: '#B91C1C', backgroundColor: '#FEE2E2', padding: '2px 6px', borderRadius: '4px', fontWeight: 600 }}>
                                  − Will Be Removed
                                </span>
                              );
                            }

                            return (
                              <label
                                key={c.id}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: '10px',
                                  padding: '8px 6px',
                                  fontSize: '13px',
                                  cursor: isArchived ? 'not-allowed' : 'pointer',
                                  borderBottom: '1px solid #F1F5F9',
                                  backgroundColor: isChecked ? '#F0F9FF' : 'transparent',
                                  borderRadius: '4px',
                                  marginBottom: '2px',
                                }}
                              >
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  disabled={isArchived || savingColleges}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setSelectedCollegeIdsForAssign([...selectedCollegeIdsForAssign, c.id]);
                                    } else {
                                      setSelectedCollegeIdsForAssign(selectedCollegeIdsForAssign.filter((id) => id !== c.id));
                                    }
                                  }}
                                  style={{ cursor: isArchived ? 'not-allowed' : 'pointer' }}
                                />
                                <span
                                  style={{
                                    fontWeight: 700,
                                    color: '#3730A3',
                                    backgroundColor: '#EEF2FF',
                                    padding: '2px 6px',
                                    borderRadius: '4px',
                                    fontSize: '11px',
                                  }}
                                >
                                  {c.code}
                                </span>
                                <span style={{ fontWeight: isChecked ? 600 : 400, color: '#0F172A' }}>
                                  {c.name}
                                </span>
                                <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '10px' }}>
                                  <span style={{ color: '#64748B', fontSize: '12px' }}>
                                    {c.candidates_count || 0} students
                                  </span>
                                  {statusBadge}
                                </div>
                              </label>
                            );
                          })
                        ) : (
                          <div style={{ padding: '20px', textAlign: 'center', color: '#94A3B8', fontSize: '13px' }}>
                            {collegeSearchQuery ? `No institutions match "${collegeSearchQuery}".` : 'No institutions available.'}
                          </div>
                        )}
                      </div>

                      {/* Footer Actions */}
                      <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                        <button
                          type="button"
                          disabled={savingColleges || isArchived}
                          onClick={handleSaveColleges}
                          style={{
                            backgroundColor: isArchived ? '#94A3B8' : '#0B2E6F',
                            color: '#FFFFFF',
                            border: 'none',
                            borderRadius: '6px',
                            padding: '9px 20px',
                            fontWeight: 700,
                            fontSize: '13px',
                            cursor: isArchived || savingColleges ? 'not-allowed' : 'pointer',
                          }}
                        >
                          {savingColleges ? 'Saving Assignments...' : 'Save College Assignments'}
                        </button>
                        <button
                          type="button"
                          disabled={savingColleges}
                          onClick={() => {
                            setSelectedCollegeIdsForAssign(currentlySavedIds);
                            setCollegeAssignError(null);
                          }}
                          style={{
                            backgroundColor: '#FFFFFF',
                            color: '#475569',
                            border: '1px solid #CBD5E1',
                            borderRadius: '6px',
                            padding: '8px 16px',
                            fontWeight: 600,
                            fontSize: '13px',
                            cursor: 'pointer',
                          }}
                        >
                          Cancel / Revert Changes
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* ─── QUESTION PREVIEW MODAL (PHASE 2.1) ────────────────────── */}
      <ModalPortal isOpen={Boolean(previewQuestion)} onClose={() => setPreviewQuestion(null)}>
        {previewQuestion && (
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '24px',
              width: '640px',
              maxWidth: '92vw',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ backgroundColor: '#EEF2FF', color: '#3730A3', fontWeight: 800, fontSize: '12px', padding: '2px 8px', borderRadius: '4px' }}>
                    #{previewQuestion.id}
                  </span>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#64748B' }}>
                    Section: <strong>{previewQuestion.section_name || previewQuestion.section_type}</strong>
                  </span>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#0B2E6F' }}>
                    • {previewQuestion.marks || 1} Marks
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewQuestion(null)}
                style={{ background: 'none', border: 'none', fontSize: '20px', color: '#94A3B8', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <div style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A', marginBottom: '16px', lineHeight: 1.5, backgroundColor: '#F8FAFC', padding: '14px', borderRadius: '8px', border: '1px solid #E2E8F0' }}>
              {previewQuestion.prompt}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '16px' }}>
              {[
                { key: 'A', text: previewQuestion.option_a },
                { key: 'B', text: previewQuestion.option_b },
                { key: 'C', text: previewQuestion.option_c },
                { key: 'D', text: previewQuestion.option_d },
              ].map(({ key, text }) => {
                const isCorrect = (previewQuestion.correct_option || '').toUpperCase() === key;
                return (
                  <div
                    key={key}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '12px',
                      padding: '10px 14px',
                      borderRadius: '8px',
                      border: isCorrect ? '2px solid #16A34A' : '1px solid #E2E8F0',
                      backgroundColor: isCorrect ? '#F0FDF4' : '#FFFFFF',
                    }}
                  >
                    <span
                      style={{
                        width: '24px',
                        height: '24px',
                        borderRadius: '50%',
                        backgroundColor: isCorrect ? '#16A34A' : '#E2E8F0',
                        color: isCorrect ? '#FFFFFF' : '#475569',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 800,
                        fontSize: '12px',
                      }}
                    >
                      {isCorrect ? '✓' : key}
                    </span>
                    <span style={{ fontSize: '13.5px', color: isCorrect ? '#14532D' : '#334155', fontWeight: isCorrect ? 700 : 500 }}>
                      {text}
                    </span>
                  </div>
                );
              })}
            </div>

            {previewQuestion.explanation && (
              <div style={{ backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', padding: '12px', borderRadius: '8px', marginBottom: '16px', fontSize: '13px' }}>
                <strong style={{ color: '#1D4ED8' }}>Explanation:</strong>
                <div style={{ color: '#1E3A8A', marginTop: '4px', lineHeight: 1.4 }}>{previewQuestion.explanation}</div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => setShowWizardCancelModal(true)}
                style={{
                  backgroundColor: '#FFFFFF',
                  color: '#475569',
                  padding: '12px 22px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => setPreviewQuestion(null)}
                style={{ padding: '8px 18px', backgroundColor: '#0B2E6F', color: '#FFFFFF', border: 'none', borderRadius: '6px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}
              >
                Close Preview
              </button>
            </div>
          </div>
        )}
      </ModalPortal>

      {/* ─── LINK REUSABLE QUESTION POOL MODAL (PHASE 2.1) ─────────────── */}
      <ModalPortal isOpen={Boolean(showLinkPoolModal && assessmentDetail)} onClose={() => setShowLinkPoolModal(false)}>
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '24px',
              width: '560px',
              maxWidth: '92vw',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                  Link Reusable Question Pool
                </h3>
                <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                  Assign a question pool to supply questions for this assessment.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowLinkPoolModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', color: '#94A3B8', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            {linkPoolError && (
              <div style={{ backgroundColor: '#FEF2F2', color: '#DC2626', padding: '10px 14px', borderRadius: '6px', marginBottom: '14px', fontSize: '12px' }}>
                {linkPoolError}
              </div>
            )}

            <form onSubmit={handleLinkPoolSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Select Question Pool *
                </label>
                {availableQuestionPools.length === 0 ? (
                  <div style={{ padding: '12px', backgroundColor: '#FEF3C7', color: '#92400E', borderRadius: '6px', fontSize: '12px' }}>
                    No active question pools available. Create a question pool in the Question Bank first.
                  </div>
                ) : (
                  <select
                    required
                    value={linkPoolForm.pool_id}
                    onChange={(e) => {
                      const pid = e.target.value;
                      setLinkPoolForm({ ...linkPoolForm, pool_id: pid });
                      const chosenPool = availableQuestionPools.find((p) => p.id === pid);
                      const nextMap: Record<number, { target_section_id: number; is_enabled: boolean; question_quota: string }> = {};
                      (chosenPool?.section_breakdown || []).forEach((sb) => {
                        const existingMatch = (assessmentDetail.sections || []).find(
                          (s) => s.section_id === sb.section_id || s.section_code?.toUpperCase() === sb.section_code.toUpperCase()
                        );
                        nextMap[sb.section_id] = {
                          target_section_id: existingMatch ? existingMatch.section_id : sb.section_id,
                          is_enabled: true,
                          question_quota: '',
                        };
                      });
                      setLinkPoolCustomMappings(nextMap);
                    }}
                    style={{
                      width: '100%',
                      padding: '8px 12px',
                      fontSize: '13px',
                      border: '1px solid #CBD5E1',
                      borderRadius: '6px',
                      outline: 'none',
                      backgroundColor: '#FFFFFF',
                    }}
                  >
                    <option value="">-- Choose a Question Pool --</option>
                    {availableQuestionPools
                      .filter((p) => {
                        if (assessmentDetail?.delivery_mode === 'CODING') return p.question_type === 'CODING';
                        if (assessmentDetail?.delivery_mode === 'MCQ') return p.question_type === 'MCQ';
                        return true;
                      })
                      .map((p) => (
                      <option key={p.id} value={p.id}>
                        [{p.code}] {p.name} — {p.question_type || (p.is_mixed ? 'MIXED' : 'UNCLASSIFIED')} ({p.questions_count} questions)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {(() => {
                const selectedPool = availableQuestionPools.find((p) => p.id === linkPoolForm.pool_id);
                if (!selectedPool || !selectedPool.section_breakdown?.length) return null;
                const linkTargetOpts = Array.from(
                  new Map(
                    [
                      ...(assessmentDetail.sections || []).map((s) => ({
                        id: s.section_id,
                        name: s.section_name || s.section_code || `Section ${s.section_id}`,
                        code: s.section_code || '',
                      })),
                      ...availableSections.map((s) => ({ id: s.id, name: s.name, code: s.code })),
                    ].map((opt) => [opt.id, opt])
                  ).values()
                );
                return (
                  <div style={{ backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', borderRadius: '8px', padding: '10px 12px' }}>
                    <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#0B2E6F', marginBottom: '6px' }}>
                      Pool Section Groups ({selectedPool.section_breakdown.length}) — Target Mapping Preview
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {selectedPool.section_breakdown.map((sb) => {
                        const rowCfg = linkPoolCustomMappings[sb.section_id] || {
                          target_section_id: sb.section_id,
                          is_enabled: true,
                          question_quota: '',
                        };
                        return (
                          <div key={sb.section_id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', fontSize: '12px' }}>
                            <span style={{ fontWeight: 600, color: '#334155' }}>
                              {sb.section_name} ({sb.question_count} Qs)
                            </span>
                            <span style={{ color: '#94A3B8' }}>-&gt;</span>
                            <select
                              disabled={Boolean(linkPoolForm.section_id)}
                              value={rowCfg.target_section_id}
                              onChange={(e) => {
                                const val = Number(e.target.value);
                                setLinkPoolCustomMappings((prev) => ({
                                  ...prev,
                                  [sb.section_id]: { ...rowCfg, target_section_id: val },
                                }));
                              }}
                              style={{ padding: '4px 8px', borderRadius: '5px', border: '1px solid #CBD5E1', fontSize: '12px', backgroundColor: '#FFFFFF' }}
                            >
                              {linkTargetOpts.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.name} ({opt.code})
                                </option>
                              ))}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Target Section Allocation (Optional)
                </label>
                <select
                  value={linkPoolForm.section_id}
                  onChange={(e) => setLinkPoolForm({ ...linkPoolForm, section_id: e.target.value })}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    fontSize: '13px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    outline: 'none',
                    backgroundColor: '#FFFFFF',
                  }}
                >
                  <option value="">-- All Sections / Assessment Level --</option>
                  {(assessmentDetail.sections || []).map((sec) => (
                    <option key={sec.section_id} value={String(sec.section_id)}>
                      {sec.section_name} ({sec.section_code}) — Needs {sec.question_count} Qs
                    </option>
                  ))}
                </select>
                <div style={{ fontSize: '11px', color: '#64748B', marginTop: '3px' }}>
                  Choose which curriculum section quota this pool contributes towards.
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Question Count to Draw (Quota)
                </label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={linkPoolForm.question_count}
                  onChange={(e) => setLinkPoolForm({ ...linkPoolForm, question_count: Math.max(1, parseInt(e.target.value) || 1) })}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    fontSize: '13px',
                    border: '1px solid #CBD5E1',
                    borderRadius: '6px',
                    boxSizing: 'border-box',
                  }}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '4px' }}>
                <input
                  type="checkbox"
                  id="randomizePoolCheck"
                  checked={linkPoolForm.randomize}
                  onChange={(e) => setLinkPoolForm({ ...linkPoolForm, randomize: e.target.checked })}
                />
                <label htmlFor="randomizePoolCheck" style={{ fontSize: '13px', color: '#334155', fontWeight: 600 }}>
                  Randomize selection across candidates (Dynamic draw per student)
                </label>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '12px' }}>
                <button
                  type="button"
                  onClick={() => setShowLinkPoolModal(false)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '6px',
                    border: '1px solid #CBD5E1',
                    background: '#FFFFFF',
                    color: '#475569',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={linkingPool || !linkPoolForm.pool_id}
                  style={{
                    padding: '8px 20px',
                    borderRadius: '6px',
                    border: 'none',
                    background: linkingPool || !linkPoolForm.pool_id ? '#94A3B8' : '#1455B8',
                    color: '#FFFFFF',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: linkingPool || !linkPoolForm.pool_id ? 'not-allowed' : 'pointer',
                  }}
                >
                  {linkingPool ? 'Linking...' : 'Link Question Pool →'}
                </button>
              </div>
            </form>
          </div>
      </ModalPortal>

      {/* ─── ADD QUESTIONS FROM BANK MODAL (PHASE 2.1) ───────────────── */}
      <ModalPortal isOpen={Boolean(showAddQuestionsModal && targetSectionForAdd)} onClose={() => setShowAddQuestionsModal(false)}>
        {targetSectionForAdd && (
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '24px',
              width: '720px',
              maxWidth: '92vw',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                  Add Questions to {targetSectionForAdd.section_name} Pool
                </h3>
                <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                  Select questions from the independent Question Bank to include in this assessment round.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAddQuestionsModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', color: '#94A3B8', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleAddQuestionsSubmit}>
              {loadingBankQuestions ? (
                <div style={{ padding: '36px', textAlign: 'center', color: '#64748B' }}>
                  Searching available Question Bank items...
                </div>
              ) : bankQuestionsForAdd.length === 0 ? (
                <div style={{ padding: '36px', textAlign: 'center', color: '#94A3B8', fontSize: '13px' }}>
                  All bank questions for this section are already assigned to this assessment!
                </div>
              ) : (
                <div style={{ maxHeight: '380px', overflowY: 'auto', border: '1px solid #E2E8F0', borderRadius: '8px', marginBottom: '16px' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
                    <thead>
                      <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0', textAlign: 'left' }}>
                        <th style={{ padding: '10px 14px', width: '40px' }}>
                          <input
                            type="checkbox"
                            checked={bankQuestionsForAdd.length > 0 && selectedBankQuestionIds.length === bankQuestionsForAdd.length}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedBankQuestionIds(bankQuestionsForAdd.map((q) => q.id));
                              } else {
                                setSelectedBankQuestionIds([]);
                              }
                            }}
                          />
                        </th>
                        <th style={{ padding: '10px 14px', color: '#64748B', fontWeight: 700 }}>PROMPT</th>
                        <th style={{ padding: '10px 14px', width: '90px', color: '#64748B', fontWeight: 700 }}>DIFFICULTY</th>
                        <th style={{ padding: '10px 14px', width: '70px', color: '#64748B', fontWeight: 700 }}>MARKS</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bankQuestionsForAdd.map((q) => {
                        const isSelected = selectedBankQuestionIds.includes(q.id);
                        return (
                          <tr
                            key={q.id}
                            style={{
                              borderBottom: '1px solid #F1F5F9',
                              backgroundColor: isSelected ? '#F0F7FF' : 'transparent',
                              cursor: 'pointer',
                            }}
                            onClick={() => {
                              setSelectedBankQuestionIds((prev) =>
                                prev.includes(q.id) ? prev.filter((id) => id !== q.id) : [...prev, q.id]
                              );
                            }}
                          >
                            <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => {}}
                                style={{ pointerEvents: 'none' }}
                              />
                            </td>
                            <td style={{ padding: '10px 14px' }}>
                              <div style={{ fontWeight: 600, color: '#0F172A' }}>{q.prompt}</div>
                              {q.category && <div style={{ fontSize: '11px', color: '#64748B' }}>{q.category}</div>}
                            </td>
                            <td style={{ padding: '10px 14px' }}>
                              <span style={{ fontSize: '11px', fontWeight: 700, color: '#475569' }}>{q.difficulty}</span>
                            </td>
                            <td style={{ padding: '10px 14px', fontWeight: 700, color: '#0B2E6F' }}>{q.marks || 1}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: 700, color: '#0B2E6F' }}>
                  {selectedBankQuestionIds.length} Question{selectedBankQuestionIds.length === 1 ? '' : 's'} Selected
                </span>
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button
                    type="button"
                    onClick={() => setShowAddQuestionsModal(false)}
                    style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', fontSize: '13px', cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={addingBankQuestions || selectedBankQuestionIds.length === 0}
                    style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: addingBankQuestions || selectedBankQuestionIds.length === 0 ? '#94A3B8' : '#1455B8', color: '#FFFFFF', fontSize: '13px', fontWeight: 700, cursor: addingBankQuestions || selectedBankQuestionIds.length === 0 ? 'not-allowed' : 'pointer' }}
                  >
                    {addingBankQuestions ? 'Adding...' : `Add Selected (${selectedBankQuestionIds.length}) →`}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}
      </ModalPortal>

      {/* ─── REPLACE QUESTION MODAL (PHASE 2.1) ───────────────────────── */}
      <ModalPortal isOpen={Boolean(showReplaceQuestionModal && replacingQuestion)} onClose={() => setShowReplaceQuestionModal(false)}>
        {replacingQuestion && (
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '24px',
              width: '640px',
              maxWidth: '92vw',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                Replace Question #{replacingQuestion.id}
              </h3>
              <button
                type="button"
                onClick={() => setShowReplaceQuestionModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', color: '#94A3B8', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <div style={{ backgroundColor: '#F8FAFC', padding: '12px', borderRadius: '8px', border: '1px solid #E2E8F0', marginBottom: '16px', fontSize: '13px' }}>
              <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase' }}>Question to be replaced:</div>
              <div style={{ fontWeight: 600, color: '#0F172A', marginTop: '4px' }}>{replacingQuestion.prompt}</div>
            </div>

            <form onSubmit={handleReplaceQuestionSubmit}>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Select Replacement Question from Bank *
                </label>
                <select
                  value={selectedReplacementId || ''}
                  onChange={(e) => setSelectedReplacementId(Number(e.target.value) || null)}
                  required
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: '#FFFFFF' }}
                >
                  <option value="">Choose a replacement question...</option>
                  {replacementOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      #{opt.id} [{opt.difficulty}] - {opt.prompt.slice(0, 70)}...
                    </option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowReplaceQuestionModal(false)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', fontSize: '13px', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={replacingAction || !selectedReplacementId}
                  style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: replacingAction || !selectedReplacementId ? '#94A3B8' : '#1455B8', color: '#FFFFFF', fontSize: '13px', fontWeight: 700, cursor: replacingAction || !selectedReplacementId ? 'not-allowed' : 'pointer' }}
                >
                  {replacingAction ? 'Replacing...' : 'Confirm Replacement →'}
                </button>
              </div>
            </form>
          </div>
        )}
      </ModalPortal>

      {/* 3. AUDIT TRAIL TAB */}
                {detailTab === 'candidates' && (() => {
                  const filteredCandidates = allCandidates.filter((cand) => {
                    if (!candidateSearchQuery.trim()) return true;
                    const q = candidateSearchQuery.toLowerCase();
                    return (
                      cand.full_name?.toLowerCase().includes(q) ||
                      cand.register_number?.toLowerCase().includes(q) ||
                      cand.email?.toLowerCase().includes(q) ||
                      cand.college?.toLowerCase().includes(q)
                    );
                  });

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '12px',
                          backgroundColor: '#F8FAFC',
                          padding: '12px 16px',
                          borderRadius: '10px',
                          border: '1px solid #E2E8F0',
                        }}
                      >
                        <div>
                          <strong style={{ fontSize: '13.5px', color: '#0B2E6F' }}>
                            Assessment-First Direct Candidate Eligibility (Phase 2.1)
                          </strong>
                          <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: '#64748B' }}>
                            Select specific candidates directly eligible to take this assessment, independent of college affiliation.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={handleSaveCandidates}
                          disabled={savingCandidates}
                          style={{
                            padding: '8px 18px',
                            backgroundColor: '#1455B8',
                            color: '#FFFFFF',
                            border: 'none',
                            borderRadius: '8px',
                            fontWeight: 700,
                            fontSize: '12.5px',
                            cursor: savingCandidates ? 'not-allowed' : 'pointer',
                          }}
                        >
                          {savingCandidates ? 'Saving...' : `Save Direct Candidates (${selectedCandidateIdsForAssign.length})`}
                        </button>
                      </div>

                      <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                        <input
                          type="text"
                          value={candidateSearchQuery}
                          onChange={(e) => setCandidateSearchQuery(e.target.value)}
                          placeholder="Search candidates by name, roll number, email, or institution..."
                          style={{
                            flex: 1,
                            padding: '9px 14px',
                            borderRadius: '8px',
                            border: '1px solid #CBD5E1',
                            fontSize: '13px',
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const ids = filteredCandidates.map((c) => c.id);
                            setSelectedCandidateIdsForAssign(Array.from(new Set([...selectedCandidateIdsForAssign, ...ids])));
                          }}
                          style={{
                            padding: '8px 12px',
                            borderRadius: '6px',
                            border: '1px solid #CBD5E1',
                            backgroundColor: '#FFFFFF',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Select All Visible
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedCandidateIdsForAssign([])}
                          style={{
                            padding: '8px 12px',
                            borderRadius: '6px',
                            border: '1px solid #CBD5E1',
                            backgroundColor: '#FFFFFF',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Clear All
                        </button>
                      </div>

                      {loadingCandidates ? (
                        <div style={{ padding: '32px', textAlign: 'center', color: '#64748B' }}>
                          Loading eligible candidate directory...
                        </div>
                      ) : (
                        <div
                          style={{
                            maxHeight: '380px',
                            overflowY: 'auto',
                            border: '1px solid #E2E8F0',
                            borderRadius: '8px',
                          }}
                        >
                          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px', textAlign: 'left' }}>
                            <thead style={{ backgroundColor: '#F8FAFC', position: 'sticky', top: 0 }}>
                              <tr style={{ borderBottom: '1px solid #E2E8F0', color: '#475569' }}>
                                <th style={{ padding: '10px 14px', width: '36px' }}></th>
                                <th style={{ padding: '10px 14px', fontWeight: 700 }}>Candidate</th>
                                <th style={{ padding: '10px 14px', fontWeight: 700 }}>Roll Number</th>
                                <th style={{ padding: '10px 14px', fontWeight: 700 }}>Institution</th>
                                <th style={{ padding: '10px 14px', fontWeight: 700 }}>Department</th>
                              </tr>
                            </thead>
                            <tbody>
                              {filteredCandidates.map((cand) => {
                                const isChecked = selectedCandidateIdsForAssign.includes(cand.id);
                                return (
                                  <tr
                                    key={cand.id}
                                    style={{
                                      borderBottom: '1px solid #F1F5F9',
                                      backgroundColor: isChecked ? '#EFF6FF' : 'transparent',
                                    }}
                                  >
                                    <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() => {
                                          setSelectedCandidateIdsForAssign((prev) =>
                                            prev.includes(cand.id)
                                              ? prev.filter((id) => id !== cand.id)
                                              : [...prev, cand.id]
                                          );
                                        }}
                                        style={{ cursor: 'pointer', accentColor: '#1455B8' }}
                                      />
                                    </td>
                                    <td style={{ padding: '10px 14px', fontWeight: 600, color: '#0B2E6F' }}>
                                      {cand.full_name}
                                    </td>
                                    <td style={{ padding: '10px 14px', fontFamily: 'monospace' }}>
                                      {cand.register_number}
                                    </td>
                                    <td style={{ padding: '10px 14px', color: '#475569' }}>
                                      {cand.college}
                                    </td>
                                    <td style={{ padding: '10px 14px', color: '#64748B' }}>
                                      {cand.department} ({cand.year_of_study || 'N/A'})
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {detailTab === 'audit' && (
                  <div>
                    {Array.isArray(assessmentDetail.audit_logs) && assessmentDetail.audit_logs.length > 0 ? (
                      <div style={{ border: '1px solid #E2E8F0', borderRadius: '8px', overflow: 'hidden', maxHeight: '280px', overflowY: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                          <thead>
                            <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                              <th style={{ padding: '8px 12px', fontWeight: 700 }}>TIMESTAMP</th>
                              <th style={{ padding: '8px 12px', fontWeight: 700 }}>ACTION</th>
                              <th style={{ padding: '8px 12px', fontWeight: 700 }}>PERFORMED BY</th>
                              <th style={{ padding: '8px 12px', fontWeight: 700 }}>DETAILS</th>
                            </tr>
                          </thead>
                          <tbody>
                            {assessmentDetail.audit_logs.map((log, idx) => (
                              <tr key={log.id || idx} style={{ borderBottom: '1px solid #F1F5F9' }}>
                                <td style={{ padding: '8px 12px', color: '#64748B', whiteSpace: 'nowrap' }}>
                                  {log.timestamp ? new Date(log.timestamp).toLocaleString() : '—'}
                                </td>
                                <td style={{ padding: '8px 12px', fontWeight: 700, color: '#0B2E6F' }}>
                                  {log.action || 'ACTION'}
                                </td>
                                <td style={{ padding: '8px 12px' }}>
                                  {log.performed_by_name || 'System'}
                                </td>
                                <td style={{ padding: '8px 12px', color: '#475569' }}>
                                  <code style={{ fontSize: '11px', background: '#F1F5F9', padding: '2px 4px', borderRadius: '3px' }}>
                                    {typeof log.details === 'object' && log.details !== null
                                      ? JSON.stringify(log.details)
                                      : String(log.details || '{}')}
                                  </code>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div style={{ padding: '24px', textAlign: 'center', color: '#94A3B8', fontStyle: 'italic' }}>
                        No audit records captured yet.
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : null}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '24px' }}>
              <button
                onClick={handleCloseDetail}
                style={{ backgroundColor: '#0B2E6F', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '8px 18px', fontWeight: 700, cursor: 'pointer' }}
              >
                Close
              </button>
            </div>
          </div>
      </ModalPortal>
    </PageContainer>
  );
}
