import { useState, useEffect, useMemo } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  adminKeys,
  patchQuestionInCaches,
  prependQuestionInCaches,
  prependSectionInCache,
  removeQuestionsFromCaches,
  useDebouncedValue,
} from '../../api/adminQueries';
import {
  getAdminQuestions,
  getAdminQuestion,
  createAdminQuestion,
  updateAdminQuestion,
  toggleAdminQuestion,
  bulkUpdateAdminQuestions,
  deleteAdminQuestion,
  bulkDeleteAdminQuestions,
  archiveAdminQuestion,
  previewAdminQuestionsCSV,
  importAdminQuestionsCSV,
  getAdminAssessments,
  getAdminSections,
  createAdminSection,
  assignAdminAssessmentQuestions,
  getAdminQuestionPools,
  bulkAssignQuestionsToPool,
  type AdminQuestion,
  type AdminAssessment,
  type AdminSection,
  type AdminQuestionPool,
  type CSVImportPreviewResponse,
  type SectionMappingRule,
} from '../../api/admin';
import { AdminQuestionEditorModal, isCodingQuestion } from './AdminQuestionEditorModal';
import { AdminCodingQuestionModal } from './AdminCodingQuestionModal';
import { AdminQuestionPoolsView } from './AdminQuestionPoolsView';
import { ImportCodingJsonModal } from './ImportCodingJsonModal';
import { useAdminTheme } from '../../utils/adminTheme';
import { OdometerCard } from '../../components/admin/OdometerCard';
import { PageContainer, SectionHeader, StatusBadge } from '../../components/ui';

interface AdminQuestionsViewProps {
  initialAssessmentId?: string;
}

/**
 * Resolves the display name for a question's section.
 * Priority:
 * 1. Direct section_name from the API serializer (e.g. "Section A", "Coding Fundamentals", "Aptitude").
 * 2. Matched name from loaded sections by section_id.
 * 3. Matched name from loaded sections by section_type (section code, e.g. "SECA" -> "Section A").
 * 4. Standard fallback labels for legacy codes: "APTITUDE" -> "Aptitude", "CODING" -> "Coding".
 * 5. Clean custom code string if not matched.
 * 6. "Unassigned" fallback when no section exists.
 */
function getQuestionSectionDisplay(q: AdminQuestion, sectionsList: AdminSection[]): string {
  if (q.section_name && q.section_name.trim()) {
    return q.section_name.trim();
  }

  if (q.section_id) {
    const matchedById = sectionsList.find((s) => s.id === q.section_id);
    if (matchedById?.name?.trim()) {
      return matchedById.name.trim();
    }
  }

  if (q.section_type && q.section_type.trim()) {
    const rawCode = q.section_type.trim();
    const upperCode = rawCode.toUpperCase();
    const matchedByCode = sectionsList.find((s) => s.code.toUpperCase() === upperCode);
    if (matchedByCode?.name?.trim()) {
      return matchedByCode.name.trim();
    }

    if (upperCode === 'APTITUDE') return 'Aptitude';
    if (upperCode === 'CODING') return 'Coding';

    return rawCode;
  }

  return 'Unassigned';
}

/**
 * Returns distinct badge styles for question sections:
 * - Unassigned: Slate / Gray
 * - Coding: Emerald / Green
 * - Aptitude: Blue
 * - Custom Sections: Purple / Indigo (distinguishable from default sections)
 */
function getSectionBadgeStyle(sectionDisplay: string, sectionType?: string): {
  backgroundColor: string;
  color: string;
  border: string;
} {
  const norm = (sectionDisplay || '').toLowerCase();
  const normType = (sectionType || '').toLowerCase();

  if (norm === 'unassigned' || !sectionDisplay) {
    return {
      backgroundColor: '#F1F5F9',
      color: '#64748B',
      border: '1px solid #CBD5E1',
    };
  }

  if (norm.includes('coding') || normType === 'coding') {
    return {
      backgroundColor: '#ECFDF5',
      color: '#059669',
      border: '1px solid #A7F3D0',
    };
  }

  if (norm.includes('aptitude') || normType === 'aptitude') {
    return {
      backgroundColor: '#EFF6FF',
      color: '#1455B8',
      border: '1px solid #BFDBFE',
    };
  }

  // Custom sections: distinctive purple badge
  return {
    backgroundColor: '#F5F3FF',
    color: '#6D28D9',
    border: '1px solid #DDD6FE',
  };
}

