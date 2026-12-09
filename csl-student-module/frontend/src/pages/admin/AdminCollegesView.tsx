import React, { useState, useCallback } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { queryClient } from '../../main';
import {
  adminKeys,
  patchCollegeInCaches,
  prependCollegeInCaches,
  removeCollegesFromCaches,
  useDebouncedValue,
} from '../../api/adminQueries';
import { formatApiError } from '../../utils/errorFormatter';
import { useAdminTheme } from '../../utils/adminTheme';
import { OdometerCard } from '../../components/admin/OdometerCard';
import { AsyncButton, PageContainer, SectionHeader, StatusBadge, SearchToolbar, EmptyState, useToast } from '../../components/ui';
import {
  getAdminColleges,
  createAdminCollege,
  updateAdminCollege,
  mergeAdminCollege,
  toggleAdminCollegeStatus,
  deleteAdminCollege,
  bulkDeleteAdminColleges,
  importAdminCollegeCandidates,
  getAdminCollegeDetail,
  createAdminDepartment,
  updateAdminDepartment,
  toggleAdminDepartmentStatus,
  createAdminCollegeSection,
  updateAdminCollegeSection,
  toggleAdminCollegeSectionStatus,
  importAdminCollegeDirectory,
  exportAdvancedStudentData,
  type AdminCollege,
  type AdminCollegeDetail,
  type AdminDepartment,
  type AdminCollegeSection,
} from '../../api/admin';