export function AdminQuestionsView({ initialAssessmentId }: AdminQuestionsViewProps) {
  const { tokens } = useAdminTheme();
  const queryClient = useQueryClient();

  // Sub-navigation: Question Bank vs Reusable Question Pools (Phase 2.1 Default: POOLS directory)
  const [activeSubTab, setActiveSubTab] = useState<'BANK' | 'POOLS' | 'UNASSIGNED'>('POOLS');

  // Phase 2.1 Question Bank modals state
  const [previewQuestion, setPreviewQuestion] = useState<AdminQuestion | null>(null);
  const [showCreateSectionModal, setShowCreateSectionModal] = useState(false);
  const [createSectionForm, setCreateSectionForm] = useState({ name: '', code: '', description: '' });
  const [creatingSection, setCreatingSection] = useState(false);
  const [createSectionError, setCreateSectionError] = useState('');

  // Pool Assignment Modal state
  const [showPoolAssignModal, setShowPoolAssignModal] = useState(false);
  const [targetQuestionIdsForPool, setTargetQuestionIdsForPool] = useState<number[]>([]);
  const [selectedAssessmentIdsForPool, setSelectedAssessmentIdsForPool] = useState<string[]>([]);
  const [selectedPoolIds, setSelectedPoolIds] = useState<string[]>([]);
  const [poolAssignTargetType, setPoolAssignTargetType] = useState<'POOLS' | 'ASSESSMENTS'>('POOLS');
  const [assigningToPool, setAssigningToPool] = useState(false);
  const [poolAssignError, setPoolAssignError] = useState('');

  // Selected assessment state
  const [selectedAssessment, setSelectedAssessment] = useState<AdminAssessment | null>(null);
  const [importAssessmentId, setImportAssessmentId] = useState<string>(initialAssessmentId || '');

  // Filters
  const [sectionFilter, setSectionFilter] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState('');
  const [archiveFilter, setArchiveFilter] = useState<'ALL' | 'ACTIVE_ONLY' | 'ARCHIVED_ONLY'>('ACTIVE_ONLY');
  const [importStep, setImportStep] = useState<'UPLOAD' | 'MAP' | 'RESULT'>('UPLOAD');
  const [importPreview, setImportPreview] = useState<CSVImportPreviewResponse | null>(null);
  const [sectionMapping, setSectionMapping] = useState<Record<string, SectionMappingRule>>({});
  const [importCsvText, setImportCsvText] = useState('');
  const [activeFilter, setActiveFilter] = useState('');
  const [assessmentFilter, setAssessmentFilter] = useState(initialAssessmentId || '');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim(), 250);

  // Bulk Selection State
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkUpdating, setBulkUpdating] = useState(false);

  // Bulk edit field checkboxes & values
  const [bulkFields, setBulkFields] = useState({
    section_type: false,
    category: false,
    difficulty: false,
    is_active: false,
  });
  const [bulkValues, setBulkValues] = useState<{
    section_type: string;
    category: string;
    difficulty: 'EASY' | 'MEDIUM' | 'HARD';
    is_active: boolean;
  }>({
    section_type: 'APTITUDE',
    category: '',
    difficulty: 'MEDIUM',
    is_active: true,
  });

  // Dedicated MCQ & Coding Editor Modal state
  const [showMcqEditorModal, setShowMcqEditorModal] = useState(false);
  const [showCodingEditorModal, setShowCodingEditorModal] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<AdminQuestion | null>(null);
  const [savingQuestion, setSavingQuestion] = useState(false);

  // CSV Import Modal state
  const [showImportModal, setShowImportModal] = useState(false);
  const [showCodingJsonModal, setShowCodingJsonModal] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importResult, setImportResult] = useState<{
    success_count: number;
    error_count: number;
    errors: Array<string | { row?: number; error?: string }>;
  } | null>(null);
  const [importing, setImporting] = useState(false);

  // Pagination state (client-side for smooth UX)
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 15;

  const isBankOrUnassigned = activeSubTab !== 'POOLS';

  const { data: sections = [] } = useQuery<AdminSection[]>({
    queryKey: adminKeys.sections,
    queryFn: () => getAdminSections(),
    staleTime: 120_000,
    enabled: isBankOrUnassigned || showImportModal || showCreateSectionModal,
  });

  const { data: assessments = [] } = useQuery<AdminAssessment[]>({
    queryKey: adminKeys.assessmentsList(),
    queryFn: () => getAdminAssessments(),
    staleTime: 60_000,
    enabled: isBankOrUnassigned || Boolean(initialAssessmentId) || showPoolAssignModal || showImportModal,
  });

  const { data: questionPools = [] } = useQuery<AdminQuestionPool[]>({
    queryKey: adminKeys.questionPoolsList(),
    queryFn: () => getAdminQuestionPools(),
    staleTime: 60_000,
    enabled: showPoolAssignModal || showCodingJsonModal || isBankOrUnassigned,
  });

  const questionQueryFilters = useMemo(
    () => ({
      section_type: sectionFilter || undefined,
      difficulty: difficultyFilter || undefined,
      is_active: activeFilter || undefined,
      search: debouncedSearch || undefined,
      assessment_id: assessmentFilter || undefined,
      unassigned: activeSubTab === 'UNASSIGNED' ? true : undefined,
    }),
    [sectionFilter, difficultyFilter, activeFilter, debouncedSearch, assessmentFilter, activeSubTab]
  );

  const {
    data: rawQuestions = [],
    isLoading: loading,
    refetch: refetchQuestions,
  } = useQuery<AdminQuestion[]>({
    queryKey: adminKeys.questionsList(questionQueryFilters),
    queryFn: () => getAdminQuestions(questionQueryFilters),
    enabled: isBankOrUnassigned,
    placeholderData: keepPreviousData,
    staleTime: 45_000,
  });

  const questions = useMemo(() => {
    if (!sectionFilter) return rawQuestions;
    const filterUpper = sectionFilter.trim().toUpperCase();
    const matchedSec = sections.find((s) => s.code.toUpperCase() === filterUpper);
    const targetSecName = matchedSec?.name.trim().toUpperCase();
    return rawQuestions.filter((q) => {
      const qType = (q.section_type || '').trim().toUpperCase();
      const qName = (q.section_name || '').trim().toUpperCase();
      return (
        qType === filterUpper ||
        qName === filterUpper ||
        Boolean(targetSecName && qName === targetSecName)
      );
    });
  }, [rawQuestions, sectionFilter, sections]);

  const loadQuestions = async () => {
    await refetchQuestions();
  };

  useEffect(() => {
    if (!initialAssessmentId || assessments.length === 0) return;
    const match = assessments.find((a) => a.id === initialAssessmentId);
    if (match) {
      setSelectedAssessment(match);
      setAssessmentFilter(match.id);
      setImportAssessmentId(match.id);
    }
  }, [initialAssessmentId, assessments]);

  useEffect(() => {
    setCurrentPage(1);
  }, [activeSubTab, sectionFilter, difficultyFilter, activeFilter, assessmentFilter, debouncedSearch]);

  const handleOpenCreateSection = () => {
    setCreateSectionForm({ name: '', code: '', description: '' });
    setCreateSectionError('');
    setShowCreateSectionModal(true);
  };

  const handleCreateSectionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createSectionForm.name.trim() || !createSectionForm.code.trim()) {
      setCreateSectionError('Section name and code are required.');
      return;
    }
    setCreatingSection(true);
    setCreateSectionError('');
    try {
      const created = await createAdminSection({
        name: createSectionForm.name.trim(),
        code: createSectionForm.code.trim().toUpperCase(),
        description: createSectionForm.description.trim(),
        is_active: true,
      });
      prependSectionInCache(created);
      setShowCreateSectionModal(false);
    } catch (err: any) {
      setCreateSectionError(err?.response?.data?.error || err?.response?.data?.detail || 'Failed to create reusable section.');
    } finally {
      setCreatingSection(false);
    }
  };

  const handleOpenPoolAssign = (questionIds: number[]) => {
    setTargetQuestionIdsForPool(questionIds);
    setSelectedAssessmentIdsForPool([]);
    setSelectedPoolIds([]);
    setPoolAssignError('');
    setShowPoolAssignModal(true);
  };

  const handlePoolAssignSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (poolAssignTargetType === 'POOLS') {
      if (selectedPoolIds.length === 0 || targetQuestionIdsForPool.length === 0) {
        setPoolAssignError('Please select at least one reusable question pool.');
        return;
      }
      setAssigningToPool(true);
      setPoolAssignError('');
      try {
        await bulkAssignQuestionsToPool({
          question_ids: targetQuestionIdsForPool,
          pool_ids: selectedPoolIds,
        });
        alert(`Successfully added ${targetQuestionIdsForPool.length} question(s) to ${selectedPoolIds.length} question pool(s).`);
        setShowPoolAssignModal(false);
        queryClient.invalidateQueries({ queryKey: adminKeys.questionPoolsRoot });
        for (const pId of selectedPoolIds) {
          queryClient.invalidateQueries({ queryKey: adminKeys.questionPoolDetail(pId) });
        }
      } catch (err: any) {
        setPoolAssignError(err?.response?.data?.error || err?.response?.data?.detail || 'Failed to add questions to question pools.');
      } finally {
        setAssigningToPool(false);
      }
    } else {
      if (selectedAssessmentIdsForPool.length === 0 || targetQuestionIdsForPool.length === 0) {
        setPoolAssignError('Please select at least one assessment delivery round.');
        return;
      }
      setAssigningToPool(true);
      setPoolAssignError('');
      try {
        for (const assId of selectedAssessmentIdsForPool) {
          await assignAdminAssessmentQuestions(assId, {
            question_ids: targetQuestionIdsForPool,
            action: 'assign',
          });
        }
        alert(`Successfully assigned ${targetQuestionIdsForPool.length} question(s) to ${selectedAssessmentIdsForPool.length} assessment pool(s).`);
        setShowPoolAssignModal(false);
        queryClient.invalidateQueries({ queryKey: adminKeys.questionsRoot });
        queryClient.invalidateQueries({ queryKey: adminKeys.assessmentsRoot });
        for (const assId of selectedAssessmentIdsForPool) {
          queryClient.invalidateQueries({ queryKey: adminKeys.assessmentDetail(assId) });
        }
      } catch (err: any) {
        setPoolAssignError(err?.response?.data?.error || err?.response?.data?.detail || 'Failed to assign questions to assessment pools.');
      } finally {
        setAssigningToPool(false);
      }
    }
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadQuestions();
  };

  // Pagination computations with Archive Filter (Phase 2.1)
  const questionsFilteredByArchive = questions.filter((q) => {
    if (archiveFilter === 'ACTIVE_ONLY') return !q.is_archived;
    if (archiveFilter === 'ARCHIVED_ONLY') return q.is_archived;
    return true;
  });
  const totalQuestions = questionsFilteredByArchive.length;
  const totalPages = Math.max(1, Math.ceil(totalQuestions / pageSize));
  const startIndex = (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalQuestions);
  const paginatedQuestions = questionsFilteredByArchive.slice(startIndex, endIndex);

  // Selection handlers
  const handleSelectAllCurrentPage = (checked: boolean) => {
    if (checked) {
      const pageIds = paginatedQuestions.map((q) => q.id);
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    } else {
      const pageIds = new Set(paginatedQuestions.map((q) => q.id));
      setSelectedIds((prev) => prev.filter((id) => !pageIds.has(id)));
    }
  };

  const isCurrentPageAllSelected =
    paginatedQuestions.length > 0 &&
    paginatedQuestions.every((q) => selectedIds.includes(q.id));
  const isCurrentPagePartiallySelected =
    paginatedQuestions.some((q) => selectedIds.includes(q.id)) && !isCurrentPageAllSelected;

  const handleToggleSelectRow = (id: number) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleToggleActive = async (id: number) => {
    try {
      const res = await toggleAdminQuestion(id);
      patchQuestionInCaches(id, { is_active: res.is_active });
    } catch {
      alert('Failed to toggle question status.');
    }
  };

  const handleQuickBulkActive = async (newStatus: boolean) => {
    if (selectedIds.length === 0) return;
    const confirmMsg = `Are you sure you want to ${
      newStatus ? 'activate' : 'deactivate'
    } ${selectedIds.length} question(s)?`;
    if (!window.confirm(confirmMsg)) return;

    try {
      setBulkUpdating(true);
      const idsToUpdate = new Set(selectedIds);
      const res = await bulkUpdateAdminQuestions(selectedIds, { is_active: newStatus });
      alert(res.message);
      setSelectedIds([]);
      queryClient.setQueriesData<AdminQuestion[]>(
        { queryKey: adminKeys.questionsRoot },
        (prev) =>
          Array.isArray(prev)
            ? prev.map((q) => (idsToUpdate.has(q.id) ? { ...q, is_active: newStatus } : q))
            : prev
      );
    } catch {
      alert('Failed to apply bulk status update.');
    } finally {
      setBulkUpdating(false);
    }
  };

  const handleToggleArchive = async (q: AdminQuestion) => {
    const targetState = !q.is_archived;
    const confirmMsg = targetState
      ? `Archive question #${q.id}? It will be hidden from new assessments but preserved for past attempt history.`
      : `Restore / Unarchive question #${q.id}?`;
    if (!window.confirm(confirmMsg)) return;

    try {
      const res = await archiveAdminQuestion(q.id, targetState);
      alert(res.message);
      patchQuestionInCaches(q.id, { is_archived: res.is_archived });
    } catch (err: any) {
      alert(err?.response?.data?.detail || err?.response?.data?.error || 'Failed to update archive status.');
    }
  };

  const handleDeleteQuestion = async (q: AdminQuestion) => {
    if (q.can_be_deleted === false) {
      const confirmArchive = window.confirm(
        `Question #${q.id} cannot be permanently deleted because candidates have already answered it in past assessment attempts.\n\nWould you like to ARCHIVE this question instead?\nArchived questions remain preserved for historical attempts but will not be used in future assessments.`
      );
      if (confirmArchive) {
        handleToggleArchive(q);
      }
      return;
    }

    const confirmMsg = `Are you sure you want to permanently delete question #${q.id}?\nThis cannot be undone.`;
    if (!window.confirm(confirmMsg)) return;

    try {
      const res = await deleteAdminQuestion(q.id, {
        assessment_id: assessmentFilter || undefined,
      });
      alert(res.message || 'Question processed successfully.');
      removeQuestionsFromCaches([q.id]);
    } catch (err: unknown) {
      const axErr = err as { response?: { data?: { error?: string; detail?: string } } };
      alert(axErr?.response?.data?.error || axErr?.response?.data?.detail || 'Failed to delete question.');
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) return;
    const confirmMsg = `Are you sure you want to delete ${selectedIds.length} selected question(s)?\n\nReferenced questions will be safely archived to protect candidate attempt history.`;
    if (!window.confirm(confirmMsg)) return;

    setBulkUpdating(true);
    try {
      const idsToProcess = [...selectedIds];
      const res = await bulkDeleteAdminQuestions(idsToProcess, assessmentFilter || undefined);
      alert(res.message || `Processed ${res.deleted_count} deleted and ${res.archived_count} archived.`);
      setSelectedIds([]);
      if (res.archived_count === 0) {
        removeQuestionsFromCaches(idsToProcess);
      } else {
        queryClient.invalidateQueries({ queryKey: adminKeys.questionsRoot });
      }
    } catch (err: unknown) {
      const axErr = err as { response?: { data?: { error?: string; detail?: string } } };
      alert(axErr?.response?.data?.error || axErr?.response?.data?.detail || 'Failed to delete selected questions.');
    } finally {
      setBulkUpdating(false);
    }
  };

  const openBulkModal = (initialField?: 'section_type' | 'difficulty' | 'category' | 'is_active') => {
    setBulkFields({
      section_type: initialField === 'section_type',
      category: initialField === 'category',
      difficulty: initialField === 'difficulty',
      is_active: initialField === 'is_active',
    });
    setBulkValues({
      section_type: sections.length > 0 ? sections[0].code : 'APTITUDE',
      category: '',
      difficulty: 'MEDIUM',
      is_active: true,
    });
    setShowBulkModal(true);
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const hasField =
      bulkFields.section_type ||
      bulkFields.category ||
      bulkFields.difficulty ||
      bulkFields.is_active;

    if (!hasField) {
      alert('Please check at least one field to update across the selected questions.');
      return;
    }

    const payload: {
      section_type?: string;
      category?: string;
      difficulty?: 'EASY' | 'MEDIUM' | 'HARD';
      is_active?: boolean;
    } = {};

    if (bulkFields.section_type) payload.section_type = bulkValues.section_type;
    if (bulkFields.category) payload.category = bulkValues.category;
    if (bulkFields.difficulty) payload.difficulty = bulkValues.difficulty;
    if (bulkFields.is_active) payload.is_active = bulkValues.is_active;

    try {
      setBulkUpdating(true);
      const res = await bulkUpdateAdminQuestions(selectedIds, payload);
      alert(res.message);
      setShowBulkModal(false);
      setSelectedIds([]);
      queryClient.invalidateQueries({ queryKey: adminKeys.questionsRoot });
    } catch (err: unknown) {
      if (typeof err === 'object' && err !== null && 'response' in err) {
        const axErr = err as { response?: { data?: Record<string, string[]> } };
        alert(`Bulk update error: ${JSON.stringify(axErr.response?.data || 'Failed')}`);
      } else {
        alert('Failed to execute bulk update.');
      }
    } finally {
      setBulkUpdating(false);
    }
  };

  // Editor Modal actions
  const openCreateMcqModal = () => {
    setEditingQuestion(null);
    setShowCodingEditorModal(false);
    setShowMcqEditorModal(true);
  };

  const openCreateCodingModal = () => {
    setEditingQuestion(null);
    setShowMcqEditorModal(false);
    setShowCodingEditorModal(true);
  };

  const openEditModal = async (q: AdminQuestion) => {
    const coding = isCodingQuestion(q);
    if (coding) {
      setShowMcqEditorModal(false);
      if (!q.programming_details) {
        try {
          const full = await getAdminQuestion(q.id);
          setEditingQuestion(full);
        } catch {
          setEditingQuestion(q);
        }
      } else {
        setEditingQuestion(q);
      }
      setShowCodingEditorModal(true);
    } else {
      setShowCodingEditorModal(false);
      setEditingQuestion(q);
      setShowMcqEditorModal(true);
    }
  };

  const handleSaveQuestion = async (formData: Partial<AdminQuestion> & { assessment_id?: string; coding_details?: any; question_type?: 'MCQ' | 'CODING' }) => {
    try {
      setSavingQuestion(true);
      if (editingQuestion) {
        const updated = await updateAdminQuestion(editingQuestion.id, formData);
        patchQuestionInCaches(updated);
      } else {
        const created = await createAdminQuestion(formData);
        prependQuestionInCaches(created);
      }

      alert(editingQuestion ? 'Question updated successfully.' : 'New question created successfully.');
      setShowMcqEditorModal(false);
      setShowCodingEditorModal(false);
      setEditingQuestion(null);
      if (formData.assessment_id) {
        queryClient.invalidateQueries({ queryKey: adminKeys.assessmentsRoot });
        queryClient.invalidateQueries({ queryKey: adminKeys.assessmentDetail(formData.assessment_id) });
      }
    } finally {
      setSavingQuestion(false);
    }
  };

  // Phase 2.1 Two-Step CSV Preview and Explicit Section Mapping Handlers
  const handlePreviewCSV = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importFile && !importCsvText.trim()) {
      alert('Please select a CSV file or enter CSV content.');
      return;
    }

    setImporting(true);
    setImportResult(null);
    try {
      const preview = await previewAdminQuestionsCSV(importFile || undefined, importCsvText || undefined);
      setImportPreview(preview);

      // Initialize default mappings for detected sections
      const initialMapping: Record<string, SectionMappingRule> = {};
      preview.detected_sections.forEach((sec) => {
        const detectedLabel = sec.detected_name || sec.raw_section || sec.code;
        if (sec.matched_section_id) {
          initialMapping[sec.code] = {
            action: 'map',
            target_section_id: sec.matched_section_id,
            target_section_name: sec.matched_section_name || detectedLabel,
          };
        } else {
          initialMapping[sec.code] = {
            action: 'create',
            target_section_code: sec.code,
            target_section_name: detectedLabel,
          };
        }
      });
      setSectionMapping(initialMapping);
      setImportStep('MAP');
    } catch (err: any) {
      alert(err?.response?.data?.error || err?.response?.data?.detail || 'Failed to parse CSV preview.');
    } finally {
      setImporting(false);
    }
  };

  const handleConfirmImport = async () => {
    setImporting(true);
    try {
      const res = await importAdminQuestionsCSV(
        importAssessmentId || undefined,
        importFile || undefined,
        importCsvText || undefined,
        sectionMapping
      );
      setImportResult({
        success_count: res.success_count,
        error_count: res.error_count,
        errors: res.errors || [],
      });
      setImportStep('RESULT');
      if (res.success_count > 0) {
        queryClient.invalidateQueries({ queryKey: adminKeys.questionsRoot });
        if (importAssessmentId) {
          queryClient.invalidateQueries({ queryKey: adminKeys.assessmentsRoot });
          queryClient.invalidateQueries({ queryKey: adminKeys.assessmentDetail(importAssessmentId) });
        }
      }
    } catch (err: any) {
      alert(err?.response?.data?.error || err?.response?.data?.detail || 'Import execution failed.');
    } finally {
      setImporting(false);
    }
  };

  const handleResetImportModal = () => {
    setImportStep('UPLOAD');
    setImportFile(null);
    setImportCsvText('');
    setImportPreview(null);
    setSectionMapping({});
    setImportResult(null);
    setShowImportModal(false);
  };

  return (
    <PageContainer>
      {/* ─── SUB-NAVIGATION: BANK VS REUSABLE POOLS ───────────── */}
      <div
        style={{
          display: 'flex',
          gap: '8px',
          borderBottom: `1px solid ${tokens.border}`,
          paddingBottom: '12px',
          flexWrap: 'wrap',
        }}
      >
        <button
          type="button"
          data-testid="questions-subtab-bank"
          onClick={() => setActiveSubTab('BANK')}
          style={{
            padding: '8px 18px',
            borderRadius: '8px',
            fontSize: '13px',
            fontWeight: 700,
            backgroundColor: activeSubTab === 'BANK' ? tokens.cslBlue : tokens.surfaceElevated,
            color: activeSubTab === 'BANK' ? '#FFFFFF' : tokens.textSecondary,
            border: activeSubTab === 'BANK' ? 'none' : `1px solid ${tokens.borderStrong}`,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            boxShadow: activeSubTab === 'BANK' ? '0 2px 4px rgba(20, 85, 184, 0.2)' : 'none',
          }}
        >
          <span>Question Bank</span>
        </button>
        <button
          type="button"
          data-testid="questions-subtab-pools"
          onClick={() => setActiveSubTab('POOLS')}
          style={{
            padding: '8px 18px',
            borderRadius: '8px',
            fontSize: '13px',
            fontWeight: 700,
            backgroundColor: activeSubTab === 'POOLS' ? tokens.cslBlue : tokens.surfaceElevated,
            color: activeSubTab === 'POOLS' ? '#FFFFFF' : tokens.textSecondary,
            border: activeSubTab === 'POOLS' ? 'none' : `1px solid ${tokens.borderStrong}`,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            boxShadow: activeSubTab === 'POOLS' ? '0 2px 4px rgba(20, 85, 184, 0.2)' : 'none',
          }}
        >
          <span>Reusable Question Pools</span>
          {questionPools.length > 0 && (
            <span
              style={{
                backgroundColor: activeSubTab === 'POOLS' ? 'rgba(255,255,255,0.25)' : tokens.border,
                color: activeSubTab === 'POOLS' ? '#FFFFFF' : tokens.textPrimary,
                padding: '1px 6px',
                borderRadius: '10px',
                fontSize: '11px',
              }}
            >
              {questionPools.length}
            </span>
          )}
        </button>
        <button
          type="button"
          data-testid="questions-subtab-unassigned"
          onClick={() => setActiveSubTab('UNASSIGNED')}
          style={{
            padding: '8px 18px',
            borderRadius: '8px',
            fontSize: '13px',
            fontWeight: 700,
            backgroundColor: activeSubTab === 'UNASSIGNED' ? tokens.cslBlue : tokens.surfaceElevated,
            color: activeSubTab === 'UNASSIGNED' ? '#FFFFFF' : tokens.textSecondary,
            border: activeSubTab === 'UNASSIGNED' ? 'none' : `1px solid ${tokens.borderStrong}`,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            boxShadow: activeSubTab === 'UNASSIGNED' ? '0 2px 4px rgba(20, 85, 184, 0.2)' : 'none',
          }}
        >
          <span>Unassigned Questions</span>
        </button>
      </div>

      {activeSubTab === 'POOLS' ? (
        <AdminQuestionPoolsView
          onCreateQuestion={() => openCreateMcqModal()}
          onCreateMcqQuestion={() => openCreateMcqModal()}
          onCreateCodingQuestion={() => openCreateCodingModal()}
          onImportCSV={() => {
            setImportResult(null);
            setShowImportModal(true);
          }}
          onViewCentralBank={() => setActiveSubTab('BANK')}
          onNavigateToAssessment={(assId) => {
            window.location.href = `/csl-admin/?tab=assessments&assessmentId=${assId}`;
          }}
        />
      ) : (
        <>
          <SectionHeader
            title="Independent Question Bank"
            description="Central repository of reusable curriculum items across dynamic sections. Questions can be assigned to multiple assessment pools."
            actions={
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={handleOpenCreateSection}
                  className="csl-btn-secondary"
                >
                  + Create Reusable Section
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setImportResult(null);
                    setShowImportModal(true);
                  }}
                  className="csl-btn-secondary"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                    <polyline points="7 10 12 15 17 10"></polyline>
                    <line x1="12" y1="15" x2="12" y2="3"></line>
                  </svg>
                  <span>Import CSV</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowCodingJsonModal(true)}
                  className="csl-btn-secondary"
                >
                  💻 Import Coding JSON
                </button>

                <button
                  type="button"
                  data-testid="create-mcq-question-btn"
                  onClick={openCreateMcqModal}
                  className="csl-btn-primary"
                >
                  + Create MCQ Question
                </button>

                <button
                  type="button"
                  data-testid="create-coding-question-btn"
                  onClick={openCreateCodingModal}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    padding: '8px 14px',
                    backgroundColor: tokens.codingBg,
                    color: tokens.codingText,
                    border: `1px solid ${tokens.codingBorder}`,
                    borderRadius: '8px',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  &lt;/&gt; + Create Coding Question
                </button>
              </div>
            }
          />

      {/* ─── METRICS CARDS ────────────────────────────────────────── */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
          gap: '16px',
        }}
      >
        <OdometerCard label="Total Bank Questions" value={questions.length} subtitle="All curriculum tracks" />
        <OdometerCard label="Active Questions" value={questions.filter((q) => q.is_active && !q.is_archived).length} subtitle="Live for delivery" accent="green" />
        <OdometerCard label="Reusable Sections" value={sections.length} subtitle="Section buckets" accent="indigo" />
        <OdometerCard label="Archived Questions" value={questions.filter((q) => q.is_archived).length} subtitle="Retained historical items" accent="amber" />
      </div>

      {/* ─── SECTION NAVIGATION TAB PILLS ───────────────── */}
      <div
        style={{
          display: 'flex',
          gap: '8px',
          alignItems: 'center',
          overflowX: 'auto',
          paddingBottom: '4px',
        }}
      >
        <button
          type="button"
          onClick={() => {
            setSectionFilter('');
          }}
          style={{
            padding: '7px 14px',
            borderRadius: '20px',
            border: !sectionFilter ? `1.5px solid ${tokens.cslBlue}` : `1px solid ${tokens.border}`,
            backgroundColor: !sectionFilter ? tokens.cslBlueSoftBg : tokens.surfaceCard,
            color: !sectionFilter ? tokens.cslBlueSoftText : tokens.textSecondary,
            fontWeight: !sectionFilter ? 700 : 500,
            fontSize: '13px',
            cursor: 'pointer',
            whiteSpace: 'nowrap',
            transition: 'all 0.15s ease',
          }}
        >
          All Questions ({questions.length})
        </button>

        {sections.map((sec) => {
          const count = questions.filter(
            (q) => (q.section_type || '').toUpperCase() === sec.code.toUpperCase() || q.section_id === sec.id
          ).length;
          const isSelected = sectionFilter.toUpperCase() === sec.code.toUpperCase();

          return (
            <button
              key={sec.id}
              type="button"
              onClick={() => {
                setSectionFilter(sec.code);
              }}
              style={{
                padding: '7px 14px',
                borderRadius: '20px',
                border: isSelected ? `1.5px solid ${tokens.codingBorder}` : `1px solid ${tokens.border}`,
                backgroundColor: isSelected ? tokens.codingBg : tokens.surfaceCard,
                color: isSelected ? tokens.codingText : tokens.textSecondary,
                fontWeight: isSelected ? 700 : 500,
                fontSize: '13px',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                transition: 'all 0.15s ease',
              }}
            >
              {sec.name} ({count})
            </button>
          );
        })}
      </div>

      {/* ─── FILTER TOOLBAR ────────────────────────────────────────── */}
      <div
        className="csl-card"
        style={{
          padding: '12px 16px',
          display: 'flex',
          gap: '10px',
          flexWrap: 'wrap',
          alignItems: 'center',
        }}
      >
        <form onSubmit={handleSearchSubmit} style={{ display: 'flex', gap: '8px', flex: 1, minWidth: '240px' }}>
          <div style={{ position: 'relative', width: '100%' }}>
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke={tokens.textMuted}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }}
            >
              <circle cx="11" cy="11" r="8"></circle>
              <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
            </svg>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search question prompt..."
              style={{
                padding: '8px 12px 8px 36px',
                borderRadius: '8px',
                border: `1px solid ${tokens.border}`,
                backgroundColor: tokens.inputBg,
                color: tokens.textPrimary,
                fontSize: '13px',
                width: '100%',
                boxSizing: 'border-box',
                outlineColor: tokens.cslBlue,
              }}
            />
          </div>
          <button
            type="submit"
            className="csl-btn-primary"
            style={{ padding: '8px 16px' }}
          >
            Filter
          </button>
        </form>

        <select
          value={sectionFilter}
          onChange={(e) => setSectionFilter(e.target.value)}
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            border: `1px solid ${tokens.border}`,
            fontSize: '13px',
            backgroundColor: tokens.inputBg,
            fontWeight: 500,
            color: tokens.textPrimary,
            outlineColor: tokens.cslBlue,
          }}
        >
          <option value="">All Sections</option>
          {sections.map((sec) => (
            <option key={sec.id} value={sec.code}>
              {sec.name} ({sec.code})
            </option>
          ))}
          {!sections.some((s) => s.code === 'APTITUDE') && <option value="APTITUDE">Aptitude</option>}
          {!sections.some((s) => s.code === 'CODING') && <option value="CODING">Coding Fundamentals</option>}
        </select>

        <select
          value={difficultyFilter}
          onChange={(e) => setDifficultyFilter(e.target.value)}
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            border: `1px solid ${tokens.border}`,
            fontSize: '13px',
            backgroundColor: tokens.inputBg,
            fontWeight: 500,
            color: tokens.textPrimary,
            outlineColor: tokens.cslBlue,
          }}
        >
          <option value="">All Difficulties</option>
          <option value="EASY">Easy</option>
          <option value="MEDIUM">Medium</option>
          <option value="HARD">Hard</option>
        </select>

        <select
          value={activeFilter}
          onChange={(e) => setActiveFilter(e.target.value)}
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            border: `1px solid ${tokens.border}`,
            fontSize: '13px',
            backgroundColor: tokens.inputBg,
            fontWeight: 500,
            color: tokens.textPrimary,
            outlineColor: tokens.cslBlue,
          }}
        >
          <option value="">All Statuses</option>
          <option value="true">Active Only</option>
          <option value="false">Inactive Only</option>
        </select>

        <select
          value={archiveFilter}
          onChange={(e) => setArchiveFilter(e.target.value as any)}
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            border: `1px solid ${tokens.border}`,
            fontSize: '13px',
            backgroundColor: tokens.inputBg,
            fontWeight: 500,
            color: tokens.textPrimary,
            outlineColor: tokens.cslBlue,
          }}
        >
          <option value="ACTIVE_ONLY">Active Library (Hide Archived)</option>
          <option value="ARCHIVED_ONLY">Archived Library Only</option>
          <option value="ALL">All (Active & Archived)</option>
        </select>

        <select
          value={assessmentFilter}
          onChange={(e) => setAssessmentFilter(e.target.value)}
          style={{
            padding: '8px 12px',
            borderRadius: '8px',
            border: `1px solid ${tokens.border}`,
            fontSize: '13px',
            backgroundColor: tokens.inputBg,
            fontWeight: 500,
            color: tokens.textPrimary,
            outlineColor: tokens.cslBlue,
          }}
        >
          <option value="">All Assessments</option>
          {assessments.map((a) => (
            <option key={a.id} value={a.id}>
              {a.code} — {a.title}
            </option>
          ))}
        </select>

        {(sectionFilter || difficultyFilter || activeFilter || assessmentFilter || search) && (
          <button
            onClick={() => {
              setSectionFilter('');
              setDifficultyFilter('');
              setActiveFilter('');
              setAssessmentFilter('');
              setSearch('');
            }}
            className="csl-btn-secondary"
            style={{ padding: '8px 12px', fontSize: '12px' }}
          >
            Reset
          </button>
        )}
      </div>

      {/* ─── BULK ACTIONS BAR (DURING SELECTION) ───────────────────── */}
      {selectedIds.length > 0 && (
        <div
          style={{
            backgroundColor: '#FFFDF5',
            border: '1.5px solid #F5B83D',
            borderRadius: '12px',
            padding: '12px 20px',
            marginBottom: '16px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            boxShadow: '0 4px 14px rgba(245, 184, 61, 0.15)',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '32px',
                height: '32px',
                borderRadius: '8px',
                backgroundColor: '#FFD45C',
                color: '#0B2E6F',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '16px',
                fontWeight: 800,
              }}
            >
              ✓
            </div>
            <div>
              <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0B2E6F' }}>
                {selectedIds.length} questions selected
              </div>
              <div style={{ fontSize: '11px', color: '#64748B' }}>
                You can apply bulk actions to the selected questions.
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => handleOpenPoolAssign(selectedIds)}
              disabled={bulkUpdating}
              style={{
                padding: '7px 14px',
                backgroundColor: '#7C3AED',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              <span>Assign to Pool ({selectedIds.length})</span>
            </button>

            <button
              onClick={() => openBulkModal('section_type')}
              disabled={bulkUpdating}
              style={{
                padding: '7px 14px',
                backgroundColor: '#FFFFFF',
                color: '#0B2E6F',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
                <line x1="7" y1="7" x2="7.01" y2="7"></line>
              </svg>
              <span>Change Section</span>
            </button>

            <button
              onClick={() => openBulkModal('difficulty')}
              disabled={bulkUpdating}
              style={{
                padding: '7px 14px',
                backgroundColor: '#FFFFFF',
                color: '#0B2E6F',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="20" x2="18" y2="10"></line>
                <line x1="12" y1="20" x2="12" y2="4"></line>
                <line x1="6" y1="20" x2="6" y2="14"></line>
              </svg>
              <span>Change Difficulty</span>
            </button>

            <button
              onClick={() => handleQuickBulkActive(true)}
              disabled={bulkUpdating}
              style={{
                padding: '7px 14px',
                backgroundColor: '#DCFCE7',
                color: '#166534',
                border: '1px solid #86EFAC',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
              <span>Activate</span>
            </button>

            <button
              onClick={() => handleQuickBulkActive(false)}
              disabled={bulkUpdating}
              style={{
                padding: '7px 14px',
                backgroundColor: '#FEE2E2',
                color: '#991B1B',
                border: '1px solid #FECACA',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
              }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10"></circle>
                <line x1="8" y1="12" x2="16" y2="12"></line>
              </svg>
              <span>Deactivate</span>
            </button>

            <button
              onClick={handleBulkDelete}
              disabled={bulkUpdating}
              style={{
                padding: '7px 14px',
                backgroundColor: '#FEF2F2',
                color: '#DC2626',
                border: '1px solid #FCA5A5',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
              }}
              title="Delete or safely archive selected questions"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6"></polyline>
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
              </svg>
              <span>Delete ({selectedIds.length})</span>
            </button>

            <button
              onClick={() => setSelectedIds([])}
              style={{
                padding: '7px 12px',
                backgroundColor: 'transparent',
                color: '#64748B',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Clear Selection
            </button>
          </div>
        </div>
      )}

      {/* ─── QUESTIONS TABLE ───────────────────────────────────────── */}
      <div
        style={{
          backgroundColor: tokens.surfaceCard,
          borderRadius: '14px',
          border: `1px solid ${tokens.border}`,
          overflow: 'hidden',
          boxShadow: tokens.cardShadow,
        }}
      >
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px', color: tokens.textPrimary }}>
          <thead>
            <tr style={{ backgroundColor: tokens.surfaceElevated, borderBottom: `1.5px solid ${tokens.border}`, color: tokens.textSecondary }}>
              <th style={{ padding: '12px 14px', width: '40px', textAlign: 'center' }}>
                <input
                  type="checkbox"
                  checked={isCurrentPageAllSelected}
                  ref={(input) => {
                    if (input) input.indeterminate = isCurrentPagePartiallySelected;
                  }}
                  onChange={(e) => handleSelectAllCurrentPage(e.target.checked)}
                  style={{ width: '16px', height: '16px', accentColor: '#1455B8', cursor: 'pointer' }}
                  title="Select all on this page"
                />
              </th>
              <th style={{ padding: '12px 14px', width: '60px' }}>ID ↕</th>
              <th style={{ padding: '12px 14px', minWidth: '130px', width: '130px' }}>Section ↕</th>
              <th style={{ padding: '12px 14px' }}>Question Prompt</th>
              <th style={{ padding: '12px 14px', width: '70px', textAlign: 'center' }}>Correct ↕</th>
              <th style={{ padding: '12px 14px', width: '90px', textAlign: 'center' }}>Difficulty ↕</th>
              <th style={{ padding: '12px 14px', width: '60px', textAlign: 'center' }}>Marks</th>
              <th style={{ padding: '12px 14px', width: '130px', textAlign: 'center' }}>Status</th>
              <th style={{ padding: '12px 14px', width: '180px', textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={10} style={{ padding: '36px', textAlign: 'center', color: '#6B7280' }}>
                  Loading questions from bank...
                </td>
              </tr>
            ) : paginatedQuestions.length === 0 ? (
              <tr>
                <td colSpan={10} style={{ padding: '48px 24px', textAlign: 'center' }}>
                  <div style={{ maxWidth: '420px', margin: '0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
                    <div style={{ width: '48px', height: '48px', borderRadius: '50%', backgroundColor: '#EFF6FF', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#1455B8' }}>
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="12" r="10"></circle>
                        <line x1="12" y1="8" x2="12" y2="12"></line>
                        <line x1="12" y1="16" x2="12.01" y2="16"></line>
                      </svg>
                    </div>
                    <div style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A' }}>
                      {selectedAssessment ? `No questions in "${selectedAssessment.title}" pool` : 'No questions found'}
                    </div>
                    <p style={{ fontSize: '13px', color: '#64748B', margin: 0, lineHeight: 1.5 }}>
                      {selectedAssessment
                        ? 'This assessment pool is currently empty. Add individual questions or import questions in bulk via CSV to satisfy section quotas.'
                        : 'No questions match the current filter criteria or the question bank is empty.'}
                    </p>
                    <div style={{ display: 'flex', gap: '10px', marginTop: '6px' }}>
                      <button
                        type="button"
                        onClick={openCreateMcqModal}
                        style={{
                          padding: '8px 14px',
                          backgroundColor: '#1455B8',
                          color: '#FFFFFF',
                          border: 'none',
                          borderRadius: '8px',
                          fontSize: '13px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        + Create MCQ
                      </button>
                      <button
                        type="button"
                        onClick={openCreateCodingModal}
                        style={{
                          padding: '8px 14px',
                          backgroundColor: '#0F172A',
                          color: '#38BDF8',
                          border: '1px solid #0EA5E9',
                          borderRadius: '8px',
                          fontSize: '13px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        &lt;/&gt; + Create Coding
                      </button>
                      <button
                        onClick={() => {
                          if (selectedAssessment) setImportAssessmentId(selectedAssessment.id);
                          setShowImportModal(true);
                        }}
                        style={{
                          padding: '8px 16px',
                          backgroundColor: '#FFFFFF',
                          color: '#0B2E6F',
                          border: '1px solid #CBD5E1',
                          borderRadius: '8px',
                          fontSize: '13px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Import CSV
                      </button>
                    </div>
                  </div>
                </td>
              </tr>
            ) : (
              paginatedQuestions.map((q) => {
                const isSelected = selectedIds.includes(q.id);

                return (
                  <tr
                    key={q.id}
                    style={{
                      borderBottom: '1px solid #F1F5F9',
                      backgroundColor: isSelected ? 'rgba(20, 85, 184, 0.05)' : 'transparent',
                      transition: 'background-color 0.1s ease',
                    }}
                    onMouseEnter={(e) => {
                      if (!isSelected) e.currentTarget.style.backgroundColor = '#F8FAFC';
                    }}
                    onMouseLeave={(e) => {
                      if (!isSelected) e.currentTarget.style.backgroundColor = 'transparent';
                    }}
                  >
                    <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => handleToggleSelectRow(q.id)}
                        style={{ width: '15px', height: '15px', accentColor: tokens.cslBlue, cursor: 'pointer' }}
                      />
                    </td>
                    <td className="csl-tabular" style={{ padding: '12px 14px', fontFamily: tokens.monoFamily, color: tokens.textMuted, fontWeight: 600 }}>
                      #{q.id}
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      {(() => {
                        const sectionDisplay = getQuestionSectionDisplay(q, sections);
                        const badgeStyle = getSectionBadgeStyle(sectionDisplay, q.section_type);
                        return (
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '3px 10px',
                              borderRadius: '9999px',
                              fontSize: '11px',
                              fontWeight: 600,
                              whiteSpace: 'nowrap',
                              ...badgeStyle,
                            }}
                          >
                            {sectionDisplay}
                          </span>
                        );
                      })()}
                    </td>
                    <td style={{ padding: '12px 14px', color: tokens.textPrimary }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '3px' }}>
                        {isCodingQuestion(q) && (
                          <StatusBadge label="</> CODING" variant="coding" size="sm" dot={false} />
                        )}
                        <span style={{ fontWeight: 600, lineHeight: 1.45, color: tokens.textPrimary }}>
                          {q.prompt.length > 110 ? `${q.prompt.slice(0, 110)}...` : q.prompt}
                        </span>
                      </div>
                      {isCodingQuestion(q) ? (
                        <div style={{ fontSize: '11.5px', color: tokens.textSecondary, display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          <span>
                            Languages: {(q.programming_details?.allowed_languages || ['python']).join(', ').toUpperCase()}
                          </span>
                          <span>•</span>
                          <span className="csl-tabular">
                            Test Cases: {q.programming_details?.test_cases?.length ?? 0} ({q.programming_details?.test_cases?.filter((t) => t.is_public).length ?? 0} sample / {q.programming_details?.test_cases?.filter((t) => !t.is_public).length ?? 0} hidden)
                          </span>
                        </div>
                      ) : (
                        <div style={{ fontSize: '11.5px', color: tokens.textMuted }}>
                          A: {q.option_a.slice(0, 24)} | B: {q.option_b.slice(0, 24)} | C: {q.option_c.slice(0, 24)} | D: {q.option_d.slice(0, 24)}
                        </div>
                      )}
                      {q.pool_memberships && q.pool_memberships.length > 0 ? (
                        <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '5px' }}>
                          {q.pool_memberships.map((pool) => (
                            <span
                              key={pool.id}
                              style={{
                                fontSize: '10.5px',
                                fontWeight: 600,
                                backgroundColor: tokens.cslBlueSoftBg,
                                color: tokens.cslBlueSoftText,
                                border: `1px solid ${tokens.cslBlueSoftBorder}`,
                                padding: '1px 6px',
                                borderRadius: '4px',
                              }}
                              title={`Pool: ${pool.name}`}
                            >
                              {pool.name}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span
                          style={{
                            fontSize: '10.5px',
                            fontWeight: 600,
                            backgroundColor: tokens.warningBg,
                            color: tokens.warningText,
                            border: `1px solid ${tokens.warningBorder}`,
                            padding: '1px 6px',
                            borderRadius: '4px',
                            marginTop: '5px',
                            display: 'inline-block',
                          }}
                        >
                          Unassigned
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                      {isCodingQuestion(q) ? (
                        <StatusBadge label="TESTS" variant="info" size="sm" dot={false} />
                      ) : (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: '24px',
                            height: '24px',
                            borderRadius: '6px',
                            backgroundColor: tokens.successBg,
                            color: tokens.successText,
                            fontWeight: 700,
                            fontFamily: tokens.monoFamily,
                            border: `1px solid ${tokens.successBorder}`,
                          }}
                        >
                          {q.correct_option}
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                      <StatusBadge
                        status={q.difficulty}
                        variant={q.difficulty === 'EASY' ? 'info' : q.difficulty === 'MEDIUM' ? 'warning' : 'danger'}
                        size="sm"
                        dot={false}
                      />
                    </td>
                    {/* Marks */}
                    <td className="csl-tabular" style={{ padding: '12px 14px', textAlign: 'center', fontWeight: 700, color: tokens.textPrimary }}>
                      {q.marks ?? 1}
                    </td>

                    {/* Status Badges */}
                    <td style={{ padding: '12px 14px', textAlign: 'center' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'center' }}>
                        <button
                          onClick={() => handleToggleActive(q.id)}
                          style={{
                            padding: '2px 8px',
                            borderRadius: '9999px',
                            border: `1px solid ${q.is_active ? tokens.successBorder : tokens.border}`,
                            fontSize: '10.5px',
                            fontWeight: 600,
                            backgroundColor: q.is_active ? tokens.successBg : tokens.surfaceElevated,
                            color: q.is_active ? tokens.successText : tokens.textMuted,
                            cursor: 'pointer',
                          }}
                          title="Toggle Active/Inactive"
                        >
                          {q.is_active ? 'Active' : 'Inactive'}
                        </button>
                        {q.is_archived && <StatusBadge label="Archived" variant="warning" size="sm" dot={false} />}
                      </div>
                    </td>

                    {/* Actions */}
                    <td style={{ padding: '12px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        onClick={() => setPreviewQuestion(q)}
                        className="csl-btn-secondary"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '4px 8px',
                          fontSize: '11.5px',
                        }}
                        title="Preview question options and details"
                      >
                        👁️ Preview
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenPoolAssign([q.id])}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '4px 8px',
                          marginLeft: '4px',
                          backgroundColor: tokens.codingBg,
                          border: `1px solid ${tokens.codingBorder}`,
                          borderRadius: '6px',
                          color: tokens.codingText,
                          fontSize: '11.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                        title="Assign to one or more assessment pools"
                      >
                        🎯 Pool
                      </button>

                      <button
                        onClick={() => openEditModal(q)}
                        className="csl-btn-secondary"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '4px 8px',
                          marginLeft: '4px',
                          fontSize: '11.5px',
                        }}
                        title="Edit question"
                      >
                        ✏️ Edit
                      </button>

                      <button
                        onClick={() => handleToggleArchive(q)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '4px 8px',
                          backgroundColor: q.is_archived ? tokens.cslBlueSoftBg : tokens.warningBg,
                          border: `1px solid ${q.is_archived ? tokens.cslBlueSoftBorder : tokens.warningBorder}`,
                          borderRadius: '6px',
                          color: q.is_archived ? tokens.cslBlueSoftText : tokens.warningText,
                          fontSize: '11.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          marginLeft: '4px',
                        }}
                        title={q.is_archived ? 'Restore / Unarchive question' : 'Archive question'}
                      >
                        {q.is_archived ? 'Unarchive' : 'Archive'}
                      </button>

                      <button
                        onClick={() => handleDeleteQuestion(q)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          padding: '4px 8px',
                          backgroundColor: tokens.dangerBg,
                          border: `1px solid ${tokens.dangerBorder}`,
                          borderRadius: '6px',
                          color: tokens.dangerText,
                          fontSize: '11.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          marginLeft: '4px',
                          opacity: q.can_be_deleted === false ? 0.7 : 1,
                        }}
                        title={q.can_be_deleted === false ? 'Locked: used in student attempts. Click to archive instead.' : 'Delete question permanently'}
                      >
                        🗑️ {q.can_be_deleted === false ? 'Locked' : 'Delete'}
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>

        {/* ─── PAGINATION FOOTER ─────────────────────────────────────── */}
        <div
          style={{
            padding: '14px 20px',
            backgroundColor: tokens.surfaceElevated,
            borderTop: `1px solid ${tokens.border}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '12.5px',
            color: tokens.textSecondary,
          }}
        >
          <div className="csl-tabular">
            Showing <strong style={{ color: tokens.textPrimary }}>{totalQuestions > 0 ? startIndex + 1 : 0}</strong> to{' '}
            <strong style={{ color: tokens.textPrimary }}>{endIndex}</strong> of <strong style={{ color: tokens.textPrimary }}>{totalQuestions}</strong> questions
          </div>

          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
            <button
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              className="csl-btn-secondary"
              style={{
                padding: '5px 10px',
                color: currentPage === 1 ? tokens.textMuted : tokens.textPrimary,
                cursor: currentPage === 1 ? 'not-allowed' : 'pointer',
                fontSize: '12px',
              }}
            >
              &lt;
            </button>

            {Array.from({ length: totalPages }, (_, i) => i + 1)
              .filter((page) => {
                // Show first, last, and window around current
                return (
                  page === 1 ||
                  page === totalPages ||
                  Math.abs(page - currentPage) <= 2
                );
              })
              .map((page, idx, arr) => {
                const prev = arr[idx - 1];
                const showEllipsis = prev && page - prev > 1;

                return (
                  <span key={page} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    {showEllipsis && <span style={{ color: tokens.textMuted }}>...</span>}
                    <button
                      onClick={() => setCurrentPage(page)}
                      style={{
                        padding: '5px 10px',
                        borderRadius: '6px',
                        border: page === currentPage ? 'none' : `1px solid ${tokens.border}`,
                        backgroundColor: page === currentPage ? tokens.cslBlue : tokens.surfaceCard,
                        color: page === currentPage ? '#FFFFFF' : tokens.textSecondary,
                        cursor: 'pointer',
                        fontSize: '12px',
                        fontWeight: page === currentPage ? 700 : 500,
                      }}
                    >
                      {page}
                    </button>
                  </span>
                );
              })}

            <button
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage === totalPages || totalPages === 0}
              className="csl-btn-secondary"
              style={{
                padding: '5px 10px',
                color: currentPage === totalPages ? tokens.textMuted : tokens.textPrimary,
                cursor: currentPage === totalPages ? 'not-allowed' : 'pointer',
                fontSize: '12px',
              }}
            >
              &gt;
            </button>
          </div>
        </div>
      </div>

      {/* ─── BULK EDIT PROPERTIES MODAL ────────────────────────────── */}
      {showBulkModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(11, 46, 111, 0.5)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            zIndex: 1000,
            padding: '20px',
          }}
        >
          <div
            style={{
              maxWidth: '560px',
              width: '100%',
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              padding: '28px',
              boxShadow: '0 20px 40px -10px rgba(11, 46, 111, 0.25)',
              border: '1.5px solid rgba(245, 184, 61, 0.4)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: '0 0 2px 0' }}>
                  Bulk Edit {selectedIds.length} Question(s)
                </h3>
                <p style={{ fontSize: '12px', color: '#64748B', margin: 0 }}>
                  Select which properties to update. Only checked fields will be modified.
                </p>
              </div>
              <button
                onClick={() => setShowBulkModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', color: '#94A3B8', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleBulkSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Field 1: Section Type */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '10px',
                  border: `1.5px solid ${bulkFields.section_type ? '#1455B8' : '#E2E8F0'}`,
                  backgroundColor: bulkFields.section_type ? 'rgba(20, 85, 184, 0.03)' : '#FAF7F3',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700, color: '#0B2E6F', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={bulkFields.section_type}
                      onChange={(e) => setBulkFields({ ...bulkFields, section_type: e.target.checked })}
                      style={{ width: '16px', height: '16px', accentColor: '#1455B8' }}
                    />
                    <span>Update Section Type</span>
                  </label>
                </div>
                <select
                  disabled={!bulkFields.section_type}
                  value={bulkValues.section_type}
                  onChange={(e) => setBulkValues({ ...bulkValues, section_type: e.target.value })}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #CBD5E1',
                    fontSize: '13px',
                    backgroundColor: bulkFields.section_type ? '#FFFFFF' : '#F1F5F9',
                  }}
                >
                  {sections.map((sec) => (
                    <option key={sec.id} value={sec.code}>
                      {sec.name} ({sec.code})
                    </option>
                  ))}
                  {!sections.some((s) => s.code === 'APTITUDE') && <option value="APTITUDE">Aptitude</option>}
                  {!sections.some((s) => s.code === 'CODING') && <option value="CODING">Coding Fundamentals</option>}
                </select>
              </div>

              {/* Field 2: Category */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '10px',
                  border: `1.5px solid ${bulkFields.category ? '#1455B8' : '#E2E8F0'}`,
                  backgroundColor: bulkFields.category ? 'rgba(20, 85, 184, 0.03)' : '#FAF7F3',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700, color: '#0B2E6F', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={bulkFields.category}
                      onChange={(e) => setBulkFields({ ...bulkFields, category: e.target.checked })}
                      style={{ width: '16px', height: '16px', accentColor: '#1455B8' }}
                    />
                    <span>Update Category / Sub-topic</span>
                  </label>
                </div>
                <input
                  type="text"
                  placeholder="e.g. Quantitative Ability, Data Structures, General"
                  disabled={!bulkFields.category}
                  value={bulkValues.category}
                  onChange={(e) => setBulkValues({ ...bulkValues, category: e.target.value })}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #CBD5E1',
                    fontSize: '13px',
                    backgroundColor: bulkFields.category ? '#FFFFFF' : '#F1F5F9',
                    boxSizing: 'border-box',
                  }}
                />
              </div>
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '10px',
                  border: `1.5px solid ${bulkFields.difficulty ? '#1455B8' : '#E2E8F0'}`,
                  backgroundColor: bulkFields.difficulty ? 'rgba(20, 85, 184, 0.03)' : '#FAF7F3',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700, color: '#0B2E6F', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={bulkFields.difficulty}
                      onChange={(e) => setBulkFields({ ...bulkFields, difficulty: e.target.checked })}
                      style={{ width: '16px', height: '16px', accentColor: '#1455B8' }}
                    />
                    <span>Update Difficulty Level</span>
                  </label>
                </div>
                <select
                  disabled={!bulkFields.difficulty}
                  value={bulkValues.difficulty}
                  onChange={(e) => setBulkValues({ ...bulkValues, difficulty: e.target.value as any })}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #CBD5E1',
                    fontSize: '13px',
                    backgroundColor: bulkFields.difficulty ? '#FFFFFF' : '#F1F5F9',
                  }}
                >
                  <option value="EASY">Easy</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="HARD">Hard</option>
                </select>
              </div>

              {/* Field 4: Status */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: '10px',
                  border: `1.5px solid ${bulkFields.is_active ? '#1455B8' : '#E2E8F0'}`,
                  backgroundColor: bulkFields.is_active ? 'rgba(20, 85, 184, 0.03)' : '#FAF7F3',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 700, color: '#0B2E6F', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={bulkFields.is_active}
                      onChange={(e) => setBulkFields({ ...bulkFields, is_active: e.target.checked })}
                      style={{ width: '16px', height: '16px', accentColor: '#1455B8' }}
                    />
                    <span>Update Active Status</span>
                  </label>
                </div>
                <select
                  disabled={!bulkFields.is_active}
                  value={bulkValues.is_active ? 'true' : 'false'}
                  onChange={(e) => setBulkValues({ ...bulkValues, is_active: e.target.value === 'true' })}
                  style={{
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid #CBD5E1',
                    fontSize: '13px',
                    backgroundColor: bulkFields.is_active ? '#FFFFFF' : '#F1F5F9',
                  }}
                >
                  <option value="true">Active (Eligible for tests)</option>
                  <option value="false">Inactive (Excluded from tests)</option>
                </select>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '12px' }}>
                <button
                  type="button"
                  onClick={() => setShowBulkModal(false)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '8px',
                    border: '1.5px solid #CBD5E1',
                    backgroundColor: '#FFFFFF',
                    color: '#475569',
                    fontSize: '13px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={bulkUpdating}
                  style={{
                    padding: '8px 22px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: '#0B2E6F',
                    color: '#FFFFFF',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    opacity: bulkUpdating ? 0.7 : 1,
                  }}
                >
                  {bulkUpdating ? 'Applying Updates...' : `Apply to ${selectedIds.length} Question(s)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── PHASE 2.1 TWO-STEP CSV IMPORT MODAL ───────────────────────── */}
      {showImportModal && (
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
            padding: '20px',
          }}
        >
          <div
            style={{
              maxWidth: importStep === 'MAP' ? '720px' : '560px',
              width: '100%',
              maxHeight: '90vh',
              overflowY: 'auto',
              backgroundColor: '#FFFFFF',
              borderRadius: '16px',
              padding: '28px',
              boxShadow: '0 20px 35px -10px rgba(11, 46, 111, 0.15)',
              border: '1.5px solid rgba(245, 184, 61, 0.3)',
              transition: 'max-width 0.2s ease',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                  Bulk Question Import (CSV)
                </h3>
                <span style={{ fontSize: '12px', color: '#64748B' }}>
                  {importStep === 'UPLOAD' && 'Step 1 of 2: Upload CSV File & Choose Optional Assessment'}
                  {importStep === 'MAP' && 'Step 2 of 2: Explicit Section Mapping & Rule Confirmation'}
                  {importStep === 'RESULT' && 'Import Completed'}
                </span>
              </div>
              <button
                onClick={handleResetImportModal}
                style={{ background: 'none', border: 'none', fontSize: '18px', color: '#94A3B8', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            {/* ─── STEP 1: UPLOAD & PREVIEW ─── */}
            {importStep === 'UPLOAD' && (
              <form onSubmit={handlePreviewCSV}>
                <p style={{ fontSize: '13px', color: '#64748B', lineHeight: 1.5, margin: '0 0 16px 0' }}>
                  Upload a CSV file containing questions. Section codes will be analyzed so you can explicitly map, auto-create, or skip sections before importing.
                </p>

                {/* Optional Assessment Pool Selector */}
                <div style={{ marginBottom: '16px' }}>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#0B2E6F', marginBottom: '6px' }}>
                    Assign Directly to Assessment Pool (Optional)
                  </label>
                  <select
                    value={importAssessmentId}
                    onChange={(e) => setImportAssessmentId(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '9px 12px',
                      borderRadius: '8px',
                      border: '1px solid #CBD5E1',
                      fontSize: '13px',
                      color: '#0F172A',
                      backgroundColor: '#FFFFFF',
                      boxSizing: 'border-box',
                    }}
                  >
                    <option value="">-- Independent Question Bank (No Specific Assessment) --</option>
                    {assessments.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} ({a.code})
                      </option>
                    ))}
                  </select>
                </div>

                {/* File Upload Box */}
                <div
                  style={{
                    border: '2px dashed #CBD5E1',
                    borderRadius: '10px',
                    padding: '20px',
                    textAlign: 'center',
                    marginBottom: '16px',
                    backgroundColor: '#FAF7F3',
                  }}
                >
                  <input
                    type="file"
                    accept=".csv"
                    onChange={(e) => setImportFile(e.target.files?.[0] || null)}
                    style={{ display: 'block', margin: '0 auto' }}
                  />
                  <div style={{ fontSize: '11px', color: '#64748B', marginTop: '8px' }}>
                    Columns expected: prompt, section_type, difficulty, option_a, option_b, option_c, option_d, correct_option, marks, explanation
                  </div>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                  <button
                    type="button"
                    onClick={handleResetImportModal}
                    style={{
                      padding: '8px 16px',
                      borderRadius: '8px',
                      border: '1.5px solid #CBD5E1',
                      backgroundColor: '#FFFFFF',
                      color: '#475569',
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={importing || (!importFile && !importCsvText.trim())}
                    style={{
                      padding: '8px 20px',
                      borderRadius: '8px',
                      border: 'none',
                      backgroundColor: importing || (!importFile && !importCsvText.trim()) ? '#94A3B8' : '#1455B8',
                      color: '#FFFFFF',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: importing ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {importing ? 'Analyzing CSV...' : 'Analyze CSV & Preview Sections →'}
                  </button>
                </div>
              </form>
            )}

            {/* ─── STEP 2: EXPLICIT SECTION MAPPING ─── */}
            {importStep === 'MAP' && importPreview && (
              <div>
                <div
                  style={{
                    backgroundColor: '#EFF6FF',
                    border: '1px solid #BFDBFE',
                    borderRadius: '8px',
                    padding: '12px 16px',
                    marginBottom: '16px',
                    fontSize: '13px',
                    color: '#1E40AF',
                  }}
                >
                  <strong>{importPreview.total_rows} total question row(s) detected</strong> across{' '}
                  <strong>{importPreview.detected_sections.length} section(s)</strong>.
                  <div style={{ fontSize: '11.5px', color: '#3B82F6', marginTop: '2px' }}>
                    Confirm or customize how each section code from your CSV maps to platform sections. No automatic or silent creation will occur.
                  </div>
                </div>

                {importPreview.errors && importPreview.errors.length > 0 && (
                  <div
                    style={{
                      backgroundColor: '#FEF2F2',
                      border: '1px solid #FECACA',
                      borderRadius: '8px',
                      padding: '10px 14px',
                      marginBottom: '16px',
                      fontSize: '12px',
                      color: '#DC2626',
                    }}
                  >
                    <strong>Warnings detected in CSV preview:</strong>
                    <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                      {importPreview.errors.map((err, i) => (
                        <li key={i}>
                          {typeof err === 'string'
                            ? err
                            : `Row ${err?.row ?? '?'}: ${err?.error ?? JSON.stringify(err)}`}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '20px' }}>
                  {importPreview.detected_sections.map((sec) => {
                    const rule = sectionMapping[sec.code] || { action: 'create' };
                    return (
                      <div
                        key={sec.code}
                        style={{
                          border: '1px solid #CBD5E1',
                          borderRadius: '8px',
                          padding: '14px',
                          backgroundColor: '#F8FAFC',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px',
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div>
                            <span style={{ fontFamily: 'monospace', fontWeight: 800, color: '#0B2E6F', fontSize: '13px' }}>
                              [{sec.code}]
                            </span>{' '}
                            <strong style={{ fontSize: '13px', color: '#1E293B' }}>{sec.detected_name}</strong>
                          </div>
                          <span
                            style={{
                              backgroundColor: '#E2E8F0',
                              color: '#334155',
                              padding: '2px 8px',
                              borderRadius: '9999px',
                              fontSize: '11.5px',
                              fontWeight: 700,
                            }}
                          >
                            {sec.row_count} question(s)
                          </span>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '150px 1fr', gap: '10px', alignItems: 'center' }}>
                          <select
                            value={rule.action}
                            onChange={(e) => {
                              const action = e.target.value as 'map' | 'create' | 'skip';
                              setSectionMapping((prev) => ({
                                ...prev,
                                [sec.code]: {
                                  ...prev[sec.code],
                                  action,
                                  target_section_id: action === 'map' ? (sections[0]?.id || undefined) : undefined,
                                  target_section_code: action === 'create' ? sec.code : undefined,
                                  target_section_name: action === 'create' ? sec.detected_name : undefined,
                                },
                              }));
                            }}
                            style={{
                              padding: '8px 10px',
                              borderRadius: '6px',
                              border: '1px solid #CBD5E1',
                              fontSize: '12px',
                              fontWeight: 700,
                              backgroundColor: '#FFFFFF',
                            }}
                          >
                            <option value="map">Map to Section</option>
                            <option value="create">Create New Section</option>
                            <option value="skip">Skip These Rows</option>
                          </select>

                          {rule.action === 'map' && (
                            <select
                              value={rule.target_section_id || ''}
                              onChange={(e) => {
                                const id = parseInt(e.target.value, 10);
                                setSectionMapping((prev) => ({
                                  ...prev,
                                  [sec.code]: {
                                    ...prev[sec.code],
                                    action: 'map',
                                    target_section_id: id,
                                  },
                                }));
                              }}
                              style={{
                                padding: '8px 10px',
                                borderRadius: '6px',
                                border: '1px solid #CBD5E1',
                                fontSize: '12px',
                                backgroundColor: '#FFFFFF',
                              }}
                            >
                              {sections.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name} ({s.code})
                                </option>
                              ))}
                            </select>
                          )}

                          {rule.action === 'create' && (
                            <input
                              type="text"
                              value={rule.target_section_name || sec.detected_name}
                              onChange={(e) => {
                                const val = e.target.value;
                                setSectionMapping((prev) => ({
                                  ...prev,
                                  [sec.code]: {
                                    ...prev[sec.code],
                                    action: 'create',
                                    target_section_code: sec.code,
                                    target_section_name: val,
                                  },
                                }));
                              }}
                              placeholder="New Section Name"
                              style={{
                                padding: '8px 10px',
                                borderRadius: '6px',
                                border: '1px solid #CBD5E1',
                                fontSize: '12px',
                                backgroundColor: '#FFFFFF',
                              }}
                            />
                          )}

                          {rule.action === 'skip' && (
                            <span style={{ fontSize: '12px', color: '#64748B', fontStyle: 'italic' }}>
                              All {sec.row_count} question(s) with section [{sec.code}] will be omitted during import.
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
                  <button
                    type="button"
                    onClick={() => setImportStep('UPLOAD')}
                    style={{
                      padding: '8px 16px',
                      borderRadius: '8px',
                      border: '1.5px solid #CBD5E1',
                      backgroundColor: '#FFFFFF',
                      color: '#475569',
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    ← Back to File Upload
                  </button>

                  <button
                    type="button"
                    onClick={handleConfirmImport}
                    disabled={importing}
                    style={{
                      padding: '8px 22px',
                      borderRadius: '8px',
                      border: 'none',
                      backgroundColor: importing ? '#94A3B8' : '#1455B8',
                      color: '#FFFFFF',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: importing ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {importing ? 'Importing Questions...' : 'Confirm & Execute Import →'}
                  </button>
                </div>
              </div>
            )}

            {/* ─── STEP 3: RESULT ─── */}
            {importStep === 'RESULT' && importResult && (
              <div>
                <div
                  style={{
                    backgroundColor: importResult.error_count > 0 ? '#FEF2F2' : '#F0FDF4',
                    border: `1px solid ${importResult.error_count > 0 ? '#FECACA' : '#BBF7D0'}`,
                    padding: '16px',
                    borderRadius: '8px',
                    marginBottom: '16px',
                    fontSize: '13px',
                  }}
                >
                  <strong style={{ color: importResult.error_count > 0 ? '#DC2626' : '#16A34A', fontSize: '14px' }}>
                    Import Result: {importResult.success_count} question(s) successfully imported.
                  </strong>
                  {importResult.error_count > 0 && (
                    <div style={{ marginTop: '8px', color: '#991B1B' }}>
                      Errors ({importResult.error_count}):
                      <ul style={{ margin: '4px 0 0 16px', padding: 0, fontSize: '12px' }}>
                        {importResult.errors.map((err, i) => (
                          <li key={i}>
                            {typeof err === 'string'
                              ? err
                              : `Row ${err?.row ?? '?'}: ${err?.error ?? JSON.stringify(err)}`}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    onClick={handleResetImportModal}
                    style={{
                      padding: '8px 22px',
                      borderRadius: '8px',
                      border: 'none',
                      backgroundColor: '#0B2E6F',
                      color: '#FFFFFF',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      
      {showCodingJsonModal && (
        <ImportCodingJsonModal
          pools={questionPools}
          onClose={() => setShowCodingJsonModal(false)}
          onSuccess={() => {
            queryClient.invalidateQueries({ queryKey: adminKeys.questionsRoot });
            queryClient.invalidateQueries({ queryKey: adminKeys.questionPoolsRoot });
          }}
        />
      )}

      {/* ─── QUESTION PREVIEW MODAL (PHASE 2.1) ────────────────────── */}
      {previewQuestion && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 110,
          }}
        >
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
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ backgroundColor: '#EEF2FF', color: '#3730A3', fontWeight: 800, fontSize: '12px', padding: '2px 8px', borderRadius: '4px' }}>
                    #{previewQuestion.id}
                  </span>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#64748B' }}>
                    Section: <strong>{getQuestionSectionDisplay(previewQuestion, sections)}</strong>
                  </span>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#0B2E6F' }}>
                    • {previewQuestion.marks || 1} Marks
                  </span>
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: '4px',
                      backgroundColor: previewQuestion.difficulty === 'EASY' ? '#DCFCE7' : previewQuestion.difficulty === 'MEDIUM' ? '#FEF3C7' : '#FEE2E2',
                      color: previewQuestion.difficulty === 'EASY' ? '#166534' : previewQuestion.difficulty === 'MEDIUM' ? '#92400E' : '#991B1B',
                    }}
                  >
                    {previewQuestion.difficulty}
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

            {isCodingQuestion(previewQuestion) ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '16px' }}>
                {previewQuestion.programming_details?.problem_statement &&
                  previewQuestion.programming_details.problem_statement !== previewQuestion.prompt && (
                    <div style={{ fontSize: '13.5px', color: '#334155', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>
                      {previewQuestion.programming_details.problem_statement}
                    </div>
                  )}
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '11.5px', fontWeight: 700, padding: '4px 10px', borderRadius: '6px', backgroundColor: '#E0F2FE', color: '#0369A1' }}>
                    Languages: {(previewQuestion.programming_details?.allowed_languages || ['python']).join(', ').toUpperCase()}
                  </span>
                  <span style={{ fontSize: '11.5px', fontWeight: 700, padding: '4px 10px', borderRadius: '6px', backgroundColor: '#F1F5F9', color: '#334155' }}>
                    Time: {previewQuestion.programming_details?.time_limit_seconds ?? 2}s • Memory: {previewQuestion.programming_details?.memory_limit_mb ?? 256}MB
                  </span>
                  <span style={{ fontSize: '11.5px', fontWeight: 700, padding: '4px 10px', borderRadius: '6px', backgroundColor: '#F0FDF4', color: '#166534' }}>
                    {(previewQuestion.programming_details?.test_cases || []).filter((t) => t.is_public).length} Sample / {(previewQuestion.programming_details?.test_cases || []).filter((t) => !t.is_public).length} Hidden Cases
                  </span>
                </div>
                {previewQuestion.programming_details?.constraints && (
                  <div style={{ padding: '10px 12px', borderRadius: '8px', backgroundColor: '#F8FAFC', border: '1px solid #E2E8F0', fontSize: '12.5px' }}>
                    <strong>Constraints:</strong>
                    <div style={{ fontFamily: 'monospace', marginTop: '4px', whiteSpace: 'pre-wrap' }}>
                      {previewQuestion.programming_details.constraints}
                    </div>
                  </div>
                )}
              </div>
            ) : (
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
            )}

            {previewQuestion.explanation && (
              <div style={{ backgroundColor: '#EFF6FF', border: '1px solid #BFDBFE', padding: '12px', borderRadius: '8px', marginBottom: '16px', fontSize: '13px' }}>
                <strong style={{ color: '#1D4ED8' }}>Explanation:</strong>
                <div style={{ color: '#1E3A8A', marginTop: '4px', lineHeight: 1.4 }}>{previewQuestion.explanation}</div>
              </div>
            )}

            {previewQuestion.assigned_assessments && previewQuestion.assigned_assessments.length > 0 && (
              <div style={{ marginBottom: '16px' }}>
                <strong style={{ fontSize: '12px', color: '#64748B', textTransform: 'uppercase' }}>Assigned to Assessment Pools:</strong>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' }}>
                  {previewQuestion.assigned_assessments.map((ass) => (
                    <span
                      key={ass.id}
                      style={{
                        backgroundColor: '#EEF2FF',
                        color: '#3730A3',
                        border: '1px solid #C7D2FE',
                        padding: '3px 8px',
                        borderRadius: '6px',
                        fontSize: '12px',
                        fontWeight: 700,
                      }}
                    >
                      {ass.code} — {ass.title}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                type="button"
                onClick={() => {
                  setPreviewQuestion(null);
                  handleOpenPoolAssign([previewQuestion.id]);
                }}
                style={{ padding: '8px 18px', backgroundColor: '#7C3AED', color: '#FFFFFF', border: 'none', borderRadius: '6px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}
              >
                Assign to Pool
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
        </div>
      )}

      {/* ─── CREATE REUSABLE SECTION MODAL (PHASE 2.1) ───────────────── */}
      {showCreateSectionModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 110,
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '24px',
              width: '520px',
              maxWidth: '90vw',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                Create Reusable Assessment Section
              </h3>
              <button
                type="button"
                onClick={() => setShowCreateSectionModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', color: '#94A3B8', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCreateSectionSubmit}>
              {createSectionError && (
                <div style={{ backgroundColor: '#FEF2F2', color: '#DC2626', padding: '10px', borderRadius: '6px', marginBottom: '12px', fontSize: '12px' }}>
                  {createSectionError}
                </div>
              )}

              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Section Name *
                </label>
                <input
                  type="text"
                  value={createSectionForm.name}
                  onChange={(e) => setCreateSectionForm({ ...createSectionForm, name: e.target.value })}
                  placeholder="e.g. Logical Reasoning, System Design, SQL"
                  required
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                />
              </div>

              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Section Code *
                </label>
                <input
                  type="text"
                  value={createSectionForm.code}
                  onChange={(e) => setCreateSectionForm({ ...createSectionForm, code: e.target.value.toUpperCase() })}
                  placeholder="e.g. LOGICAL, SYS_DESIGN, SQL_QUERY"
                  required
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', textTransform: 'uppercase' }}
                />
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Description
                </label>
                <textarea
                  value={createSectionForm.description}
                  onChange={(e) => setCreateSectionForm({ ...createSectionForm, description: e.target.value })}
                  placeholder="Optional section curriculum details..."
                  rows={3}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowCreateSectionModal(false)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', fontSize: '13px', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingSection}
                  style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0B2E6F', color: '#FFFFFF', fontSize: '13px', fontWeight: 700, cursor: creatingSection ? 'not-allowed' : 'pointer' }}
                >
                  {creatingSection ? 'Creating...' : 'Create Section →'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── ASSIGN TO ASSESSMENT POOL MODAL (PHASE 2.1) ─────────────── */}
      {showPoolAssignModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 110,
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '12px',
              padding: '24px',
              width: '560px',
              maxWidth: '90vw',
              boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ fontSize: '18px', fontWeight: 800, color: '#0B2E6F', margin: 0 }}>
                  Assign to Assessment Pools
                </h3>
                <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                  Assigning {targetQuestionIdsForPool.length} question(s) to assessment delivery rounds.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPoolAssignModal(false)}
                style={{ background: 'none', border: 'none', fontSize: '20px', color: '#94A3B8', cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handlePoolAssignSubmit}>
              {poolAssignError && (
                <div style={{ backgroundColor: '#FEF2F2', color: '#DC2626', padding: '10px', borderRadius: '6px', marginBottom: '12px', fontSize: '12px' }}>
                  {poolAssignError}
                </div>
              )}

              <div style={{ display: 'flex', gap: '8px', marginBottom: '14px', borderBottom: '1px solid #E2E8F0', paddingBottom: '8px' }}>
                <button
                  type="button"
                  onClick={() => setPoolAssignTargetType('POOLS')}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontWeight: 700,
                    backgroundColor: poolAssignTargetType === 'POOLS' ? '#1455B8' : '#F1F5F9',
                    color: poolAssignTargetType === 'POOLS' ? '#FFFFFF' : '#475569',
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  Reusable Question Pools ({questionPools.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPoolAssignTargetType('ASSESSMENTS')}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '6px',
                    fontSize: '12px',
                    fontWeight: 700,
                    backgroundColor: poolAssignTargetType === 'ASSESSMENTS' ? '#1455B8' : '#F1F5F9',
                    color: poolAssignTargetType === 'ASSESSMENTS' ? '#FFFFFF' : '#475569',
                    border: 'none',
                    cursor: 'pointer',
                  }}
                >
                  Assessment Rounds ({assessments.length})
                </button>
              </div>

              {poolAssignTargetType === 'POOLS' ? (() => {
                const selectedQuestions = questions.filter((q) => targetQuestionIdsForPool.includes(q.id));
                const hasCoding = selectedQuestions.some((q) => isCodingQuestion(q));
                const hasMcq = selectedQuestions.some((q) => !isCodingQuestion(q));
                const isMixedSelection = hasCoding && hasMcq;
                const selectionType: 'MCQ' | 'CODING' | null = isMixedSelection ? null : hasCoding ? 'CODING' : 'MCQ';

                return (
                  <div style={{ maxHeight: '300px', overflowY: 'auto', border: `1px solid ${tokens.borderStrong}`, borderRadius: '8px', padding: '8px', marginBottom: '16px', backgroundColor: tokens.surfaceCard }}>
                    {isMixedSelection && (
                      <div style={{ backgroundColor: '#FEF2F2', color: '#DC2626', padding: '10px', borderRadius: '6px', marginBottom: '8px', fontSize: '12px', fontWeight: 600 }}>
                        Mixed selection detected (MCQ + Coding). A Question Pool can only contain one question type — please select only MCQ or only Coding questions.
                      </div>
                    )}
                    {questionPools.length === 0 ? (
                      <div style={{ padding: '20px', textAlign: 'center', color: tokens.textMuted, fontSize: '13px' }}>
                        No reusable question pools found. Switch to the &quot;Reusable Question Pools&quot; tab to create one.
                      </div>
                    ) : (
                      questionPools.map((p) => {
                        const isChecked = selectedPoolIds.includes(p.id);
                        const poolType = p.question_type || null;
                        const isCompatible = Boolean(selectionType && poolType && poolType === selectionType);
                        const incompatibilityReason = isMixedSelection
                          ? 'Selection mixes MCQ & Coding'
                          : !poolType
                          ? p.is_mixed
                            ? 'Mixed legacy pool must be reconciled first'
                            : 'Pool type is unclassified'
                          : poolType !== selectionType
                          ? `Requires ${poolType} questions`
                          : '';

                        return (
                          <label
                            key={p.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '10px',
                              padding: '8px 10px',
                              borderRadius: '6px',
                              backgroundColor: isChecked ? tokens.cslBlueSoftBg : 'transparent',
                              cursor: isCompatible ? 'pointer' : 'not-allowed',
                              opacity: isCompatible ? 1 : 0.55,
                              marginBottom: '4px',
                            }}
                          >
                            <input
                              type="checkbox"
                              disabled={!isCompatible}
                              checked={isChecked}
                              onChange={(e) => {
                                if (!isCompatible) return;
                                if (e.target.checked) {
                                  setSelectedPoolIds((prev) => [...prev, p.id]);
                                } else {
                                  setSelectedPoolIds((prev) => prev.filter((id) => id !== p.id));
                                }
                              }}
                              style={{ width: '16px', height: '16px', accentColor: tokens.cslBlue }}
                            />
                            <div style={{ flex: 1 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 700, color: tokens.cslNavy, fontSize: '13px' }}>
                                  [{p.code}] {p.name}
                                </span>
                                <span
                                  style={{
                                    fontSize: '10px',
                                    fontWeight: 800,
                                    padding: '2px 7px',
                                    borderRadius: '9999px',
                                    backgroundColor:
                                      poolType === 'CODING'
                                        ? 'rgba(14, 165, 233, 0.14)'
                                        : poolType === 'MCQ'
                                        ? tokens.cslBlueSoftBg
                                        : 'rgba(245, 158, 11, 0.14)',
                                    color:
                                      poolType === 'CODING'
                                        ? '#0284C7'
                                        : poolType === 'MCQ'
                                        ? tokens.cslBlue
                                        : '#B45309',
                                  }}
                                >
                                  {poolType || (p.is_mixed ? 'MIXED' : 'UNCLASSIFIED')}
                                </span>
                              </div>
                              <div style={{ fontSize: '11px', color: tokens.textMuted }}>
                                Category: {p.category || 'General'} • Questions: {p.questions_count || 0}
                                {incompatibilityReason ? ` • ⚠️ ${incompatibilityReason}` : ''}
                              </div>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                );
              })() : (
                <div style={{ maxHeight: '280px', overflowY: 'auto', border: '1px solid #CBD5E1', borderRadius: '8px', padding: '8px', marginBottom: '16px' }}>
                  {assessments.map((a) => {
                    const isChecked = selectedAssessmentIdsForPool.includes(a.id);
                    return (
                      <label
                        key={a.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          padding: '8px 10px',
                          borderRadius: '6px',
                          backgroundColor: isChecked ? '#F0F7FF' : 'transparent',
                          cursor: 'pointer',
                          marginBottom: '4px',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedAssessmentIdsForPool((prev) => [...prev, a.id]);
                            } else {
                              setSelectedAssessmentIdsForPool((prev) => prev.filter((id) => id !== a.id));
                            }
                          }}
                          style={{ width: '16px', height: '16px', accentColor: '#1455B8' }}
                        />
                        <div>
                          <span style={{ fontWeight: 700, color: '#0B2E6F', fontSize: '13px' }}>
                            [{a.code}] {a.title}
                          </span>
                          <div style={{ fontSize: '11px', color: '#64748B' }}>
                            Status: {a.status} • Questions in pool: {a.pool_questions_count || 0}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowPoolAssignModal(false)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', fontSize: '13px', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={
                    assigningToPool ||
                    (poolAssignTargetType === 'POOLS' ? selectedPoolIds.length === 0 : selectedAssessmentIdsForPool.length === 0)
                  }
                  style={{
                    padding: '8px 20px',
                    borderRadius: '6px',
                    border: 'none',
                    background:
                      assigningToPool ||
                      (poolAssignTargetType === 'POOLS' ? selectedPoolIds.length === 0 : selectedAssessmentIdsForPool.length === 0)
                        ? '#94A3B8'
                        : '#7C3AED',
                    color: '#FFFFFF',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor:
                      assigningToPool ||
                      (poolAssignTargetType === 'POOLS' ? selectedPoolIds.length === 0 : selectedAssessmentIdsForPool.length === 0)
                        ? 'not-allowed'
                        : 'pointer',
                  }}
                >
                  {assigningToPool
                    ? 'Assigning...'
                    : poolAssignTargetType === 'POOLS'
                    ? `Add to ${selectedPoolIds.length} Question Pool(s) →`
                    : `Assign to ${selectedAssessmentIdsForPool.length} Round(s) →`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
        </>
      )}

      {/* ─── DEDICATED MCQ & CODING QUESTION EDITOR MODALS (SHARED ACROSS BANK & POOLS) ────────── */}
      <AdminQuestionEditorModal
        isOpen={showMcqEditorModal}
        question={editingQuestion}
        assessments={assessments}
        sections={sections}
        defaultAssessmentId={selectedAssessment?.id || assessmentFilter || ''}
        onClose={() => {
          setShowMcqEditorModal(false);
          setEditingQuestion(null);
        }}
        onSave={handleSaveQuestion}
        saving={savingQuestion}
      />

      <AdminCodingQuestionModal
        isOpen={showCodingEditorModal}
        question={editingQuestion}
        assessments={assessments}
        sections={sections}
        defaultAssessmentId={selectedAssessment?.id || assessmentFilter || ''}
        onClose={() => {
          setShowCodingEditorModal(false);
          setEditingQuestion(null);
        }}
        onSave={handleSaveQuestion}
        saving={savingQuestion}
      />
    </PageContainer>
  );
}