export function AdminCollegesView() {
  const { tokens } = useAdminTheme();
  const { showToast } = useToast();
  const [togglingCollegeId, setTogglingCollegeId] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim(), 250);
  const [statusFilter, setStatusFilter] = useState<'all' | 'true' | 'false'>('all');
  const districtFilter = '';

  const {
    data: colleges = [],
    isLoading: loading,
    refetch: refetchColleges,
  } = useQuery<AdminCollege[]>({
    queryKey: adminKeys.collegesList({
      search: debouncedSearch,
      district: districtFilter,
      is_active: statusFilter,
    }),
    queryFn: () =>
      getAdminColleges({
        search: debouncedSearch || undefined,
        district: districtFilter || undefined,
        is_active: statusFilter === 'all' ? undefined : statusFilter,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const fetchColleges = useCallback(() => {
    void refetchColleges();
  }, [refetchColleges]);
  const [expandedCollegeId, setExpandedCollegeId] = useState<number | null>(null);
  const [showDirectoryImportModal, setShowDirectoryImportModal] = useState(false);
  const [directoryFile, setDirectoryFile] = useState<File | null>(null);
  const [directoryImporting, setDirectoryImporting] = useState(false);
  const [directoryImportResult, setDirectoryImportResult] = useState<{
    message: string;
    total_processed: number;
    created_count: number;
    updated_count: number;
    errors: string[];
  } | null>(null);

  // Bulk Selection & Deletion State
  const [selectedCollegeIds, setSelectedCollegeIds] = useState<number[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Modals state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);

  // Selected college for import or detail
  const [selectedCollege, setSelectedCollege] = useState<AdminCollege | null>(null);
  const [collegeDetail, setCollegeDetail] = useState<AdminCollegeDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Department -> Section Management state inside College Detail modal
  const [newDeptName, setNewDeptName] = useState('');
  const [newDeptCode, setNewDeptCode] = useState('');
  const [savingHierarchy, setSavingHierarchy] = useState(false);
  const [hierarchyError, setHierarchyError] = useState('');
  const [editingDeptId, setEditingDeptId] = useState<number | null>(null);
  const [editingDeptName, setEditingDeptName] = useState('');
  const [newSectionByDept, setNewSectionByDept] = useState<Record<number, string>>({});
  const [editingSectionId, setEditingSectionId] = useState<number | null>(null);
  const [editingSectionName, setEditingSectionName] = useState('');
  const [rosterDeptFilter, setRosterDeptFilter] = useState<string>('');
  const [rosterSectionFilter, setRosterSectionFilter] = useState<string>('');

  // Edit Form State
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingCollege, setEditingCollege] = useState<AdminCollege | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    code: '',
    district: '',
    city: '',
    institution_type: 'Engineering',
    affiliation: 'Anna University',
    website: '',
    location: '',
    address: '',
    admin_contact_name: '',
    contact_email: '',
    contact_phone: '',
    is_verified: true,
  });
  const [editError, setEditError] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);

  // Duplicate Merge State
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [mergeSourceCollege, setMergeSourceCollege] = useState<AdminCollege | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState('');

  // Create Form State
  const [createForm, setCreateForm] = useState({
    name: '',
    code: '',
    district: '',
    city: '',
    institution_type: 'Engineering',
    affiliation: 'Anna University',
    website: '',
    location: '',
    address: '',
    admin_contact_name: '',
    contact_email: '',
    contact_phone: '',
  });
  const [createError, setCreateError] = useState('');
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Import State
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importCsvText, setImportCsvText] = useState('');
  const [importing, setImporting] = useState(false);
  const [exportingCollegeId, setExportingCollegeId] = useState<number | null>(null);

  const handleExportCollegeData = async (college: AdminCollege) => {
    try {
      setExportingCollegeId(college.id);
      const safeCode = (college.code || 'college').replace(/[^a-zA-Z0-9_-]/g, '_');
      await exportAdvancedStudentData({
        format: 'xlsx',
        college_id: college.id,
        filename: `csl_${safeCode}_results.xlsx`,
      });
    } catch {
      alert(`Failed to export Excel data for ${college.name}.`);
    } finally {
      setExportingCollegeId(null);
    }
  };
  const [importResult, setImportResult] = useState<{
    total_rows: number;
    created_count: number;
    updated_count: number;
    errors: string[];
  } | null>(null);
  const [importError, setImportError] = useState('');

  const handleImportDirectory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directoryFile) {
      alert('Please select an institution directory CSV file.');
      return;
    }
    setDirectoryImporting(true);
    setDirectoryImportResult(null);
    try {
      const res = await importAdminCollegeDirectory(directoryFile);
      setDirectoryImportResult(res);
      fetchColleges();
    } catch (err: any) {
      alert(err?.response?.data?.error || err?.response?.data?.detail || 'Directory import failed.');
    } finally {
      setDirectoryImporting(false);
    }
  };

  const handleOpenEdit = (college: AdminCollege) => {
    setEditingCollege(college);
    setEditForm({
      name: college.name || '',
      code: college.code || '',
      district: college.district || '',
      city: college.city || '',
      institution_type: college.institution_type || 'Engineering',
      affiliation: college.affiliation || 'Anna University',
      website: college.website || '',
      location: college.location || '',
      address: college.address || '',
      admin_contact_name: college.admin_contact_name || '',
      contact_email: college.contact_email || '',
      contact_phone: college.contact_phone || '',
      is_verified: college.is_verified ?? true,
    });
    setEditError('');
    setShowEditModal(true);
  };

  const handleEditSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCollege) return;
    setEditSubmitting(true);
    setEditError('');
    try {
      const updated = await updateAdminCollege(editingCollege.id, editForm);
      patchCollegeInCaches(updated);
      setShowEditModal(false);
      setEditingCollege(null);
    } catch (err: any) {
      setEditError(formatApiError(err, 'Failed to update institution details.'));
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleOpenMerge = (college: AdminCollege) => {
    setMergeSourceCollege(college);
    setMergeTargetId('');
    setMergeError('');
    setShowMergeModal(true);
  };

  const handleMergeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mergeSourceCollege || !mergeTargetId) {
      setMergeError('Please select a target authoritative college.');
      return;
    }
    const targetCol = colleges.find((c) => String(c.id) === String(mergeTargetId));
    const confirmText = `Are you sure you want to merge '${mergeSourceCollege.name}' (${mergeSourceCollege.code}) into '${targetCol?.name || mergeTargetId}'?\n\nThis will transfer all registered candidates, update assigned assessments, add aliases to the target college, and permanently delete the duplicate entry.`;
    if (!window.confirm(confirmText)) return;

    setMerging(true);
    setMergeError('');
    try {
      const res = await mergeAdminCollege(mergeSourceCollege.id, Number(mergeTargetId));
      showToast({ type: 'success', title: 'Colleges Merged', message: res.message });
      setShowMergeModal(false);
      setMergeSourceCollege(null);
      fetchColleges();
    } catch (err: any) {
      setMergeError(formatApiError(err, 'Failed to merge institution.'));
    } finally {
      setMerging(false);
    }
  };

  const handleToggleStatus = async (college: AdminCollege) => {
    try {
      const res = await toggleAdminCollegeStatus(college.id);
      patchCollegeInCaches({ id: college.id, is_active: res.is_active } as AdminCollege);
      showToast({
        type: 'success',
        title: res.is_active ? 'Institution Activated' : 'Institution Deactivated',
        message: `${college.name} is now ${res.is_active ? 'active' : 'inactive'}.`,
      });
    } catch (err: any) {
      const msg = formatApiError(err, 'Failed to toggle status.');
      showToast({ type: 'error', title: 'Status Update Failed', message: msg });
      console.error('Failed to toggle status:', err);
    }
  };

  const handleDeleteCollege = async (college: AdminCollege) => {
    const confirmed = window.confirm(
      `Are you sure you want to permanently delete '${college.name}' (${college.code})?\n\nThis will also remove student registrations belonging to this institution if they haven't taken an assessment.`
    );
    if (!confirmed) return;

    try {
      await deleteAdminCollege(college.id);
      removeCollegesFromCaches([college.id]);
      setSelectedCollegeIds((prev) => prev.filter((id) => id !== college.id));
      if (selectedCollege?.id === college.id) {
        setShowDetailModal(false);
        setSelectedCollege(null);
      }
      showToast({ type: 'success', title: 'Institution Deleted', message: `'${college.name}' was deleted.` });
    } catch (err: any) {
      const msg = formatApiError(err, 'Failed to delete college.');
      showToast({ type: 'error', title: 'Delete Failed', message: msg });
    }
  };

  const handleToggleSelectAllColleges = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedCollegeIds(colleges.map((c) => c.id));
    } else {
      setSelectedCollegeIds([]);
    }
  };

  const handleToggleSelectCollege = (id: number) => {
    setSelectedCollegeIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleBulkDeleteColleges = async () => {
    if (selectedCollegeIds.length === 0) return;
    const confirmed = window.confirm(
      `Are you sure you want to delete ${selectedCollegeIds.length} selected institution(s)?\n\nInstitutions with existing candidate assessment attempts cannot be deleted and must be deactivated instead.`
    );
    if (!confirmed) return;

    try {
      setBulkDeleting(true);
      const res = await bulkDeleteAdminColleges(selectedCollegeIds);
      showToast({ type: 'success', title: 'Colleges Merged', message: res.message });
      setSelectedCollegeIds([]);
      void queryClient.invalidateQueries({ queryKey: adminKeys.collegesRoot });
    } catch (err: any) {
      alert(formatApiError(err, 'Failed to perform bulk deletion of institutions.'));
    } finally {
      setBulkDeleting(false);
    }
  };

  const handleOpenDetail = async (college: AdminCollege) => {
    setSelectedCollege(college);
    setHierarchyError('');
    setNewDeptName('');
    setNewDeptCode('');
    setEditingDeptId(null);
    setEditingSectionId(null);
    setRosterDeptFilter('');
    setRosterSectionFilter('');
    const cached = queryClient.getQueryData<AdminCollegeDetail>(adminKeys.collegeDetail(college.id));
    if (cached) {
      setCollegeDetail(cached);
    } else {
      setLoadingDetail(true);
    }
    setShowDetailModal(true);
    try {
      const detail = await queryClient.fetchQuery({
        queryKey: adminKeys.collegeDetail(college.id),
        queryFn: () => getAdminCollegeDetail(college.id),
        staleTime: 45_000,
      });
      setCollegeDetail(detail);
    } catch (err) {
      console.error('Failed to fetch college detail:', err);
    } finally {
      setLoadingDetail(false);
    }
  };

  const syncCollegeDetailDepartments = (
    updater: (depts: AdminDepartment[]) => AdminDepartment[]
  ) => {
    setCollegeDetail((prev) => {
      if (!prev) return prev;
      const nextDetail: AdminCollegeDetail = {
        ...prev,
        departments: updater(prev.departments || []),
      };
      queryClient.setQueryData(adminKeys.collegeDetail(prev.id), nextDetail);
      return nextDetail;
    });
  };

  const handleCreateDepartment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!collegeDetail || !newDeptName.trim()) {
      setHierarchyError('Department name is required.');
      return;
    }
    setHierarchyError('');
    setSavingHierarchy(true);
    try {
      const created = await createAdminDepartment(collegeDetail.id, {
        name: newDeptName.trim(),
        code: newDeptCode.trim(),
      });
      syncCollegeDetailDepartments((depts) =>
        [...depts, created].sort((a, b) => a.name.localeCompare(b.name))
      );
      setNewDeptName('');
      setNewDeptCode('');
    } catch (err: any) {
      setHierarchyError(formatApiError(err, 'Failed to create department.'));
    } finally {
      setSavingHierarchy(false);
    }
  };

  const handleSaveDepartmentRename = async (deptId: number) => {
    if (!editingDeptName.trim()) return;
    setHierarchyError('');
    try {
      const updated = await updateAdminDepartment(deptId, { name: editingDeptName.trim() });
      syncCollegeDetailDepartments((depts) =>
        depts
          .map((d) => (d.id === deptId ? { ...d, ...updated } : d))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
      setEditingDeptId(null);
      setEditingDeptName('');
    } catch (err: any) {
      setHierarchyError(formatApiError(err, 'Failed to rename department.'));
    }
  };

  const handleToggleDepartmentStatus = async (dept: AdminDepartment) => {
    setHierarchyError('');
    try {
      const updated = await toggleAdminDepartmentStatus(dept.id);
      syncCollegeDetailDepartments((depts) =>
        depts.map((d) => (d.id === dept.id ? { ...d, is_active: updated.is_active } : d))
      );
    } catch (err: any) {
      setHierarchyError(formatApiError(err, 'Failed to update department status.'));
    }
  };

  const handleCreateSection = async (deptId: number) => {
    const rawName = (newSectionByDept[deptId] || '').trim();
    if (!rawName) {
      setHierarchyError('Section name is required.');
      return;
    }
    setHierarchyError('');
    try {
      const created = await createAdminCollegeSection(deptId, { name: rawName });
      syncCollegeDetailDepartments((depts) =>
        depts.map((d) =>
          d.id === deptId
            ? {
                ...d,
                sections: [...(d.sections || []), created].sort((a, b) => a.name.localeCompare(b.name)),
                sections_count: (d.sections?.length || 0) + 1,
              }
            : d
        )
      );
      setNewSectionByDept((prev) => ({ ...prev, [deptId]: '' }));
    } catch (err: any) {
      setHierarchyError(formatApiError(err, 'Failed to add section.'));
    }
  };

  const handleSaveSectionRename = async (deptId: number, secId: number) => {
    if (!editingSectionName.trim()) return;
    setHierarchyError('');
    try {
      const updated = await updateAdminCollegeSection(secId, { name: editingSectionName.trim() });
      syncCollegeDetailDepartments((depts) =>
        depts.map((d) =>
          d.id === deptId
            ? {
                ...d,
                sections: (d.sections || [])
                  .map((s) => (s.id === secId ? { ...s, ...updated } : s))
                  .sort((a, b) => a.name.localeCompare(b.name)),
              }
            : d
        )
      );
      setEditingSectionId(null);
      setEditingSectionName('');
    } catch (err: any) {
      setHierarchyError(formatApiError(err, 'Failed to rename section.'));
    }
  };

  const handleToggleSectionStatus = async (deptId: number, sec: AdminCollegeSection) => {
    setHierarchyError('');
    try {
      const updated = await toggleAdminCollegeSectionStatus(sec.id);
      syncCollegeDetailDepartments((depts) =>
        depts.map((d) =>
          d.id === deptId
            ? {
                ...d,
                sections: (d.sections || []).map((s) =>
                  s.id === sec.id ? { ...s, is_active: updated.is_active } : s
                ),
              }
            : d
        )
      );
    } catch (err: any) {
      setHierarchyError(formatApiError(err, 'Failed to toggle section status.'));
    }
  };

  const handleOpenImport = (college: AdminCollege) => {
    setSelectedCollege(college);
    setImportFile(null);
    setImportCsvText('');
    setImportResult(null);
    setImportError('');
    setShowImportModal(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError('');
    if (!createForm.name.trim()) {
      setCreateError('Institution name is required.');
      return;
    }
    if (!createForm.code.trim()) {
      setCreateError('Institution code is required.');
      return;
    }
    setCreateSubmitting(true);
    try {
      const createdCollege = await createAdminCollege({
        ...createForm,
        code: createForm.code.trim().toUpperCase(),
      });
      prependCollegeInCaches(createdCollege);
      setShowCreateModal(false);
      await handleOpenDetail(createdCollege);
      setCreateForm({
        name: '',
        code: '',
        district: '',
        city: '',
        institution_type: 'Engineering',
        affiliation: 'Anna University',
        website: '',
        location: '',
        address: '',
        admin_contact_name: '',
        contact_email: '',
        contact_phone: '',
      });
    } catch (err: any) {
      setCreateError(formatApiError(err, 'Failed to create college.'));
    } finally {
      setCreateSubmitting(false);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCollege) return;
    setImportError('');
    setImportResult(null);

    if (!importFile && !importCsvText.trim()) {
      setImportError('Please select a CSV file or paste CSV text.');
      return;
    }

    setImporting(true);
    try {
      const res = await importAdminCollegeCandidates(
        selectedCollege.id,
        importFile || undefined,
        importCsvText || undefined
      );
      setImportResult(res);
      fetchColleges();
    } catch (err: any) {
      setImportError(formatApiError(err, 'Failed to import candidates.'));
    } finally {
      setImporting(false);
    }
  };

  // Metrics
  const totalCount = colleges.length;
  const activeCount = colleges.filter((c) => c.is_active).length;
  const totalCandidates = colleges.reduce((acc, c) => acc + (c.candidates_count || 0), 0);
  const verifiedCount = colleges.filter((c) => c.is_verified).length;

  return (
    <PageContainer>
      <SectionHeader
        title="Colleges & Institutions"
        description="Manage participating educational institutions, college verification codes, candidate rosters, and directory imports."
        actions={
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setShowDirectoryImportModal(true)}
              className="csl-btn-secondary"
              style={{ color: tokens.cslBlue }}
            >
              Import TN Directory
            </button>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="csl-btn-primary"
            >
              + Add New Institution
            </button>
          </div>
        }
      />

      {/* Metrics */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
          gap: '16px',
        }}
      >
        <OdometerCard label="Total Colleges" value={totalCount} subtitle="Registered institutions" />
        <OdometerCard label="Active Colleges" value={activeCount} subtitle="Eligible for drives" accent="green" />
        <OdometerCard label="Verified" value={verifiedCount} subtitle="Approved directory" accent="blue" />
        <OdometerCard label="Registered Students" value={totalCandidates} subtitle="Across institutions" accent="blue" />
      </div>

      {/* Search & Filter Toolbar */}
      <SearchToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by college name, code, or location..."
        filters={
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            style={{
              backgroundColor: tokens.inputBg,
              border: `1px solid ${tokens.border}`,
              borderRadius: '8px',
              padding: '8px 14px',
              fontSize: '13px',
              fontWeight: 500,
              color: tokens.textPrimary,
              outline: 'none',
              cursor: 'pointer',
            }}
          >
            <option value="all">All Statuses</option>
            <option value="true">Active</option>
            <option value="false">Inactive</option>
          </select>
        }
      />

      {/* Bulk Action Bar */}
      {selectedCollegeIds.length > 0 && (
        <div
          style={{
            backgroundColor: tokens.cslBlueSoftBg,
            border: `1px solid ${tokens.cslBlueSoftBorder}`,
            borderRadius: '10px',
            padding: '10px 18px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <span className="csl-tabular" style={{ fontSize: '13px', fontWeight: 600, color: tokens.cslBlueSoftText }}>
            {selectedCollegeIds.length} Colleges Selected
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              onClick={() => setSelectedCollegeIds([])}
              className="csl-btn-secondary"
              style={{ padding: '6px 12px', fontSize: '12px' }}
            >
              Deselect All
            </button>
            <button
              onClick={handleBulkDeleteColleges}
              disabled={bulkDeleting}
              style={{
                backgroundColor: '#DC2626',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '8px',
                padding: '6px 16px',
                fontSize: '12px',
                fontWeight: 600,
                cursor: bulkDeleting ? 'not-allowed' : 'pointer',
              }}
            >
              {bulkDeleting ? 'Deleting...' : `Delete Selected (${selectedCollegeIds.length})`}
            </button>
          </div>
        </div>
      )}

      {/* Colleges Directory Table */}
      <div
        className="csl-card"
        style={{
          padding: 0,
          overflowX: 'auto',
        }}
      >
        <div style={{ minWidth: '880px' }}>
          {/* Table Header Row */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '40px 2.4fr 1.2fr 1.2fr 0.8fr 0.9fr 0.9fr 1fr 36px',
              padding: '12px 18px',
              backgroundColor: tokens.surfaceElevated,
              borderBottom: `1px solid ${tokens.border}`,
              color: tokens.textMuted,
              fontSize: '11.5px',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
              alignItems: 'center',
            }}
          >
            <div>
              <input
                type="checkbox"
                checked={colleges.length > 0 && selectedCollegeIds.length === colleges.length}
                onChange={handleToggleSelectAllColleges}
                style={{ cursor: 'pointer', width: '15px', height: '15px', accentColor: tokens.cslBlue }}
              />
            </div>
            <div>Institution Name</div>
            <div>Location</div>
            <div>Contact</div>
            <div style={{ textAlign: 'center' }}>Students</div>
            <div style={{ textAlign: 'center' }}>Assessments</div>
            <div>Status</div>
            <div style={{ textAlign: 'center' }}>Action</div>
            <div></div>
          </div>

          {loading ? (
            <div style={{ padding: '48px', textAlign: 'center', color: tokens.textMuted, fontWeight: 500 }}>
              Loading colleges directory...
            </div>
          ) : colleges.length === 0 ? (
            <div style={{ padding: '24px' }}>
              <EmptyState
                title="No institutions found"
                description="No colleges match your search or status filter."
              />
            </div>
          ) : (
            <div>
              {colleges.map((col) => {
                const isSelected = selectedCollegeIds.includes(col.id);
                const isExpanded = expandedCollegeId === col.id;

                return (
                  <div
                    key={col.id}
                    style={{
                      borderBottom: `1px solid ${tokens.borderLight}`,
                      backgroundColor: isSelected ? tokens.cslBlueSoftBg : 'transparent',
                    }}
                  >
                    {/* Top Grid Row */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '40px 2.4fr 1.2fr 1.2fr 0.8fr 0.9fr 0.9fr 1fr 36px',
                        alignItems: 'center',
                        padding: '14px 18px',
                      }}
                    >
                      <div>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectCollege(col.id)}
                          style={{ cursor: 'pointer', width: '15px', height: '15px', accentColor: tokens.cslBlue }}
                        />
                      </div>

                      {/* Institution Name */}
                      <div style={{ paddingRight: '10px' }}>
                        <div style={{ fontSize: '14px', fontWeight: 600, color: tokens.textPrimary, lineHeight: 1.35 }}>
                          {col.name}
                        </div>
                        <div style={{ fontSize: '11.5px', color: tokens.textMuted, marginTop: '3px', fontFamily: tokens.monoFamily }}>
                          {col.code} {col.is_verified ? '• Verified' : ''}
                          {typeof col.active_departments_count === 'number'
                            ? ` • ${col.active_departments_count} active dept${col.active_departments_count === 1 ? '' : 's'}`
                            : ''}
                        </div>
                        {(col.is_ready === false || col.active_departments_count === 0) && (
                          <div
                            data-testid={`college-setup-required-${col.id}`}
                            style={{
                              marginTop: '6px',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px',
                              padding: '3px 8px',
                              borderRadius: '6px',
                              backgroundColor: tokens.warningBg,
                              border: `1px solid ${tokens.warningBorder}`,
                              color: tokens.warningText,
                              fontSize: '11px',
                              fontWeight: 600,
                            }}
                          >
                            Setup required — Create at least one active department to enable this college.
                          </div>
                        )}
                      </div>

                      {/* Location */}
                      <div style={{ fontSize: '13px', color: tokens.textSecondary }}>
                        {col.city || col.district || col.location || '—'}
                      </div>

                      {/* Contact */}
                      <div style={{ fontSize: '12.5px', color: tokens.textSecondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', paddingRight: '8px' }}>
                        {col.contact_phone || col.contact_email || col.admin_contact_name || '—'}
                      </div>

                      {/* Students */}
                      <div className="csl-tabular" style={{ textAlign: 'center', fontSize: '15px', fontWeight: 700, color: tokens.textPrimary }}>
                        {String(col.candidates_count || 0).padStart(2, '0')}
                      </div>

                      {/* Assessments */}
                      <div className="csl-tabular" style={{ textAlign: 'center', fontSize: '15px', fontWeight: 700, color: tokens.textPrimary }}>
                        {String(col.assigned_assessments_count || 0).padStart(2, '0')}
                      </div>

                      {/* Status */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                        <StatusBadge
                          status={col.is_active ? 'ACTIVE' : 'INACTIVE'}
                          label={col.is_active ? 'Active' : 'Inactive'}
                          size="sm"
                        />
                        {(col.is_ready === false || col.active_departments_count === 0) && (
                          <StatusBadge
                            status="WARNING"
                            label="Setup Required"
                            size="sm"
                          />
                        )}
                      </div>

                      {/* Manage Button */}
                      <div style={{ textAlign: 'center' }}>
                        <button
                          type="button"
                          onClick={() => handleOpenDetail(col)}
                          className="csl-btn-primary"
                          title="Manage departments, sections, and college details"
                          style={{
                            padding: '5px 14px',
                            fontSize: '12px',
                          }}
                        >
                          {(col.is_ready === false || col.active_departments_count === 0) ? 'Setup Depts' : 'Manage'}
                        </button>
                      </div>

                      {/* Expand Chevron Toggle */}
                      <div style={{ textAlign: 'center' }}>
                        <button
                          onClick={() => setExpandedCollegeId(isExpanded ? null : col.id)}
                          aria-label="Toggle institution actions"
                          style={{
                            background: 'none',
                            border: 'none',
                            color: tokens.textMuted,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: '4px',
                          }}
                        >
                          <svg
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            style={{
                              transform: isExpanded ? 'rotate(180deg)' : 'rotate(0deg)',
                              transition: 'transform 0.2s ease',
                            }}
                          >
                            <polyline points="6 9 12 15 18 9"></polyline>
                          </svg>
                        </button>
                      </div>
                    </div>

                    {/* Expandable Actions Drawer */}
                    {isExpanded && (
                      <div
                        style={{
                          backgroundColor: tokens.surfaceElevated,
                          borderTop: `1px solid ${tokens.borderLight}`,
                          padding: '10px 24px',
                          display: 'flex',
                          justifyContent: 'flex-end',
                          alignItems: 'center',
                          gap: '8px',
                          flexWrap: 'wrap',
                        }}
                      >
                        <button
                          onClick={() => handleOpenDetail(col)}
                          className="csl-btn-secondary"
                          style={{ padding: '5px 12px', fontSize: '12px', color: tokens.cslBlue, fontWeight: 700 }}
                        >
                          Departments &amp; Sections
                        </button>
                        <button
                          onClick={() => handleOpenEdit(col)}
                          className="csl-btn-secondary"
                          style={{ padding: '5px 12px', fontSize: '12px' }}
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => handleOpenMerge(col)}
                          className="csl-btn-secondary"
                          style={{ padding: '5px 12px', fontSize: '12px' }}
                        >
                          Merge
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenImport(col)}
                          disabled={col.is_ready === false || col.active_departments_count === 0}
                          className="csl-btn-secondary"
                          style={{
                            padding: '5px 12px',
                            fontSize: '12px',
                            opacity: (col.is_ready === false || col.active_departments_count === 0) ? 0.5 : 1,
                            cursor: (col.is_ready === false || col.active_departments_count === 0) ? 'not-allowed' : 'pointer',
                          }}
                          title={
                            (col.is_ready === false || col.active_departments_count === 0)
                              ? 'Setup required — Create at least one active department before importing students.'
                              : 'Import student records via CSV'
                          }
                        >
                          Import Students
                        </button>
                        <AsyncButton
                          size="xs"
                          variant="secondary"
                          isLoading={exportingCollegeId === col.id}
                          loadingText="Exporting..."
                          onClick={() => handleExportCollegeData(col)}
                          style={{ color: tokens.cslBlue }}
                          title="Download formatted Excel export for this college"
                        >
                          Export Data
                        </AsyncButton>
                        <AsyncButton
                          size="xs"
                          variant={col.is_active ? 'danger' : 'success'}
                          isLoading={togglingCollegeId === col.id}
                          loadingText={col.is_active ? 'Deactivating...' : 'Activating...'}
                          onClick={async () => {
                            setTogglingCollegeId(col.id);
                            try {
                              await handleToggleStatus(col);
                            } finally {
                              setTogglingCollegeId(null);
                            }
                          }}
                        >
                          {col.is_active ? 'Deactivate' : 'Activate'}
                        </AsyncButton>
                        <button
                          onClick={() => handleDeleteCollege(col)}
                          style={{
                            backgroundColor: '#DC2626',
                            color: '#FFFFFF',
                            border: 'none',
                            borderRadius: '6px',
                            padding: '5px 12px',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* ─── CREATE COLLEGE MODAL ────────────────────────────────────── */}
      {showCreateModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            style={{
              backgroundColor: tokens.surfaceCard,
              color: tokens.textPrimary,
              border: `1px solid ${tokens.border}`,
              borderRadius: '12px',
              padding: '28px',
              width: '560px',
              maxWidth: '90vw',
              boxShadow: tokens.modalShadow,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px' }}>
              <h2 style={{ fontSize: '18px', fontWeight: 700, color: tokens.textPrimary, margin: 0 }}>
                Register Participating Institution
              </h2>
              <button
                onClick={() => setShowCreateModal(false)}
                className="csl-btn-secondary"
                style={{ width: '30px', height: '30px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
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
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '14px', marginBottom: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Institution Official Name *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Coimbatore Institute of Technology"
                    value={createForm.name}
                    onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Unique Code *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. CIT"
                    value={createForm.code}
                    onChange={(e) => setCreateForm({ ...createForm, code: e.target.value.toUpperCase() })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box', textTransform: 'uppercase' }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    City / Campus Location
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Coimbatore, Tamil Nadu"
                    value={createForm.location}
                    onChange={(e) => setCreateForm({ ...createForm, location: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    TPO / Faculty In-Charge Name
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Dr. Rajesh Kumar"
                    value={createForm.admin_contact_name}
                    onChange={(e) => setCreateForm({ ...createForm, admin_contact_name: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '14px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Official Contact Email
                  </label>
                  <input
                    type="email"
                    placeholder="e.g. placement@cit.edu.in"
                    value={createForm.contact_email}
                    onChange={(e) => setCreateForm({ ...createForm, contact_email: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Contact Phone
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. +91 9876543210"
                    value={createForm.contact_phone}
                    onChange={(e) => setCreateForm({ ...createForm, contact_phone: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Campus Address
                </label>
                <textarea
                  rows={2}
                  placeholder="Street, Campus, Pincode"
                  value={createForm.address}
                  onChange={(e) => setCreateForm({ ...createForm, address: e.target.value })}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '14px', boxSizing: 'border-box' }}
                />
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
                  {createSubmitting ? 'Registering...' : 'Save Institution'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── IMPORT CANDIDATES MODAL ─────────────────────────────────── */}
      {showImportModal && selectedCollege && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            style={{
              backgroundColor: tokens.surfaceCard,
              color: tokens.textPrimary,
              border: `1px solid ${tokens.border}`,
              borderRadius: '12px',
              padding: '28px',
              width: '620px',
              maxWidth: '90vw',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: tokens.modalShadow,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <div>
                <h2 style={{ fontSize: '18px', fontWeight: 700, color: tokens.textPrimary, margin: 0 }}>
                  Import Candidates for {selectedCollege.name}
                </h2>
                <span style={{ fontSize: '12px', color: tokens.textMuted, fontFamily: tokens.monoFamily }}>Code: {selectedCollege.code}</span>
              </div>
              <button
                onClick={() => setShowImportModal(false)}
                className="csl-btn-secondary"
                style={{ width: '30px', height: '30px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                ✕
              </button>
            </div>

            <div style={{ backgroundColor: '#F0F9FF', border: '1px solid #BAE6FD', padding: '12px', borderRadius: '8px', marginBottom: '16px', fontSize: '12px', color: '#0369A1' }}>
              <strong>Required CSV Headers:</strong> <br />
              <code style={{ background: '#E0F2FE', padding: '2px 4px', borderRadius: '4px' }}>
                full_name, register_number, email, department, year_of_study, phone_number
              </code>
              <br />
              Duplicates within {selectedCollege.name} will update existing records automatically.
            </div>

            {importError && (
              <div style={{ padding: '10px 14px', backgroundColor: '#FEF2F2', border: '1px solid #FCA5A5', color: '#B91C1C', borderRadius: '6px', fontSize: '13px', marginBottom: '16px' }}>
                {importError}
              </div>
            )}

            {importResult && (
              <div style={{ padding: '14px', backgroundColor: '#F0FDF4', border: '1px solid #86EFAC', borderRadius: '8px', marginBottom: '16px' }}>
                <div style={{ fontWeight: 700, color: '#15803D', fontSize: '14px', marginBottom: '6px' }}>
                  CSV Import Complete
                </div>
                <div style={{ fontSize: '13px', color: '#166534' }}>
                  Processed <strong>{importResult.total_rows}</strong> rows: Created <strong>{importResult.created_count}</strong> new, Updated <strong>{importResult.updated_count}</strong>.
                </div>
                {importResult.errors && importResult.errors.length > 0 && (
                  <div style={{ marginTop: '8px', padding: '8px', backgroundColor: '#FFF7ED', borderRadius: '4px', fontSize: '12px', color: '#C2410C' }}>
                    <strong>{importResult.errors.length} Warnings/Errors:</strong>
                    <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                      {importResult.errors.slice(0, 5).map((e, idx) => (
                        <li key={idx}>{e}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleImportSubmit}>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Option A: Upload CSV File
                </label>
                <input
                  type="file"
                  accept=".csv"
                  onChange={(e) => setImportFile(e.target.files?.[0] || null)}
                  style={{ fontSize: '13px' }}
                />
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Option B: Or Paste CSV Text
                </label>
                <textarea
                  rows={5}
                  placeholder={`full_name,register_number,email,department,year_of_study,phone_number\nArun Kumar,717821L101,arun@cit.edu.in,ECE,Final Year,9876543210`}
                  value={importCsvText}
                  onChange={(e) => setImportCsvText(e.target.value)}
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '12px', fontFamily: 'monospace', boxSizing: 'border-box' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowImportModal(false)}
                  style={{ backgroundColor: '#F1F5F9', color: '#475569', border: 'none', borderRadius: '6px', padding: '10px 16px', fontWeight: 600, cursor: 'pointer' }}
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={importing}
                  style={{ backgroundColor: '#0B2E6F', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '10px 20px', fontWeight: 700, cursor: 'pointer' }}
                >
                  {importing ? 'Processing CSV...' : 'Start Import'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── COLLEGE DETAIL MODAL ───────────────────────────────────── */}
      {showDetailModal && selectedCollege && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            style={{
              backgroundColor: tokens.surfaceCard,
              color: tokens.textPrimary,
              border: `1px solid ${tokens.border}`,
              borderRadius: '12px',
              padding: '28px',
              width: '740px',
              maxWidth: '92vw',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: tokens.modalShadow,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '20px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <h2 style={{ fontSize: '20px', fontWeight: 700, color: tokens.textPrimary, margin: 0 }}>
                    {selectedCollege.name}
                  </h2>
                  <span style={{ backgroundColor: tokens.surfaceElevated, border: `1px solid ${tokens.border}`, color: tokens.textPrimary, fontFamily: tokens.monoFamily, fontWeight: 600, fontSize: '12px', padding: '2px 8px', borderRadius: '6px' }}>
                    {selectedCollege.code}
                  </span>
                </div>
                <div style={{ fontSize: '13px', color: tokens.textMuted, marginTop: '4px' }}>
                  {selectedCollege.location || 'Campus'} • Status: {selectedCollege.is_active ? 'Active' : 'Inactive'}
                </div>
              </div>
              <button
                onClick={() => setShowDetailModal(false)}
                className="csl-btn-secondary"
                style={{ width: '32px', height: '32px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                ✕
              </button>
            </div>

            {loadingDetail ? (
              <div style={{ padding: '36px', textAlign: 'center', color: '#64748B' }}>Loading institution details...</div>
            ) : collegeDetail ? (
              <div>
                {/* Contact Card */}
                <div style={{ backgroundColor: '#F8FAFC', borderRadius: '8px', padding: '14px 18px', marginBottom: '20px', fontSize: '13px', border: '1px solid #E2E8F0' }}>
                  <div style={{ fontWeight: 700, color: '#334155', marginBottom: '6px' }}>Administrative Contact</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
                    <div><strong>Representative:</strong> {collegeDetail.admin_contact_name || '—'}</div>
                    <div><strong>Email:</strong> {collegeDetail.contact_email || '—'}</div>
                    <div><strong>Phone:</strong> {collegeDetail.contact_phone || '—'}</div>
                  </div>
                  {collegeDetail.address && (
                    <div style={{ marginTop: '8px' }}><strong>Address:</strong> {collegeDetail.address}</div>
                  )}
                </div>

                {/* Department & Section Management (College -> Department -> Section Hierarchy) */}
                <div style={{ marginBottom: '24px', border: '1px solid #E2E8F0', borderRadius: '10px', padding: '16px 18px', backgroundColor: '#FFFFFF' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                    <div>
                      <h3 style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A', margin: 0 }}>
                        Departments & Sections ({collegeDetail.departments?.length || 0})
                      </h3>
                      <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                        Configure active departments and class sections selectable during student registration.
                      </div>
                    </div>
                  </div>

                  {hierarchyError && (
                    <div style={{ padding: '8px 12px', backgroundColor: '#FEF2F2', border: '1px solid #FCA5A5', color: '#B91C1C', borderRadius: '6px', fontSize: '12.5px', marginBottom: '12px' }}>
                      {hierarchyError}
                    </div>
                  )}

                  <form onSubmit={handleCreateDepartment} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '14px' }}>
                    <input
                      type="text"
                      placeholder="New department name (e.g. Computer Science)"
                      value={newDeptName}
                      onChange={(e) => setNewDeptName(e.target.value)}
                      style={{ flex: '2 1 220px', padding: '8px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                    />
                    <input
                      type="text"
                      placeholder="Code (optional, e.g. CSE)"
                      value={newDeptCode}
                      onChange={(e) => setNewDeptCode(e.target.value.toUpperCase())}
                      style={{ flex: '1 1 110px', maxWidth: '150px', padding: '8px 10px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                    />
                    <button
                      type="submit"
                      disabled={savingHierarchy || !newDeptName.trim()}
                      className="csl-btn-primary"
                      style={{ padding: '8px 14px', fontSize: '12.5px', whiteSpace: 'nowrap' }}
                    >
                      {savingHierarchy ? 'Adding...' : '+ Add Department'}
                    </button>
                  </form>

                  {collegeDetail.departments && collegeDetail.departments.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      {collegeDetail.departments.map((dept) => (
                        <div
                          key={dept.id}
                          style={{
                            border: '1px solid #E2E8F0',
                            borderRadius: '8px',
                            padding: '12px 14px',
                            backgroundColor: dept.is_active ? '#F8FAFC' : '#F1F5F9',
                            opacity: dept.is_active ? 1 : 0.8,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                              {editingDeptId === dept.id ? (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                  <input
                                    type="text"
                                    value={editingDeptName}
                                    onChange={(e) => setEditingDeptName(e.target.value)}
                                    style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #0D52D6', fontSize: '13px' }}
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleSaveDepartmentRename(dept.id)}
                                    className="csl-btn-primary"
                                    style={{ padding: '4px 10px', fontSize: '11.5px' }}
                                  >
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => { setEditingDeptId(null); setEditingDeptName(''); }}
                                    className="csl-btn-secondary"
                                    style={{ padding: '4px 8px', fontSize: '11.5px' }}
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <span style={{ fontWeight: 700, fontSize: '13.5px', color: '#0F172A' }}>{dept.name}</span>
                                  {dept.code && (
                                    <span style={{ fontSize: '11px', fontFamily: tokens.monoFamily, backgroundColor: '#E2E8F0', color: '#334155', padding: '1px 6px', borderRadius: '4px', fontWeight: 600 }}>
                                      {dept.code}
                                    </span>
                                  )}
                                  <StatusBadge status={dept.is_active ? 'ACTIVE' : 'INACTIVE'} label={dept.is_active ? 'Active' : 'Inactive'} size="sm" dot={false} />
                                  <span style={{ fontSize: '11.5px', color: '#64748B' }}>
                                    {dept.candidates_count || 0} student(s)
                                  </span>
                                </>
                              )}
                            </div>
                            <div style={{ display: 'flex', gap: '6px' }}>
                              <button
                                type="button"
                                onClick={() => { setEditingDeptId(dept.id); setEditingDeptName(dept.name); }}
                                className="csl-btn-secondary"
                                style={{ padding: '4px 10px', fontSize: '11.5px' }}
                              >
                                Rename
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleDepartmentStatus(dept)}
                                style={{
                                  padding: '4px 10px',
                                  fontSize: '11.5px',
                                  fontWeight: 600,
                                  borderRadius: '6px',
                                  border: `1px solid ${dept.is_active ? '#FCA5A5' : '#86EFAC'}`,
                                  backgroundColor: dept.is_active ? '#FEF2F2' : '#DCFCE7',
                                  color: dept.is_active ? '#B91C1C' : '#15803D',
                                  cursor: 'pointer',
                                }}
                              >
                                {dept.is_active ? 'Deactivate' : 'Activate'}
                              </button>
                            </div>
                          </div>

                          {/* Sections under this Department */}
                          <div style={{ marginTop: '10px', paddingTop: '10px', borderTop: '1px dashed #CBD5E1' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginBottom: '8px' }}>
                              <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#475569' }}>Sections:</span>
                              {(dept.sections || []).length === 0 ? (
                                <span style={{ fontSize: '11.5px', color: '#94A3B8', fontStyle: 'italic' }}>No sections configured (optional during student registration)</span>
                              ) : (
                                (dept.sections || []).map((sec) => (
                                  <div
                                    key={sec.id}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '6px',
                                      padding: '4px 8px',
                                      borderRadius: '6px',
                                      border: `1px solid ${sec.is_active ? '#BFDBFE' : '#CBD5E1'}`,
                                      backgroundColor: sec.is_active ? '#EFF6FF' : '#E2E8F0',
                                      fontSize: '12px',
                                    }}
                                  >
                                    {editingSectionId === sec.id ? (
                                      <>
                                        <input
                                          type="text"
                                          value={editingSectionName}
                                          onChange={(e) => setEditingSectionName(e.target.value)}
                                          style={{ width: '70px', padding: '2px 6px', fontSize: '12px', borderRadius: '4px', border: '1px solid #0D52D6' }}
                                        />
                                        <button type="button" onClick={() => handleSaveSectionRename(dept.id, sec.id)} style={{ fontSize: '11px', fontWeight: 700, color: '#0D52D6', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>Save</button>
                                        <button type="button" onClick={() => setEditingSectionId(null)} style={{ fontSize: '11px', color: '#64748B', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>Cancel</button>
                                      </>
                                    ) : (
                                      <>
                                        <strong style={{ color: sec.is_active ? '#1E3A8A' : '#64748B', textDecoration: sec.is_active ? 'none' : 'line-through' }}>
                                          {sec.name}
                                        </strong>
                                        <span style={{ fontSize: '10.5px', color: '#64748B' }}>({sec.candidates_count || 0})</span>
                                        <button
                                          type="button"
                                          title="Rename section"
                                          onClick={() => { setEditingSectionId(sec.id); setEditingSectionName(sec.name); }}
                                          style={{ fontSize: '11px', fontWeight: 600, color: '#475569', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                                        >
                                          Rename
                                        </button>
                                        <button
                                          type="button"
                                          title={sec.is_active ? 'Deactivate section' : 'Activate section'}
                                          onClick={() => handleToggleSectionStatus(dept.id, sec)}
                                          style={{ fontSize: '11px', fontWeight: 700, color: sec.is_active ? '#DC2626' : '#16A34A', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                                        >
                                          {sec.is_active ? 'Off' : 'On'}
                                        </button>
                                      </>
                                    )}
                                  </div>
                                ))
                              )}
                            </div>

                            <div style={{ display: 'flex', gap: '6px', alignItems: 'center', maxWidth: '320px' }}>
                              <input
                                type="text"
                                placeholder="Add section (e.g. A)"
                                value={newSectionByDept[dept.id] || ''}
                                onChange={(e) => setNewSectionByDept((prev) => ({ ...prev, [dept.id]: e.target.value }))}
                                style={{ flex: 1, padding: '5px 8px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '12px' }}
                              />
                              <button
                                type="button"
                                onClick={() => handleCreateSection(dept.id)}
                                className="csl-btn-secondary"
                                style={{ padding: '5px 10px', fontSize: '11.5px', whiteSpace: 'nowrap' }}
                              >
                                + Section
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: '12.5px', color: '#94A3B8', fontStyle: 'italic' }}>
                      No departments configured yet for {collegeDetail.name}. Add departments above to enforce standardized dropdown selection during student registration.
                    </div>
                  )}
                </div>

                {/* Assigned Assessments Section */}
                <div style={{ marginBottom: '24px' }}>
                  <h3 style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A', marginBottom: '10px' }}>
                    Assigned Assessments ({collegeDetail.assigned_assessments?.length || 0})
                  </h3>
                  {collegeDetail.assigned_assessments && collegeDetail.assigned_assessments.length > 0 ? (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '10px' }}>
                      {collegeDetail.assigned_assessments.map((a) => (
                        <div key={a.id} style={{ border: '1px solid #E2E8F0', borderRadius: '6px', padding: '10px 14px', backgroundColor: '#FFFFFF' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontWeight: 700, fontSize: '13px', color: '#0B2E6F' }}>{a.title}</span>
                            <span style={{ fontSize: '11px', fontWeight: 700, padding: '2px 6px', borderRadius: '4px', backgroundColor: a.is_open ? '#DCFCE7' : '#F1F5F9', color: a.is_open ? '#15803D' : '#64748B' }}>
                              {a.status}
                            </span>
                          </div>
                          <div style={{ fontSize: '12px', color: '#64748B', marginTop: '4px' }}>
                            Code: <strong>{a.code}</strong> • {a.duration_minutes} mins • {a.total_marks} marks
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: '13px', color: '#94A3B8', fontStyle: 'italic' }}>
                      No assessments currently assigned to this institution.
                    </div>
                  )}
                </div>

                {/* Registered Candidates Preview */}
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '10px' }}>
                    <h3 style={{ fontSize: '15px', fontWeight: 700, color: '#0F172A', margin: 0 }}>
                      Registered Student Roster ({collegeDetail.candidates?.length || 0})
                    </h3>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      {(collegeDetail.departments?.length || 0) > 0 && (
                        <>
                          <select
                            aria-label="Filter students by department"
                            value={rosterDeptFilter}
                            onChange={(e) => { setRosterDeptFilter(e.target.value); setRosterSectionFilter(''); }}
                            style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '12px' }}
                          >
                            <option value="">All Departments</option>
                            {(collegeDetail.departments || []).map((d) => (
                              <option key={d.id} value={String(d.id)}>{d.name}</option>
                            ))}
                          </select>
                          <select
                            aria-label="Filter students by section"
                            value={rosterSectionFilter}
                            onChange={(e) => setRosterSectionFilter(e.target.value)}
                            disabled={!rosterDeptFilter}
                            style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '12px' }}
                          >
                            <option value="">All Sections</option>
                            {((collegeDetail.departments || []).find((d) => String(d.id) === rosterDeptFilter)?.sections || []).map((s) => (
                              <option key={s.id} value={String(s.id)}>{s.name}</option>
                            ))}
                          </select>
                        </>
                      )}
                      <button
                        onClick={() => {
                          setShowDetailModal(false);
                          handleOpenImport(selectedCollege);
                        }}
                        style={{ fontSize: '12px', color: '#0B2E6F', background: 'none', border: 'none', fontWeight: 700, cursor: 'pointer' }}
                      >
                        + Import More Students
                      </button>
                    </div>
                  </div>

                  {collegeDetail.candidates && collegeDetail.candidates.length > 0 ? (
                    <div style={{ border: '1px solid #E2E8F0', borderRadius: '6px', overflow: 'hidden', maxHeight: '220px', overflowY: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                        <thead>
                          <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '1px solid #E2E8F0' }}>
                            <th style={{ padding: '8px 12px', fontWeight: 700 }}>Reg No</th>
                            <th style={{ padding: '8px 12px', fontWeight: 700 }}>Name</th>
                            <th style={{ padding: '8px 12px', fontWeight: 700 }}>Email</th>
                            <th style={{ padding: '8px 12px', fontWeight: 700 }}>Department</th>
                            <th style={{ padding: '8px 12px', fontWeight: 700 }}>Section</th>
                            <th style={{ padding: '8px 12px', fontWeight: 700 }}>Phone</th>
                          </tr>
                        </thead>
                        <tbody>
                          {collegeDetail.candidates
                            .filter((cand) => {
                              if (rosterDeptFilter && String(cand.department_ref_id || '') !== rosterDeptFilter) return false;
                              if (rosterSectionFilter && String(cand.section_ref_id || '') !== rosterSectionFilter) return false;
                              return true;
                            })
                            .map((cand) => (
                            <tr key={cand.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                              <td style={{ padding: '8px 12px', fontWeight: 600 }}>{cand.register_number}</td>
                              <td style={{ padding: '8px 12px' }}>{cand.full_name}</td>
                              <td style={{ padding: '8px 12px', color: '#64748B' }}>{cand.email}</td>
                              <td style={{ padding: '8px 12px' }}>{cand.department_name || cand.department}</td>
                              <td style={{ padding: '8px 12px' }}>{cand.section_name || '—'}</td>
                              <td style={{ padding: '8px 12px' }}>{cand.phone_number || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div style={{ fontSize: '13px', color: '#94A3B8', fontStyle: 'italic' }}>
                      No students registered yet. Click "Import More Students" to upload a CSV.
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '24px' }}>
              <button
                onClick={() => setShowDetailModal(false)}
                style={{ backgroundColor: '#0B2E6F', color: '#FFFFFF', border: 'none', borderRadius: '6px', padding: '8px 18px', fontWeight: 700, cursor: 'pointer' }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
          {/* ─── DIRECTORY IMPORT MODAL (PHASE 2.1) ────────────────────── */}
      {/* ─── EDIT COLLEGE MODAL ─────────────────────────────────────── */}
      {showEditModal && editingCollege && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            style={{
              backgroundColor: tokens.surfaceCard,
              color: tokens.textPrimary,
              border: `1px solid ${tokens.border}`,
              borderRadius: '12px',
              padding: '24px',
              width: '560px',
              maxWidth: '90vw',
              maxHeight: '90vh',
              overflowY: 'auto',
              boxShadow: tokens.modalShadow,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '18px', fontWeight: 700, color: tokens.textPrimary, margin: 0 }}>
                Edit Institution Details
              </h3>
              <button
                onClick={() => setShowEditModal(false)}
                className="csl-btn-secondary"
                style={{ width: '30px', height: '30px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleEditSubmit}>
              {editError && (
                <div style={{ backgroundColor: '#FEF2F2', color: '#DC2626', padding: '10px', borderRadius: '6px', marginBottom: '12px', fontSize: '12px' }}>
                  {editError}
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '12px', marginBottom: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Institution Name *
                  </label>
                  <input
                    type="text"
                    value={editForm.name}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                    required
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    College Code *
                  </label>
                  <input
                    type="text"
                    value={editForm.code}
                    onChange={(e) => setEditForm({ ...editForm, code: e.target.value.toUpperCase() })}
                    required
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', textTransform: 'uppercase' }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    District *
                  </label>
                  <input
                    type="text"
                    value={editForm.district}
                    onChange={(e) => setEditForm({ ...editForm, district: e.target.value })}
                    required
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    City / Town
                  </label>
                  <input
                    type="text"
                    value={editForm.city}
                    onChange={(e) => setEditForm({ ...editForm, city: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Institution Type
                  </label>
                  <select
                    value={editForm.institution_type}
                    onChange={(e) => setEditForm({ ...editForm, institution_type: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                  >
                    <option value="Engineering">Engineering</option>
                    <option value="Arts and Science">Arts and Science</option>
                    <option value="Polytechnic">Polytechnic</option>
                    <option value="University">University</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Affiliation
                  </label>
                  <input
                    type="text"
                    value={editForm.affiliation}
                    onChange={(e) => setEditForm({ ...editForm, affiliation: e.target.value })}
                    placeholder="e.g. Anna University, Autonomous"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '12px' }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                  Official Website
                </label>
                <input
                  type="text"
                  value={editForm.website}
                  onChange={(e) => setEditForm({ ...editForm, website: e.target.value })}
                  placeholder="e.g. www.institution.edu.in"
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Contact Email
                  </label>
                  <input
                    type="email"
                    value={editForm.contact_email}
                    onChange={(e) => setEditForm({ ...editForm, contact_email: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>
                    Contact Phone / TPO
                  </label>
                  <input
                    type="text"
                    value={editForm.contact_phone}
                    onChange={(e) => setEditForm({ ...editForm, contact_phone: e.target.value })}
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input
                  type="checkbox"
                  id="is_verified_check"
                  checked={editForm.is_verified}
                  onChange={(e) => setEditForm({ ...editForm, is_verified: e.target.checked })}
                  style={{ cursor: 'pointer', width: '16px', height: '16px', accentColor: '#059669' }}
                />
                <label htmlFor="is_verified_check" style={{ fontSize: '13px', fontWeight: 600, color: '#1E293B', cursor: 'pointer' }}>
                  Mark as Verified Institution
                </label>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowEditModal(false)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', fontSize: '13px', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={editSubmitting}
                  style={{ padding: '8px 20px', borderRadius: '6px', border: 'none', background: '#0B2E6F', color: '#FFFFFF', fontSize: '13px', fontWeight: 700, cursor: editSubmitting ? 'not-allowed' : 'pointer' }}
                >
                  {editSubmitting ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── MERGE DUPLICATE COLLEGE MODAL ─────────────────────────── */}
      {showMergeModal && mergeSourceCollege && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            style={{
              backgroundColor: tokens.surfaceCard,
              color: tokens.textPrimary,
              border: `1px solid ${tokens.border}`,
              borderRadius: '12px',
              padding: '24px',
              width: '540px',
              maxWidth: '90vw',
              boxShadow: tokens.modalShadow,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '20px' }}>🔀</span>
                <h3 style={{ fontSize: '18px', fontWeight: 700, color: tokens.textPrimary, margin: 0 }}>
                  Merge Institution Entry
                </h3>
              </div>
              <button
                onClick={() => setShowMergeModal(false)}
                className="csl-btn-secondary"
                style={{ width: '30px', height: '30px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                ✕
              </button>
            </div>

            <div style={{ backgroundColor: '#FEF3C7', border: '1px solid #FDE68A', padding: '12px 14px', borderRadius: '8px', marginBottom: '16px', fontSize: '12.5px', color: '#92400E', lineHeight: 1.5 }}>
              <strong>Caution:</strong> You are about to merge the provisional / duplicate entry:
              <div style={{ fontWeight: 800, marginTop: '4px', color: '#78350F' }}>
                {mergeSourceCollege.name} ({mergeSourceCollege.code})
              </div>
              <div style={{ marginTop: '6px' }}>
                All registered candidates and assessment allocations will be transferred to the target institution. The source name and code will be recorded as aliases on the target for future candidate auto-resolution.
              </div>
            </div>

            <form onSubmit={handleMergeSubmit}>
              {mergeError && (
                <div style={{ backgroundColor: '#FEF2F2', color: '#DC2626', padding: '10px', borderRadius: '6px', marginBottom: '12px', fontSize: '12px' }}>
                  {mergeError}
                </div>
              )}

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Target Authoritative Institution *
                </label>
                <select
                  value={mergeTargetId}
                  onChange={(e) => setMergeTargetId(e.target.value)}
                  required
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '6px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: '#FFFFFF' }}
                >
                  <option value="">Select Target Authoritative College...</option>
                  {colleges
                    .filter((c) => c.id !== mergeSourceCollege.id)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.is_verified ? '✓ ' : ''}{c.name} ({c.code}) - {c.district || c.location || 'TN'}
                      </option>
                    ))}
                </select>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowMergeModal(false)}
                  style={{ padding: '8px 16px', borderRadius: '6px', border: '1px solid #CBD5E1', background: '#FFFFFF', color: '#475569', fontSize: '13px', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={merging || !mergeTargetId}
                  style={{
                    padding: '8px 20px',
                    borderRadius: '6px',
                    border: 'none',
                    background: merging || !mergeTargetId ? '#94A3B8' : '#D97706',
                    color: '#FFFFFF',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: merging || !mergeTargetId ? 'not-allowed' : 'pointer',
                  }}
                >
                  {merging ? 'Merging...' : 'Confirm & Merge →'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      
      {showDirectoryImportModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
            zIndex: 100,
            padding: '20px',
          }}
        >
          <div
            style={{
              maxWidth: '560px',
              width: '100%',
              backgroundColor: tokens.surfaceCard,
              color: tokens.textPrimary,
              borderRadius: '12px',
              padding: '28px',
              boxShadow: tokens.modalShadow,
              border: `1px solid ${tokens.border}`,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ fontSize: '18px', fontWeight: 700, color: tokens.textPrimary, margin: 0 }}>
                  Import Tamil Nadu Institution Directory
                </h3>
                <span style={{ fontSize: '12px', color: tokens.textMuted }}>
                  Bulk import verified colleges with districts, type, and affiliations.
                </span>
              </div>
              <button
                onClick={() => setShowDirectoryImportModal(false)}
                className="csl-btn-secondary"
                style={{ width: '30px', height: '30px', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleImportDirectory}>
              <div
                style={{
                  border: '2px dashed #CBD5E1',
                  borderRadius: '10px',
                  padding: '24px',
                  textAlign: 'center',
                  marginBottom: '16px',
                  backgroundColor: '#FAF7F3',
                }}
              >
                <input
                  type="file"
                  accept=".csv"
                  onChange={(e) => setDirectoryFile(e.target.files?.[0] || null)}
                  style={{ display: 'block', margin: '0 auto' }}
                />
                <div style={{ fontSize: '11px', color: '#64748B', marginTop: '8px' }}>
                  Accepted CSV columns: <code>code, name, district, city, institution_type, affiliation, website</code>
                </div>
              </div>

              {directoryImportResult && (
                <div
                  style={{
                    backgroundColor: directoryImportResult.errors?.length > 0 ? '#FEF2F2' : '#F0FDF4',
                    border: `1px solid ${directoryImportResult.errors?.length > 0 ? '#FECACA' : '#BBF7D0'}`,
                    padding: '12px',
                    borderRadius: '8px',
                    marginBottom: '16px',
                    fontSize: '13px',
                  }}
                >
                  <strong style={{ color: directoryImportResult.errors?.length > 0 ? '#DC2626' : '#16A34A' }}>
                    {directoryImportResult.message}
                  </strong>
                  <div style={{ marginTop: '4px', fontSize: '12px', color: '#475569' }}>
                    Processed: {directoryImportResult.total_processed} | Created: {directoryImportResult.created_count} | Updated: {directoryImportResult.updated_count}
                  </div>
                  {directoryImportResult.errors?.length > 0 && (
                    <ul style={{ margin: '8px 0 0 16px', padding: 0, fontSize: '11.5px', color: '#DC2626' }}>
                      {directoryImportResult.errors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setShowDirectoryImportModal(false)}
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
                  Close
                </button>
                <button
                  type="submit"
                  disabled={directoryImporting || !directoryFile}
                  style={{
                    padding: '8px 20px',
                    borderRadius: '8px',
                    border: 'none',
                    backgroundColor: directoryImporting || !directoryFile ? '#94A3B8' : '#1455B8',
                    color: '#FFFFFF',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: directoryImporting ? 'not-allowed' : 'pointer',
                  }}
                >
                  {directoryImporting ? 'Importing Directory...' : 'Import Directory →'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </PageContainer>
  );
}
