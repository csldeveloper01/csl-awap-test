import React, { useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { queryClient } from '../../main';
import {
  adminKeys,
  patchDriveInCaches,
  prependDriveInCaches,
} from '../../api/adminQueries';
import {
  getAdminAssessments,
  getAdminColleges,
  type AdminDrive,
  type AdminDriveDetail,
  type AdminDriveRegistration,
  type AdminDriveInvitation,
  type AdminCollege,
  type AdminAssessment,
  fetchAdminDrives,
  createAdminDrive,
  updateAdminDrive,
  fetchAdminDriveDetail,
  archiveAdminDrive,
  addAdminDriveAssessment,
  removeAdminDriveAssessment,
  regenerateAdminDriveCode,
  fetchAdminDriveRegistrations,
  updateAdminDriveRegistrationStatus,
  fetchAdminDriveInvitations,
  createAdminDriveInvitation,
  revokeAdminDriveInvitation,
  fetchAdminDriveEligibility,
  updateAdminDriveEligibility,
  fetchAdminDriveReports,
} from '../../api/admin';
import { OdometerCard } from '../../components/admin/OdometerCard';
import { AccessibleModal } from '../../components/admin/AccessibleModal';
import { FoldedCardSkeleton, MetricCardSkeleton } from '../../components/admin/SkeletonLoaders';
import { useAdminTheme } from '../../utils/adminTheme';
import { PageContainer, SectionHeader, StatusBadge, SearchToolbar, EmptyState } from '../../components/ui';
import { generateCodeFromTitle } from '../../utils/codeGenerator';
import { PlusIcon, DrivesIcon } from '../../components/common/Icons';

interface AdminDrivesViewProps {
  colleges?: AdminCollege[];
  assessments?: AdminAssessment[];
  onRefreshAssessments?: () => void;
  onNavigateToCreateAssessment?: (driveId?: string) => void;
}

export function generate8DigitCode(): string {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let res = '';
  for (let i = 0; i < 8; i++) {
    res += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return res;
}

export function AdminDrivesView({
  colleges = [],
  assessments = [],
  onRefreshAssessments,
  onNavigateToCreateAssessment,
}: AdminDrivesViewProps) {
  const { tokens } = useAdminTheme();

  const { data: queriedAssessments = [] } = useQuery<AdminAssessment[]>({
    queryKey: adminKeys.assessmentsList(),
    queryFn: () => getAdminAssessments(),
    enabled: assessments.length === 0,
    staleTime: 45_000,
  });

  const { data: queriedColleges = [] } = useQuery<AdminCollege[]>({
    queryKey: adminKeys.collegesList(),
    queryFn: () => getAdminColleges(),
    enabled: colleges.length === 0,
    staleTime: 60_000,
  });

  const effectiveAssessments = useMemo(() => {
    return assessments.length > 0 ? assessments : queriedAssessments;
  }, [assessments, queriedAssessments]);

  const effectiveColleges = useMemo(() => {
    return colleges.length > 0 ? colleges : queriedColleges;
  }, [colleges, queriedColleges]);

  const {
    data: drives = [],
    isLoading: loading,
  } = useQuery<AdminDrive[]>({
    queryKey: adminKeys.drivesRoot,
    queryFn: () => fetchAdminDrives(),
    staleTime: 60_000,
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  // Create Drive Modal State
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [useCustomCode, setUseCustomCode] = useState(false);
  const [createForm, setCreateForm] = useState({
    name: '',
    code: '',
    description: '',
    visibility: 'PUBLIC' as 'PUBLIC' | 'INVITE_ONLY',
    status: 'ACTIVE' as 'DRAFT' | 'ACTIVE' | 'ARCHIVED' | 'CLOSED',
    start_date: '',
    end_date: '',
    registration_start: '',
    registration_end: '',
    eligible_college_ids: [] as number[],
  });
  const [creating, setCreating] = useState(false);

  // Edit Drive Modal State
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editingDrive, setEditingDrive] = useState<AdminDrive | AdminDriveDetail | null>(null);
  const [editUseCustomCode, setEditUseCustomCode] = useState(true);
  const [editForm, setEditForm] = useState({
    name: '',
    code: '',
    description: '',
    visibility: 'PUBLIC' as 'PUBLIC' | 'INVITE_ONLY',
    status: 'ACTIVE' as 'DRAFT' | 'ACTIVE' | 'ARCHIVED' | 'CLOSED',
    start_date: '',
    end_date: '',
    registration_start: '',
    registration_end: '',
    eligible_college_ids: [] as number[],
    assessment_ids: [] as string[],
  });
  const [updating, setUpdating] = useState(false);
  const [editAssessmentToAdd, setEditAssessmentToAdd] = useState('');

  // Manage Drive Modal State
  const [selectedDriveId, setSelectedDriveId] = useState<string | null>(null);
  const [driveDetail, setDriveDetail] = useState<AdminDriveDetail | null>(null);
  const [manageTab, setManageTab] = useState<'assessments' | 'colleges' | 'overview' | 'analytics' | 'settings' | 'registrations' | 'invitations' | 'reports'>('assessments');
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Subtab-specific states
  const [selectedAssessmentToAdd, setSelectedAssessmentToAdd] = useState('');
  const [isRequiredAssessment, setIsRequiredAssessment] = useState(true);
  const [registrations, setRegistrations] = useState<AdminDriveRegistration[]>([]);
  const [regStatusFilter, setRegStatusFilter] = useState('ALL');
  const [regSearch, setRegSearch] = useState('');
  const [invitations, setInvitations] = useState<AdminDriveInvitation[]>([]);
  const [reports, setReports] = useState<any>(null);

  // New Invitation form
  const [newInviteCode, setNewInviteCode] = useState('');
  const [newInviteLabel, setNewInviteLabel] = useState('');
  const [newInviteMaxUses, setNewInviteMaxUses] = useState<number | ''>('');
  const [newInviteExpiry, setNewInviteExpiry] = useState('');

  // Eligibility state
  const [selectedEligibleColleges, setSelectedEligibleColleges] = useState<number[]>([]);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const filteredDrives = useMemo(() => {
    return drives.filter((d) => {
      const matchSearch =
        d.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        d.code.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (d.description && d.description.toLowerCase().includes(searchQuery.toLowerCase()));
      const matchStatus = statusFilter === 'ALL' || d.status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [drives, searchQuery, statusFilter]);

  // Statistics
  const totalDrives = drives.length;
  const activeDrives = drives.filter((d) => d.status === 'ACTIVE').length;
  const totalRegistrations = drives.reduce((acc, d) => acc + (d.registrations_count || 0), 0);
  const totalLinkedAssessments = drives.reduce((acc, d) => acc + (d.assessments_count || 0), 0);

  const handleOpenManage = async (driveId: string, initialTab: typeof manageTab = 'assessments') => {
    setSelectedDriveId(driveId);
    setManageTab(initialTab);
    const cachedDetail = queryClient.getQueryData<AdminDriveDetail>(adminKeys.driveDetail(driveId));
    if (cachedDetail) {
      setDriveDetail(cachedDetail);
      setSelectedEligibleColleges(cachedDetail.eligible_colleges.map((c) => c.id));
      setInvitations(cachedDetail.invitations || []);
    } else {
      setLoadingDetail(true);
    }
    try {
      const detail = await queryClient.fetchQuery({
        queryKey: adminKeys.driveDetail(driveId),
        queryFn: () => fetchAdminDriveDetail(driveId),
        staleTime: 45_000,
      });
      setDriveDetail(detail);
      setSelectedEligibleColleges(detail.eligible_colleges.map((c) => c.id));
      setInvitations(detail.invitations || []);
      if (initialTab === 'analytics' || initialTab === 'reports') {
        void queryClient
          .fetchQuery({
            queryKey: adminKeys.driveReports(driveId),
            queryFn: () => fetchAdminDriveReports(driveId),
            staleTime: 30_000,
          })
          .then(setReports)
          .catch(console.error);
      }
    } catch (err) {
      console.error('Failed to load drive detail', err);
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleTabChange = async (tab: typeof manageTab) => {
    setManageTab(tab);
    if (!selectedDriveId) return;

    if (tab === 'registrations') {
      try {
        const regs = await queryClient.fetchQuery({
          queryKey: adminKeys.driveRegistrations(selectedDriveId, regStatusFilter, regSearch),
          queryFn: () =>
            fetchAdminDriveRegistrations(selectedDriveId, {
              status: regStatusFilter === 'ALL' ? undefined : regStatusFilter,
              search: regSearch || undefined,
            }),
          staleTime: 25_000,
        });
        setRegistrations(regs);
      } catch (err) {
        console.error(err);
      }
    } else if (tab === 'invitations') {
      try {
        const invs = await queryClient.fetchQuery({
          queryKey: adminKeys.driveInvitations(selectedDriveId),
          queryFn: () => fetchAdminDriveInvitations(selectedDriveId),
          staleTime: 30_000,
        });
        setInvitations(invs);
      } catch (err) {
        console.error(err);
      }
    } else if (tab === 'reports' || tab === 'analytics') {
      try {
        const rep = await queryClient.fetchQuery({
          queryKey: adminKeys.driveReports(selectedDriveId),
          queryFn: () => fetchAdminDriveReports(selectedDriveId),
          staleTime: 30_000,
        });
        setReports(rep);
      } catch (err) {
        console.error(err);
      }
    } else if (tab === 'colleges') {
      if (driveDetail?.eligible_colleges) {
        setSelectedEligibleColleges(driveDetail.eligible_colleges.map((c) => c.id));
        return;
      }
      try {
        const elig = await fetchAdminDriveEligibility(selectedDriveId);
        setSelectedEligibleColleges(elig.eligible_colleges.map((c) => c.id));
      } catch (err) {
        console.error(err);
      }
    }
  };

  const handleCreateDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createForm.name.trim() || !createForm.code.trim()) {
      showToast('Name and code are required.');
      return;
    }

    setCreating(true);
    try {
      const created = await createAdminDrive({
        ...createForm,
        start_date: createForm.start_date ? new Date(createForm.start_date).toISOString() : null,
        end_date: createForm.end_date ? new Date(createForm.end_date).toISOString() : null,
        registration_start: createForm.registration_start ? new Date(createForm.registration_start).toISOString() : null,
        registration_end: createForm.registration_end ? new Date(createForm.registration_end).toISOString() : null,
      });
      showToast('Drive created successfully. Opening drive workspace...');
      setIsCreateOpen(false);
      setCreateForm({
        name: '',
        code: '',
        description: '',
        visibility: 'PUBLIC',
        status: 'ACTIVE',
        start_date: '',
        end_date: '',
        registration_start: '',
        registration_end: '',
        eligible_college_ids: [],
      });
      if (created?.id) {
        prependDriveInCaches(created);
        handleOpenManage(created.id, 'assessments');
      }
    } catch (err: any) {
      showToast(err.response?.data?.error || err.response?.data?.code?.[0] || 'Failed to create drive.');
    } finally {
      setCreating(false);
    }
  };

  const handleOpenEdit = async (drive: AdminDrive | AdminDriveDetail) => {
    const cachedDetail = queryClient.getQueryData<AdminDriveDetail>(adminKeys.driveDetail(drive.id));
    if (!cachedDetail) {
      setLoadingDetail(true);
    }
    try {
      const detail = await queryClient.fetchQuery({
        queryKey: adminKeys.driveDetail(drive.id),
        queryFn: () => fetchAdminDriveDetail(drive.id),
        staleTime: 45_000,
      });
      setEditingDrive(detail);
      const assignedAssessmentIds = detail.drive_assessments?.map((da) => da.assessment) || [];
      const assignedCollegeIds = detail.eligible_colleges?.map((c) => c.id) || [];
      setEditForm({
        name: detail.name,
        code: detail.code,
        description: detail.description || '',
        visibility: detail.visibility,
        status: detail.status,
        start_date: detail.start_date ? detail.start_date.slice(0, 16) : '',
        end_date: detail.end_date ? detail.end_date.slice(0, 16) : '',
        registration_start: detail.registration_start ? detail.registration_start.slice(0, 16) : '',
        registration_end: detail.registration_end ? detail.registration_end.slice(0, 16) : '',
        eligible_college_ids: assignedCollegeIds,
        assessment_ids: assignedAssessmentIds,
      });
      setEditAssessmentToAdd('');
      setEditUseCustomCode(true);
      setIsEditOpen(true);
    } catch (err: any) {
      showToast('Failed to fetch full drive details.');
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleUpdateDrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDrive) return;
    if (!editForm.name.trim() || !editForm.code.trim()) {
      showToast('Name and code are required.');
      return;
    }

    const prevAssessmentIds = new Set(
      ((editingDrive as AdminDriveDetail).drive_assessments || []).map((da) => da.assessment)
    );
    const nextAssessmentIds = new Set(editForm.assessment_ids);
    const assessmentsLinkChanged =
      prevAssessmentIds.size !== nextAssessmentIds.size ||
      [...prevAssessmentIds].some((id) => !nextAssessmentIds.has(id));

    setUpdating(true);
    try {
      const updated = await updateAdminDrive(editingDrive.id, {
        name: editForm.name,
        code: editForm.code,
        description: editForm.description,
        visibility: editForm.visibility,
        status: editForm.status,
        start_date: editForm.start_date ? new Date(editForm.start_date).toISOString() : null,
        end_date: editForm.end_date ? new Date(editForm.end_date).toISOString() : null,
        registration_start: editForm.registration_start ? new Date(editForm.registration_start).toISOString() : null,
        registration_end: editForm.registration_end ? new Date(editForm.registration_end).toISOString() : null,
        eligible_college_ids: editForm.eligible_college_ids,
        assessment_ids: editForm.assessment_ids,
      });
      showToast(`Drive "${updated.name}" updated successfully.`);
      setIsEditOpen(false);
      setEditingDrive(null);
      patchDriveInCaches(updated);
      if (selectedDriveId === updated.id) {
        setDriveDetail(updated);
      }
      if (assessmentsLinkChanged) {
        if (onRefreshAssessments) {
          onRefreshAssessments();
        } else {
          void queryClient.invalidateQueries({ queryKey: adminKeys.assessmentsRoot });
        }
      }
    } catch (err: any) {
      showToast(err.response?.data?.error || err.response?.data?.detail || 'Failed to update drive.');
    } finally {
      setUpdating(false);
    }
  };

  const handleArchiveDrive = async (driveId: string, name: string) => {
    if (!window.confirm(`Are you sure you want to archive Drive "${name}"?`)) return;
    try {
      await archiveAdminDrive(driveId);
      showToast(`Drive "${name}" archived.`);
      patchDriveInCaches({ id: driveId, status: 'ARCHIVED' } as AdminDrive);
      if (selectedDriveId === driveId) setSelectedDriveId(null);
    } catch (err: any) {
      showToast('Failed to archive drive.');
    }
  };

  const handleAddAssessmentToDrive = async () => {
    if (!selectedDriveId || !selectedAssessmentToAdd) return;
    try {
      await addAdminDriveAssessment(selectedDriveId, {
        assessment_id: selectedAssessmentToAdd,
        is_required: isRequiredAssessment,
      });
      showToast('Assessment attached to drive.');
      setSelectedAssessmentToAdd('');
      const detail = await queryClient.fetchQuery({
        queryKey: adminKeys.driveDetail(selectedDriveId),
        queryFn: () => fetchAdminDriveDetail(selectedDriveId),
        staleTime: 0,
      });
      setDriveDetail(detail);
      patchDriveInCaches(detail);
      if (onRefreshAssessments) {
        onRefreshAssessments();
      } else {
        void queryClient.invalidateQueries({ queryKey: adminKeys.assessmentsRoot });
      }
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to add assessment.');
    }
  };

  const handleRemoveAssessmentFromDrive = async (assessmentId: string) => {
    if (!selectedDriveId) return;
    try {
      await removeAdminDriveAssessment(selectedDriveId, assessmentId);
      showToast('Assessment removed from drive.');
      const detail = await queryClient.fetchQuery({
        queryKey: adminKeys.driveDetail(selectedDriveId),
        queryFn: () => fetchAdminDriveDetail(selectedDriveId),
        staleTime: 0,
      });
      setDriveDetail(detail);
      patchDriveInCaches(detail);
      if (onRefreshAssessments) {
        onRefreshAssessments();
      } else {
        void queryClient.invalidateQueries({ queryKey: adminKeys.assessmentsRoot });
      }
    } catch (err: any) {
      showToast('Failed to remove assessment.');
    }
  };

  const [regeneratingCode, setRegeneratingCode] = useState(false);

  const handleRegenerateAccessCode = async () => {
    if (!driveDetail) return;
    const confirmed = window.confirm(
      `Are you sure you want to regenerate the 8-digit access code for "${driveDetail.name}"?\n\nThe existing code (${driveDetail.drive_code}) will immediately become invalid, and candidates must use the new code to register.`
    );
    if (!confirmed) return;

    try {
      setRegeneratingCode(true);
      const res = await regenerateAdminDriveCode(driveDetail.id);
      setDriveDetail((prev) => (prev ? { ...prev, drive_code: res.drive_code } : prev));
      patchDriveInCaches({ id: driveDetail.id, drive_code: res.drive_code } as AdminDrive);
      showToast(`Access code regenerated successfully: ${res.drive_code}`);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : 'Failed to regenerate access code.');
    } finally {
      setRegeneratingCode(false);
    }
  };

  const handleCreateInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDriveId) return;
    try {
      await createAdminDriveInvitation(selectedDriveId, {
        access_code: newInviteCode.trim() || undefined,
        label: newInviteLabel.trim() || undefined,
        max_uses: newInviteMaxUses === '' ? null : Number(newInviteMaxUses),
        expires_at: newInviteExpiry ? new Date(newInviteExpiry).toISOString() : null,
      });
      showToast('Invitation created successfully.');
      setNewInviteCode('');
      setNewInviteLabel('');
      setNewInviteMaxUses('');
      setNewInviteExpiry('');
      const invs = await queryClient.fetchQuery({
        queryKey: adminKeys.driveInvitations(selectedDriveId),
        queryFn: () => fetchAdminDriveInvitations(selectedDriveId),
        staleTime: 0,
      });
      setInvitations(invs);
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to create invitation.');
    }
  };

  const handleRevokeInvitation = async (invitationId: string) => {
    if (!selectedDriveId) return;
    try {
      await revokeAdminDriveInvitation(selectedDriveId, invitationId);
      showToast('Invitation revoked.');
      const invs = await queryClient.fetchQuery({
        queryKey: adminKeys.driveInvitations(selectedDriveId),
        queryFn: () => fetchAdminDriveInvitations(selectedDriveId),
        staleTime: 0,
      });
      setInvitations(invs);
    } catch (err: any) {
      showToast('Failed to revoke invitation.');
    }
  };

  const handleSaveEligibility = async () => {
    if (!selectedDriveId) return;
    try {
      await updateAdminDriveEligibility(selectedDriveId, selectedEligibleColleges);
      showToast('Drive eligibility requirements saved.');
      const detail = await queryClient.fetchQuery({
        queryKey: adminKeys.driveDetail(selectedDriveId),
        queryFn: () => fetchAdminDriveDetail(selectedDriveId),
        staleTime: 0,
      });
      setDriveDetail(detail);
      patchDriveInCaches(detail);
    } catch (err: any) {
      showToast('Failed to save eligibility.');
    }
  };

  const handleUpdateRegStatus = async (regId: number, status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ATTENDED') => {
    if (!selectedDriveId) return;
    try {
      await updateAdminDriveRegistrationStatus(selectedDriveId, regId, status);
      showToast(`Registration status set to ${status}.`);
      const regs = await fetchAdminDriveRegistrations(selectedDriveId, {
        status: regStatusFilter === 'ALL' ? undefined : regStatusFilter,
        search: regSearch || undefined,
      });
      setRegistrations(regs);
    } catch (err: any) {
      showToast('Failed to update registration status.');
    }
  };

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    showToast(`${label} copied to clipboard!`);
  };

  return (
    <PageContainer>
      {/* Toast Notification */}
      {toastMessage && (
        <div
          style={{
            position: 'fixed',
            top: '24px',
            right: '24px',
            backgroundColor: '#0F172A',
            color: '#FFFFFF',
            padding: '12px 20px',
            borderRadius: '12px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.2)',
            zIndex: 10000,
            fontSize: '14px',
            fontWeight: 500,
            animation: 'slideIn 0.2s ease-out',
          }}
        >
          {toastMessage}
        </div>
      )}

      {/* Top Header & Stat Metric Cards */}
      <SectionHeader
        title="Drives"
        description="Organize assessment drives, participating colleges, 8-digit invite codes, and linked assessments."
        actions={
          <button
            type="button"
            onClick={() => setIsCreateOpen(true)}
            className="csl-btn-primary"
          >
            <PlusIcon size={16} color={tokens.onPrimary} />
            <span>Create Drive</span>
          </button>
        }
      />

      {/* Summary Metrics */}
      {loading ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '16px' }}>
          <MetricCardSkeleton />
          <MetricCardSkeleton />
          <MetricCardSkeleton />
          <MetricCardSkeleton />
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '16px' }}>
          <OdometerCard label="Total Drives" value={totalDrives} icon={<DrivesIcon size={18} />} />
          <OdometerCard label="Active Drives" value={activeDrives} valueTone="success" icon={<DrivesIcon size={18} />} />
          <OdometerCard label="Registrations" value={totalRegistrations} valueTone="primary" />
          <OdometerCard label="Linked Assessments" value={totalLinkedAssessments} />
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <SearchToolbar
        searchValue={searchQuery}
        onSearchChange={setSearchQuery}
        searchPlaceholder="Search by drive name, code, or description..."
        filters={
          <select
            aria-label="Filter drives by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            style={{
              padding: '8px 12px',
              borderRadius: '8px',
              border: `1px solid ${tokens.border}`,
              fontSize: '13px',
              fontWeight: 500,
              color: tokens.textPrimary,
              backgroundColor: tokens.inputBg,
              outline: 'none',
              cursor: 'pointer',
            }}
          >
            <option value="ALL">Status: All</option>
            <option value="ACTIVE">Active</option>
            <option value="DRAFT">Draft</option>
            <option value="CLOSED">Closed</option>
            <option value="ARCHIVED">Archived</option>
          </select>
        }
      />

      {/* Drive Cards Directory */}
      {loading ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '20px' }}>
          <FoldedCardSkeleton />
          <FoldedCardSkeleton />
          <FoldedCardSkeleton />
        </div>
      ) : filteredDrives.length === 0 ? (
        <EmptyState
          title="No Drives Found"
          description={searchQuery ? 'Try adjusting your search or status filters.' : 'Create your first recruitment drive to get started.'}
          action={
            <button type="button" onClick={() => setIsCreateOpen(true)} className="csl-btn-primary">
              Create Drive
            </button>
          }
        />
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: '20px' }}>
          {filteredDrives.map((drive) => {
            return (
              <article
                key={drive.id}
                style={{
                  backgroundColor: tokens.surfaceCard,
                  borderRadius: '10px',
                  border: `1px solid ${tokens.border}`,
                  padding: '20px 22px',
                  boxShadow: tokens.cardShadow,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: '16px',
                }}
              >
                {/* Card Top */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                      <StatusBadge status={drive.status} />
                      <StatusBadge
                        status={drive.visibility}
                        label={drive.visibility === 'INVITE_ONLY' ? 'Invite Only' : 'Public'}
                        variant={drive.visibility === 'INVITE_ONLY' ? 'neutral' : 'info'}
                        size="sm"
                      />
                    </div>
                    {drive.drive_code && (
                      <button
                        type="button"
                        onClick={() => copyToClipboard(drive.drive_code || '', '8-Digit Access Code')}
                        title="Click to copy 8-digit student access code"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px',
                          padding: '3px 9px',
                          borderRadius: '6px',
                          backgroundColor: tokens.cslBlueSoftBg,
                          border: `1px solid ${tokens.cslBlueSoftBorder}`,
                          color: tokens.cslBlueSoftText,
                          fontFamily: tokens.monoFamily,
                          fontSize: '12px',
                          fontWeight: 600,
                          letterSpacing: '0.04em',
                          cursor: 'pointer',
                        }}
                      >
                        <span>{drive.drive_code}</span>
                        <span style={{ fontSize: '11px' }}>Copy</span>
                      </button>
                    )}
                  </div>

                  <h3 style={{ fontSize: '17px', fontWeight: 600, color: tokens.textPrimary, margin: 0 }}>
                    {drive.name}
                  </h3>
                  <div style={{ fontSize: '12px', fontWeight: 500, color: tokens.textMuted, fontFamily: tokens.monoFamily }}>
                    CODE: {drive.code}
                  </div>
                  {drive.description && (
                    <p
                      style={{
                        fontSize: '13px',
                        color: tokens.textSecondary,
                        margin: 0,
                        lineHeight: '18px',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {drive.description}
                    </p>
                  )}
                </div>

                {/* Mini Stats Strip */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(3, 1fr)',
                    gap: '10px',
                    padding: '12px 0',
                    borderTop: `1px solid ${tokens.border}`,
                    borderBottom: `1px solid ${tokens.border}`,
                  }}
                >
                  <div>
                    <div style={{ fontSize: '11px', color: tokens.textMuted, fontWeight: 500 }}>Assessments</div>
                    <div className="csl-tabular" style={{ fontSize: '16px', fontWeight: 600, color: tokens.textPrimary, marginTop: '2px' }}>
                      {drive.assessments_count || 0}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '11px', color: tokens.textMuted, fontWeight: 500 }}>Candidates</div>
                    <div className="csl-tabular" style={{ fontSize: '16px', fontWeight: 600, color: tokens.cslBlue, marginTop: '2px' }}>
                      {drive.registrations_count || 0}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '11px', color: tokens.textMuted, fontWeight: 500 }}>Colleges</div>
                    <div className="csl-tabular" style={{ fontSize: '16px', fontWeight: 600, color: tokens.successText, marginTop: '2px' }}>
                      {drive.colleges_count || 0}
                    </div>
                  </div>
                </div>

                {/* Card Actions Footer */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '8px',
                  }}
                >
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(drive)}
                      className="csl-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: '12px' }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleArchiveDrive(drive.id, drive.name)}
                      className="csl-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: '12px' }}
                    >
                      Archive
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const publicUrl = `${window.location.origin}/assessment/register?drive=${drive.code}`;
                        copyToClipboard(publicUrl, 'Public registration link');
                      }}
                      className="csl-btn-secondary"
                      style={{ padding: '5px 10px', fontSize: '12px', color: tokens.cslBlue }}
                    >
                      Copy Link
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleOpenManage(drive.id)}
                    className="csl-btn-primary"
                    style={{ padding: '6px 14px', fontSize: '12.5px' }}
                  >
                    Manage Drive
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* CREATE DRIVE MODAL */}
      <AccessibleModal
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        title="Create New Recruitment Drive"
        description="Establish a centralized pooled drive for campus drives, pooling multiple assessments and colleges."
        maxWidth="650px"
      >
        <form onSubmit={handleCreateDrive} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Drive Name *
              </label>
              <input
                type="text"
                required
                placeholder="e.g. Tamil Nadu State Mega Campus Drive 2026"
                value={createForm.name}
                onChange={(e) => {
                  const val = e.target.value;
                  setCreateForm((prev) => ({
                    ...prev,
                    name: val,
                    code: useCustomCode ? prev.code : generateCodeFromTitle(val),
                  }));
                }}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                <label style={{ fontSize: '13px', fontWeight: 600, color: '#334155' }}>
                  Drive Code *
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: '#0052CC', cursor: 'pointer', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={useCustomCode}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setUseCustomCode(checked);
                      if (!checked) {
                        setCreateForm((prev) => ({ ...prev, code: generateCodeFromTitle(prev.name) }));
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
                placeholder={createForm.visibility === 'INVITE_ONLY' ? '8-CHAR CODE (e.g. 7K9BX4M2)' : 'TN-2026-MEGA'}
                value={createForm.code}
                onChange={(e) => setCreateForm({ ...createForm, code: e.target.value.toUpperCase() })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  fontFamily: 'monospace',
                  boxSizing: 'border-box',
                  backgroundColor: useCustomCode ? '#FFFFFF' : '#F8FAFC',
                }}
              />
              {createForm.visibility === 'INVITE_ONLY' && (
                <div style={{ marginTop: '6px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <span style={{ fontSize: '11px', color: '#B45309', fontWeight: 600 }}>
                    🔒 Private Drive 8-Digit Access Code
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setUseCustomCode(true);
                      setCreateForm((prev) => ({ ...prev, code: generate8DigitCode() }));
                    }}
                    style={{
                      padding: '2px 8px',
                      fontSize: '11px',
                      borderRadius: '6px',
                      backgroundColor: '#FEF3C7',
                      color: '#92400E',
                      border: '1px solid #FDE68A',
                      cursor: 'pointer',
                      fontWeight: 700,
                    }}
                  >
                    🎲 Generate 8-Digit Code
                  </button>
                </div>
              )}
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
              Description
            </label>
            <textarea
              rows={2}
              placeholder="Candidate instructions, target batch years, and job profiles..."
              value={createForm.description}
              onChange={(e) => setCreateForm({ ...createForm, description: e.target.value })}
              style={{
                width: '100%',
                padding: '10px 14px',
                borderRadius: '10px',
                border: '1px solid #CBD5E1',
                fontSize: '14px',
                boxSizing: 'border-box',
                resize: 'vertical',
              }}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Visibility
              </label>
              <select
                value={createForm.visibility}
                onChange={(e) => {
                  const vis = e.target.value as any;
                  setCreateForm((prev) => ({
                    ...prev,
                    visibility: vis,
                    ...(vis === 'INVITE_ONLY' && (!prev.code || prev.code.length !== 8)
                      ? { code: generate8DigitCode() }
                      : {}),
                  }));
                  if (vis === 'INVITE_ONLY') {
                    setUseCustomCode(true);
                  }
                }}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              >
                <option value="PUBLIC">Public (Open for direct candidate link)</option>
                <option value="INVITE_ONLY">Invite Only (Requires 8-digit access code / token)</option>
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Initial Status
              </label>
              <select
                value={createForm.status}
                onChange={(e) => setCreateForm({ ...createForm, status: e.target.value as any })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              >
                <option value="ACTIVE">Active</option>
                <option value="DRAFT">Draft</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Drive Start Date
              </label>
              <input
                type="datetime-local"
                value={createForm.start_date}
                onChange={(e) => setCreateForm({ ...createForm, start_date: e.target.value })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Drive End Date
              </label>
              <input
                type="datetime-local"
                value={createForm.end_date}
                onChange={(e) => setCreateForm({ ...createForm, end_date: e.target.value })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '12px' }}>
            <button
              type="button"
              onClick={() => setIsCreateOpen(false)}
              style={{
                padding: '10px 18px',
                borderRadius: '10px',
                border: '1px solid #CBD5E1',
                backgroundColor: '#FFFFFF',
                color: '#475569',
                fontWeight: 600,
                fontSize: '14px',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              style={{
                padding: '10px 22px',
                borderRadius: '10px',
                backgroundColor: '#0052CC',
                color: '#FFFFFF',
                fontWeight: 600,
                fontSize: '14px',
                border: 'none',
                cursor: creating ? 'not-allowed' : 'pointer',
              }}
            >
              {creating ? 'Creating...' : 'Create Drive'}
            </button>
          </div>
        </form>
      </AccessibleModal>

      {/* EDIT DRIVE MODAL */}
      <AccessibleModal
        isOpen={isEditOpen}
        onClose={() => {
          setIsEditOpen(false);
          setEditingDrive(null);
        }}
        title={editingDrive ? `Edit Drive: ${editingDrive.name}` : 'Edit Drive'}
        description="Update drive name, code, status, operational dates, and visibility configuration."
        maxWidth="650px"
      >
        <form onSubmit={handleUpdateDrive} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Drive Name *
              </label>
              <input
                type="text"
                required
                value={editForm.name}
                onChange={(e) => {
                  const val = e.target.value;
                  setEditForm((prev) => ({
                    ...prev,
                    name: val,
                    code: editUseCustomCode ? prev.code : generateCodeFromTitle(val),
                  }));
                }}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                <label style={{ fontSize: '13px', fontWeight: 600, color: '#334155' }}>
                  Drive Code *
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: '#0052CC', cursor: 'pointer', fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={editUseCustomCode}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setEditUseCustomCode(checked);
                      if (!checked) {
                        setEditForm((prev) => ({ ...prev, code: generateCodeFromTitle(prev.name) }));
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
                value={editForm.code}
                onChange={(e) => setEditForm({ ...editForm, code: e.target.value.toUpperCase() })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  fontFamily: 'monospace',
                  boxSizing: 'border-box',
                  backgroundColor: editUseCustomCode ? '#FFFFFF' : '#F8FAFC',
                }}
              />
            </div>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
              Description
            </label>
            <textarea
              rows={2}
              placeholder="Candidate instructions, target batch years, and job profiles..."
              value={editForm.description}
              onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
              style={{
                width: '100%',
                padding: '10px 14px',
                borderRadius: '10px',
                border: '1px solid #CBD5E1',
                fontSize: '14px',
                boxSizing: 'border-box',
                resize: 'vertical',
              }}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Visibility
              </label>
              <select
                value={editForm.visibility}
                onChange={(e) => setEditForm({ ...editForm, visibility: e.target.value as any })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              >
                <option value="PUBLIC">Public (Open for direct candidate link)</option>
                <option value="INVITE_ONLY">Invite Only (Requires access code / token)</option>
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Status
              </label>
              <select
                value={editForm.status}
                onChange={(e) => setEditForm({ ...editForm, status: e.target.value as any })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              >
                <option value="ACTIVE">Active</option>
                <option value="DRAFT">Draft</option>
                <option value="CLOSED">Closed</option>
                <option value="ARCHIVED">Archived</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Drive Start Date
              </label>
              <input
                type="datetime-local"
                value={editForm.start_date}
                onChange={(e) => setEditForm({ ...editForm, start_date: e.target.value })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Drive End Date
              </label>
              <input
                type="datetime-local"
                value={editForm.end_date}
                onChange={(e) => setEditForm({ ...editForm, end_date: e.target.value })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Registration Opens
              </label>
              <input
                type="datetime-local"
                value={editForm.registration_start}
                onChange={(e) => setEditForm({ ...editForm, registration_start: e.target.value })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '13px', fontWeight: 600, color: '#334155', marginBottom: '6px' }}>
                Registration Closes
              </label>
              <input
                type="datetime-local"
                value={editForm.registration_end}
                onChange={(e) => setEditForm({ ...editForm, registration_end: e.target.value })}
                style={{
                  width: '100%',
                  padding: '10px 14px',
                  borderRadius: '10px',
                  border: '1px solid #CBD5E1',
                  fontSize: '14px',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          </div>

          {/* Associated Assessments in Edit Modal */}
          <div style={{ border: '1px solid #E2E8F0', borderRadius: '12px', padding: '16px', backgroundColor: '#F8FAFC' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#0F172A' }}>
                  Associated Assessments ({editForm.assessment_ids.length} linked)
                </label>
                <div style={{ fontSize: '11px', color: '#64748B' }}>
                  Drives pool multiple assessments together. Removing an association does not delete the assessment.
                </div>
              </div>
              {onRefreshAssessments && (
                <button
                  type="button"
                  onClick={onRefreshAssessments}
                  style={{ fontSize: '11px', color: '#0052CC', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600 }}
                >
                  ⟳ Refresh Assessment List
                </button>
              )}
            </div>

            {/* Assessment Attach Row */}
            <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
              <select
                value={editAssessmentToAdd}
                onChange={(e) => setEditAssessmentToAdd(e.target.value)}
                style={{
                  flex: 1,
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: '1px solid #CBD5E1',
                  fontSize: '13px',
                  backgroundColor: '#FFFFFF',
                }}
              >
                <option value="">Select assessment to associate...</option>
                {effectiveAssessments
                  .filter((a) => !editForm.assessment_ids.includes(a.id))
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title} ({a.code}) — {a.duration_minutes}m, {a.total_marks} marks
                    </option>
                  ))}
              </select>
              <button
                type="button"
                disabled={!editAssessmentToAdd}
                onClick={() => {
                  if (editAssessmentToAdd && !editForm.assessment_ids.includes(editAssessmentToAdd)) {
                    setEditForm((prev) => ({
                      ...prev,
                      assessment_ids: [...prev.assessment_ids, editAssessmentToAdd],
                    }));
                    setEditAssessmentToAdd('');
                  }
                }}
                style={{
                  padding: '8px 16px',
                  borderRadius: '8px',
                  backgroundColor: '#0052CC',
                  color: '#FFFFFF',
                  fontWeight: 600,
                  fontSize: '12px',
                  border: 'none',
                  cursor: !editAssessmentToAdd ? 'not-allowed' : 'pointer',
                  opacity: !editAssessmentToAdd ? 0.6 : 1,
                }}
              >
                + Link
              </button>
            </div>

            {/* Linked Assessments Tag List */}
            {editForm.assessment_ids.length === 0 ? (
              <div style={{ padding: '12px', textAlign: 'center', backgroundColor: '#FFFFFF', borderRadius: '8px', border: '1px dashed #CBD5E1', fontSize: '12px', color: '#64748B' }}>
                No assessments linked to this drive yet. Link one or more assessments from the dropdown above.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '160px', overflowY: 'auto' }}>
                {editForm.assessment_ids.map((aId) => {
                  const ass = effectiveAssessments.find((a) => a.id === aId);
                  return (
                    <div
                      key={aId}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '6px 10px',
                        backgroundColor: '#FFFFFF',
                        border: '1px solid #E2E8F0',
                        borderRadius: '6px',
                        fontSize: '12px',
                      }}
                    >
                      <div>
                        <strong style={{ color: '#0F172A' }}>{ass ? ass.title : aId}</strong>
                        {ass && <span style={{ marginLeft: '6px', color: '#64748B', fontFamily: 'monospace' }}>({ass.code})</span>}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditForm((prev) => ({
                            ...prev,
                            assessment_ids: prev.assessment_ids.filter((id) => id !== aId),
                          }));
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#DC2626',
                          fontWeight: 700,
                          cursor: 'pointer',
                          fontSize: '12px',
                          padding: '2px 6px',
                        }}
                        title="Remove assessment association"
                      >
                        ✕ Remove
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Participating Colleges in Edit Modal */}
          <div style={{ border: '1px solid #E2E8F0', borderRadius: '12px', padding: '16px', backgroundColor: '#F8FAFC' }}>
            <label style={{ display: 'block', fontSize: '13px', fontWeight: 700, color: '#0F172A', marginBottom: '6px' }}>
              Eligible Colleges ({editForm.eligible_college_ids.length} selected)
            </label>
            <div style={{ border: '1px solid #CBD5E1', borderRadius: '8px', padding: '10px', maxHeight: '120px', overflowY: 'auto', backgroundColor: '#FFFFFF' }}>
              {effectiveColleges.length === 0 ? (
                <div style={{ fontSize: '12px', color: '#64748B', textAlign: 'center' }}>No colleges available in directory.</div>
              ) : (
                effectiveColleges.map((c) => {
                  const isChecked = editForm.eligible_college_ids.includes(c.id);
                  return (
                    <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 0', fontSize: '12px', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setEditForm((prev) => ({ ...prev, eligible_college_ids: [...prev.eligible_college_ids, c.id] }));
                          } else {
                            setEditForm((prev) => ({
                              ...prev,
                              eligible_college_ids: prev.eligible_college_ids.filter((id) => id !== c.id),
                            }));
                          }
                        }}
                      />
                      <strong style={{ color: '#0052CC' }}>[{c.code}]</strong> {c.name}
                    </label>
                  );
                })
              )}
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '12px' }}>
            <button
              type="button"
              onClick={() => {
                setIsEditOpen(false);
                setEditingDrive(null);
              }}
              style={{
                padding: '10px 18px',
                borderRadius: '10px',
                border: '1px solid #CBD5E1',
                backgroundColor: '#FFFFFF',
                color: '#475569',
                fontWeight: 600,
                fontSize: '14px',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={updating}
              style={{
                padding: '10px 22px',
                borderRadius: '10px',
                backgroundColor: '#0052CC',
                color: '#FFFFFF',
                fontWeight: 600,
                fontSize: '14px',
                border: 'none',
                cursor: updating ? 'not-allowed' : 'pointer',
              }}
            >
              {updating ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </AccessibleModal>

      {/* MANAGE DRIVE MODAL (WITH 6 SUBTABS) */}
      <AccessibleModal
        isOpen={!!selectedDriveId}
        onClose={() => setSelectedDriveId(null)}
        title={driveDetail ? `${driveDetail.name} (${driveDetail.code})` : 'Manage Drive'}
        description="Configure linked assessments, candidate registrations, institutional eligibility, invitations, and analytics."
        maxWidth="920px"
      >
        {loadingDetail || !driveDetail ? (
          <div style={{ padding: '32px 0', textAlign: 'center' }}>
            <div className="animate-spin" style={{ display: 'inline-block', fontSize: '24px', marginBottom: '12px' }}>
              ⚙️
            </div>
            <p style={{ margin: 0, color: '#64748B' }}>Loading drive configurations...</p>
          </div>
        ) : (
          <div>
            {/* 8-Digit Access Banner */}
            {driveDetail.drive_code && (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px', backgroundColor: tokens.successBg, border: `1px solid ${tokens.successBorder}`, borderRadius: '10px', padding: '12px 16px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 600, color: tokens.successText }}>8-Digit Student Access Code:</span>
                  <span style={{ fontSize: '16px', fontWeight: 700, color: tokens.successText, fontFamily: tokens.monoFamily, letterSpacing: '1px' }}>{driveDetail.drive_code}</span>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => copyToClipboard(driveDetail.drive_code || "", '8-Digit Access Code')}
                    className="csl-btn-secondary"
                    style={{ padding: '5px 12px', fontSize: '12px', color: tokens.successText, borderColor: tokens.successBorder }}
                  >
                    Copy Code
                  </button>
                  <button
                    type="button"
                    onClick={handleRegenerateAccessCode}
                    disabled={regeneratingCode}
                    className="csl-btn-secondary"
                    style={{
                      padding: '5px 12px',
                      fontSize: '12px',
                      color: tokens.cslBlueSoftText,
                      borderColor: tokens.cslBlueSoftBorder,
                      cursor: regeneratingCode ? 'wait' : 'pointer',
                    }}
                  >
                    {regeneratingCode ? 'Regenerating...' : '🔄 Regenerate Code'}
                  </button>
                </div>
              </div>
            )}

            {/* Primary Dual Subtabs & Details Navigation Bar */}
            <div
              style={{
                display: 'flex',
                gap: '6px',
                borderBottom: `1px solid ${tokens.border}`,
                paddingBottom: '10px',
                marginBottom: '20px',
                overflowX: 'auto',
              }}
            >
              {[
                { key: 'assessments', label: `Assigned Assessments (${driveDetail.drive_assessments?.length || 0})` },
                { key: 'colleges', label: `Assigned Colleges (${driveDetail.eligible_colleges?.length || 0})` },
                { key: 'overview', label: 'Drive Overview' },
                { key: 'analytics', label: 'Analytics' },
                { key: 'registrations', label: `Registrations (${driveDetail.registrations_count || 0})` },
                { key: 'settings', label: 'Settings & Policy' },
                { key: 'invitations', label: `Invitations (${driveDetail.invitations?.length || 0})` },
              ].map((tab) => (
                <button
                  key={tab.key}
                  onClick={() => handleTabChange(tab.key as any)}
                  style={{
                    padding: '7px 14px',
                    borderRadius: '8px',
                    border: manageTab === tab.key ? `1px solid ${tokens.cslBlue}` : `1px solid ${tokens.border}`,
                    fontWeight: 600,
                    fontSize: '13px',
                    cursor: 'pointer',
                    backgroundColor: manageTab === tab.key ? tokens.cslBlue : tokens.surfaceElevated,
                    color: manageTab === tab.key ? '#FFFFFF' : tokens.textSecondary,
                    transition: 'all 0.15s ease',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* TAB 1: OVERVIEW */}
            {manageTab === 'overview' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr)',
                    gap: '12px',
                    padding: '16px',
                    backgroundColor: tokens.surfaceElevated,
                    borderRadius: '12px',
                    border: `1px solid ${tokens.border}`,
                  }}
                >
                  <div>
                    <div style={{ fontSize: '11px', color: tokens.textMuted, fontWeight: 600 }}>STATUS</div>
                    <div style={{ fontSize: '15px', fontWeight: 700, color: tokens.textPrimary, marginTop: '4px' }}>
                      {driveDetail.status}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '11px', color: tokens.textMuted, fontWeight: 600 }}>VISIBILITY</div>
                    <div style={{ fontSize: '15px', fontWeight: 700, color: tokens.textPrimary, marginTop: '4px' }}>
                      {driveDetail.visibility}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '11px', color: tokens.textMuted, fontWeight: 600 }}>REGISTERED</div>
                    <div className="csl-tabular" style={{ fontSize: '16px', fontWeight: 700, color: tokens.cslBlue, marginTop: '4px' }}>
                      {driveDetail.registrations_count}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '11px', color: tokens.textMuted, fontWeight: 600 }}>ASSESSMENTS</div>
                    <div className="csl-tabular" style={{ fontSize: '16px', fontWeight: 700, color: tokens.successText, marginTop: '4px' }}>
                      {driveDetail.drive_assessments?.length || 0}
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    padding: '16px 20px',
                    borderRadius: '12px',
                    backgroundColor: tokens.cslBlueSoftBg,
                    border: `1px solid ${tokens.cslBlueSoftBorder}`,
                  }}
                >
                  <div style={{ fontSize: '13px', fontWeight: 600, color: tokens.cslBlueSoftText, marginBottom: '8px' }}>
                    Candidate Registration Link
                  </div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <input
                      type="text"
                      readOnly
                      value={`${window.location.origin}/drive/${driveDetail.code}`}
                      style={{
                        flex: 1,
                        padding: '9px 12px',
                        borderRadius: '8px',
                        border: `1px solid ${tokens.border}`,
                        backgroundColor: tokens.inputBg,
                        color: tokens.textPrimary,
                        fontFamily: tokens.monoFamily,
                        fontSize: '13px',
                      }}
                    />
                    <button
                      onClick={() => {
                        const url = `${window.location.origin}/assessment/register?drive=${driveDetail.code}`;
                        copyToClipboard(url, 'Registration Link');
                      }}
                      className="csl-btn-primary"
                      style={{ padding: '9px 16px', fontSize: '13px' }}
                    >
                      Copy Link
                    </button>
                  </div>
                  <p style={{ margin: '8px 0 0', fontSize: '12px', color: tokens.cslBlueSoftText }}>
                    Students can visit this link directly or enter access code{' '}
                    <strong style={{ fontFamily: tokens.monoFamily }}>{driveDetail.code}</strong> on the registration portal.
                  </p>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                  <button
                    type="button"
                    onClick={() => handleOpenEdit(driveDetail)}
                    className="csl-btn-secondary"
                    style={{
                      padding: '8px 16px',
                      fontSize: '13px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                    }}
                  >
                    Edit Drive Details
                  </button>
                </div>
              </div>
            )}

            {/* TAB 2: ASSESSMENTS */}
            {manageTab === 'assessments' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px',
                    padding: '14px',
                    backgroundColor: '#F8FAFC',
                    borderRadius: '12px',
                    border: '1px solid #E2E8F0',
                  }}
                >
                  <select
                    id="drive-attach-assessment-select"
                    value={selectedAssessmentToAdd}
                    onChange={(e) => setSelectedAssessmentToAdd(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '10px 14px',
                      borderRadius: '10px',
                      border: '1px solid #CBD5E1',
                      fontSize: '14px',
                      backgroundColor: '#FFFFFF',
                    }}
                  >
                    <option value="">Select an Assessment to attach...</option>
                    {effectiveAssessments
                      .filter((a) => !driveDetail.drive_assessments?.some((da) => da.assessment === a.id))
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.title} ({a.code}) - {a.duration_minutes}m, {a.total_marks} marks
                        </option>
                      ))}
                  </select>

                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 600, color: '#334155' }}>
                    <input
                      type="checkbox"
                      checked={isRequiredAssessment}
                      onChange={(e) => setIsRequiredAssessment(e.target.checked)}
                    />
                    Mandatory
                  </label>

                  <button
                    onClick={handleAddAssessmentToDrive}
                    disabled={!selectedAssessmentToAdd}
                    style={{
                      backgroundColor: '#0052CC',
                      color: '#FFFFFF',
                      padding: '10px 20px',
                      borderRadius: '10px',
                      border: 'none',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: !selectedAssessmentToAdd ? 'not-allowed' : 'pointer',
                      opacity: !selectedAssessmentToAdd ? 0.6 : 1,
                    }}
                  >
                    Attach Assessment
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (onNavigateToCreateAssessment) {
                        onNavigateToCreateAssessment(driveDetail.id);
                      } else {
                        window.location.href = `/csl-admin/?tab=assessments&create=true&driveId=${driveDetail.id}`;
                      }
                    }}
                    style={{
                      backgroundColor: '#0D52D6',
                      color: '#FFFFFF',
                      padding: '10px 18px',
                      borderRadius: '10px',
                      border: 'none',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    + Create Assessment for Drive
                  </button>
                </div>

                {(!driveDetail.drive_assessments || driveDetail.drive_assessments.length === 0) ? (
                  <div
                    style={{
                      padding: '42px 24px',
                      textAlign: 'center',
                      backgroundColor: '#F8FAFC',
                      borderRadius: '14px',
                      border: '2px dashed #CBD5E1',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: '12px',
                    }}
                  >
                    <div
                      style={{
                        width: '52px',
                        height: '52px',
                        borderRadius: '50%',
                        backgroundColor: '#EFF6FF',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '26px',
                      }}
                    >
                      📋
                    </div>
                    <h3 style={{ fontSize: '16px', fontWeight: 800, color: '#0F172A', margin: 0 }}>
                      No Assessments Assigned to this Drive
                    </h3>
                    <p style={{ fontSize: '13px', color: '#64748B', maxWidth: '460px', margin: 0, lineHeight: 1.5 }}>
                      Recruitment drives group assessments together for participating colleges and candidates. Attach an existing assessment above or create a brand new assessment scoped directly to this drive.
                    </p>
                    <div style={{ display: 'flex', gap: '12px', marginTop: '6px' }}>
                      <button
                        type="button"
                        onClick={() => {
                          const el = document.getElementById('drive-attach-assessment-select');
                          el?.focus();
                        }}
                        style={{
                          padding: '10px 18px',
                          borderRadius: '8px',
                          border: '1px solid #0052CC',
                          backgroundColor: '#FFFFFF',
                          color: '#0052CC',
                          fontWeight: 700,
                          fontSize: '13px',
                          cursor: 'pointer',
                        }}
                      >
                        Assign Existing Assessment
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDriveId(null);
                          onNavigateToCreateAssessment?.(driveDetail.id);
                        }}
                        style={{
                          padding: '10px 18px',
                          borderRadius: '8px',
                          border: 'none',
                          backgroundColor: '#0052CC',
                          color: '#FFFFFF',
                          fontWeight: 700,
                          fontSize: '13px',
                          cursor: 'pointer',
                          boxShadow: '0 2px 8px rgba(0,82,204,0.25)',
                        }}
                      >
                        + Create New Assessment
                      </button>
                    </div>
                  </div>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid #E2E8F0', color: '#64748B', fontWeight: 700 }}>
                        <th style={{ padding: '10px 12px' }}>Order</th>
                        <th style={{ padding: '10px 12px' }}>Assessment</th>
                        <th style={{ padding: '10px 12px' }}>Code</th>
                        <th style={{ padding: '10px 12px' }}>Duration</th>
                        <th style={{ padding: '10px 12px' }}>Marks</th>
                        <th style={{ padding: '10px 12px' }}>Required</th>
                        <th style={{ padding: '10px 12px', textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {driveDetail.drive_assessments?.map((da) => (
                        <tr key={da.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                          <td style={{ padding: '12px', fontWeight: 700 }}>{da.display_order}</td>
                          <td style={{ padding: '12px', fontWeight: 600, color: '#0F172A' }}>{da.assessment_title}</td>
                          <td style={{ padding: '12px', fontFamily: 'monospace', color: '#64748B' }}>{da.assessment_code}</td>
                          <td style={{ padding: '12px' }}>{da.assessment_duration ?? da.duration_minutes ?? 0} mins</td>
                          <td style={{ padding: '12px' }}>{da.assessment_total_marks ?? da.total_marks ?? 0}</td>
                          <td style={{ padding: '12px' }}>
                            <span
                              style={{
                                padding: '2px 8px',
                                borderRadius: '6px',
                                backgroundColor: da.is_required ? '#DCFCE7' : '#F1F5F9',
                                color: da.is_required ? '#15803D' : '#64748B',
                                fontSize: '11px',
                                fontWeight: 700,
                              }}
                            >
                              {da.is_required ? 'REQUIRED' : 'OPTIONAL'}
                            </span>
                          </td>
                          <td style={{ padding: '12px', textAlign: 'right' }}>
                            <button
                              onClick={() => handleRemoveAssessmentFromDrive(da.assessment)}
                              style={{
                                padding: '4px 10px',
                                borderRadius: '6px',
                                border: '1px solid #FECACA',
                                backgroundColor: '#FEF2F2',
                                color: '#991B1B',
                                fontSize: '12px',
                                fontWeight: 600,
                                cursor: 'pointer',
                              }}
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            )}

            {/* TAB 3: REGISTRATIONS */}
            {manageTab === 'registrations' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                  <input
                    type="text"
                    placeholder="Search candidate name, reg no, or email..."
                    value={regSearch}
                    onChange={(e) => setRegSearch(e.target.value)}
                    style={{
                      flex: 1,
                      padding: '8px 14px',
                      borderRadius: '8px',
                      border: '1px solid #CBD5E1',
                      fontSize: '13px',
                    }}
                  />
                  <select
                    value={regStatusFilter}
                    onChange={(e) => {
                      setRegStatusFilter(e.target.value);
                      handleTabChange('registrations');
                    }}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '8px',
                      border: '1px solid #CBD5E1',
                      fontSize: '13px',
                      backgroundColor: '#FFFFFF',
                    }}
                  >
                    <option value="ALL">All Statuses</option>
                    <option value="PENDING">Pending</option>
                    <option value="APPROVED">Approved</option>
                    <option value="REJECTED">Rejected</option>
                    <option value="ATTENDED">Attended</option>
                  </select>
                </div>

                <div style={{ maxHeight: '350px', overflowY: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid #E2E8F0', color: '#64748B', fontWeight: 700 }}>
                        <th style={{ padding: '8px 10px' }}>Candidate</th>
                        <th style={{ padding: '8px 10px' }}>Register No</th>
                        <th style={{ padding: '8px 10px' }}>College</th>
                        <th style={{ padding: '8px 10px' }}>Status</th>
                        <th style={{ padding: '8px 10px', textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {registrations.length === 0 ? (
                        <tr>
                          <td colSpan={5} style={{ padding: '24px', textAlign: 'center', color: '#64748B' }}>
                            No candidate registrations matching this filter.
                          </td>
                        </tr>
                      ) : (
                        registrations.map((r) => (
                          <tr key={r.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                            <td style={{ padding: '10px', fontWeight: 600, color: '#0F172A' }}>
                              <div>{r.candidate_name}</div>
                              <div style={{ fontSize: '11px', color: '#64748B' }}>{r.candidate_email}</div>
                            </td>
                            <td style={{ padding: '10px', fontFamily: 'monospace' }}>{r.candidate_register_number}</td>
                            <td style={{ padding: '10px', color: '#475569' }}>{r.candidate_college_name || 'N/A'}</td>
                            <td style={{ padding: '10px' }}>
                              <span
                                style={{
                                  padding: '2px 8px',
                                  borderRadius: '6px',
                                  fontSize: '11px',
                                  fontWeight: 700,
                                  backgroundColor:
                                    r.registration_status === 'APPROVED'
                                      ? '#DCFCE7'
                                      : r.registration_status === 'ATTENDED'
                                      ? '#EFF6FF'
                                      : r.registration_status === 'REJECTED'
                                      ? '#FEF2F2'
                                      : '#FEF3C7',
                                  color:
                                    r.registration_status === 'APPROVED'
                                      ? '#15803D'
                                      : r.registration_status === 'ATTENDED'
                                      ? '#1E40AF'
                                      : r.registration_status === 'REJECTED'
                                      ? '#991B1B'
                                      : '#B45309',
                                }}
                              >
                                {r.registration_status}
                              </span>
                            </td>
                            <td style={{ padding: '10px', textAlign: 'right' }}>
                              <div style={{ display: 'flex', gap: '4px', justifyContent: 'flex-end' }}>
                                <button
                                  onClick={() => handleUpdateRegStatus(r.id, 'APPROVED')}
                                  style={{
                                    padding: '3px 8px',
                                    borderRadius: '6px',
                                    backgroundColor: '#DCFCE7',
                                    color: '#15803D',
                                    border: 'none',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  Approve
                                </button>
                                <button
                                  onClick={() => handleUpdateRegStatus(r.id, 'REJECTED')}
                                  style={{
                                    padding: '3px 8px',
                                    borderRadius: '6px',
                                    backgroundColor: '#FEF2F2',
                                    color: '#991B1B',
                                    border: 'none',
                                    fontSize: '11px',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  Reject
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* TAB 4: COLLEGES & ELIGIBILITY */}
            {manageTab === 'colleges' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <p style={{ margin: 0, fontSize: '13px', color: '#475569' }}>
                  Restrict this drive to specific institutions. If no colleges are selected, the drive is open to all colleges.
                </p>

                <div
                  style={{
                    maxHeight: '260px',
                    overflowY: 'auto',
                    border: '1px solid #CBD5E1',
                    borderRadius: '12px',
                    padding: '8px 12px',
                  }}
                >
                  {colleges.map((c) => {
                    const isSelected = selectedEligibleColleges.includes(c.id);
                    return (
                      <label
                        key={c.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '10px',
                          padding: '6px 8px',
                          borderRadius: '8px',
                          backgroundColor: isSelected ? '#EFF6FF' : 'transparent',
                          cursor: 'pointer',
                          fontSize: '13px',
                          marginBottom: '2px',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedEligibleColleges([...selectedEligibleColleges, c.id]);
                            } else {
                              setSelectedEligibleColleges(selectedEligibleColleges.filter((id) => id !== c.id));
                            }
                          }}
                        />
                        <span style={{ fontWeight: 600, color: '#0F172A' }}>{c.name}</span>
                        <span style={{ fontSize: '11px', color: '#64748B', fontFamily: 'monospace' }}>({c.code})</span>
                      </label>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '13px', color: '#64748B' }}>
                    {selectedEligibleColleges.length} colleges restricted
                  </span>
                  <button
                    onClick={handleSaveEligibility}
                    style={{
                      backgroundColor: '#0052CC',
                      color: '#FFFFFF',
                      padding: '10px 20px',
                      borderRadius: '10px',
                      border: 'none',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: 'pointer',
                    }}
                  >
                    Save Eligibility
                  </button>
                </div>
              </div>
            )}

            {/* TAB 5: INVITATIONS */}
            {manageTab === 'invitations' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <form
                  onSubmit={handleCreateInvitation}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr) auto',
                    gap: '10px',
                    alignItems: 'flex-end',
                    padding: '14px',
                    backgroundColor: '#F8FAFC',
                    borderRadius: '12px',
                    border: '1px solid #E2E8F0',
                  }}
                >
                  <div>
                    <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                      Access Code (Optional)
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. VIP-2026"
                      value={newInviteCode}
                      onChange={(e) => setNewInviteCode(e.target.value.toUpperCase())}
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid #CBD5E1',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                      Label
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Phase 1 Cohort"
                      value={newInviteLabel}
                      onChange={(e) => setNewInviteLabel(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid #CBD5E1',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                      Max Uses
                    </label>
                    <input
                      type="number"
                      placeholder="Unlimited"
                      min="1"
                      value={newInviteMaxUses}
                      onChange={(e) => setNewInviteMaxUses(e.target.value === '' ? '' : Number(e.target.value))}
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid #CBD5E1',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                      Expiry Date
                    </label>
                    <input
                      type="date"
                      value={newInviteExpiry}
                      onChange={(e) => setNewInviteExpiry(e.target.value)}
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: '1px solid #CBD5E1',
                        fontSize: '13px',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>

                  <button
                    type="submit"
                    style={{
                      backgroundColor: '#0052CC',
                      color: '#FFFFFF',
                      padding: '9px 16px',
                      borderRadius: '8px',
                      border: 'none',
                      fontWeight: 700,
                      fontSize: '13px',
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Generate Invite
                  </button>
                </form>

                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
                  <thead>
                    <tr style={{ borderBottom: '2px solid #E2E8F0', color: '#64748B', fontWeight: 700 }}>
                      <th style={{ padding: '8px 10px' }}>Access Code</th>
                      <th style={{ padding: '8px 10px' }}>Label</th>
                      <th style={{ padding: '8px 10px' }}>Usage</th>
                      <th style={{ padding: '8px 10px' }}>Expires</th>
                      <th style={{ padding: '8px 10px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invitations.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ padding: '20px', textAlign: 'center', color: '#64748B' }}>
                          No invitation access codes generated yet.
                        </td>
                      </tr>
                    ) : (
                      invitations.map((inv) => (
                        <tr key={inv.id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                          <td style={{ padding: '10px', fontFamily: 'monospace', fontWeight: 700, color: '#0052CC' }}>
                            {inv.access_code}
                          </td>
                          <td style={{ padding: '10px', color: '#334155' }}>{inv.label || 'Default'}</td>
                          <td style={{ padding: '10px' }}>
                            {inv.usage_count} {inv.max_uses ? `/ ${inv.max_uses}` : 'uses'}
                          </td>
                          <td style={{ padding: '10px', color: '#64748B' }}>
                            {inv.expires_at ? new Date(inv.expires_at).toLocaleDateString() : 'Never'}
                          </td>
                          <td style={{ padding: '10px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
                              <button
                                onClick={() => {
                                  const url = `${window.location.origin}/assessment/register?code=${inv.access_code}`;
                                  copyToClipboard(url, 'Invite Link');
                                }}
                                style={{
                                  padding: '4px 10px',
                                  borderRadius: '6px',
                                  border: '1px solid #CBD5E1',
                                  backgroundColor: '#FFFFFF',
                                  color: '#0052CC',
                                  fontSize: '11px',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Copy URL
                              </button>
                              <button
                                onClick={() => handleRevokeInvitation(inv.id)}
                                style={{
                                  padding: '4px 10px',
                                  borderRadius: '6px',
                                  border: '1px solid #FECACA',
                                  backgroundColor: '#FEF2F2',
                                  color: '#991B1B',
                                  fontSize: '11px',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                }}
                              >
                                Revoke
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* TAB: ANALYTICS & REPORTS (Candidate Deduplicated) */}
            {(manageTab === 'reports' || manageTab === 'analytics') && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                {reports ? (
                  <div>
                    {/* Deduplicated Analytics KPI Grid */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                        gap: '12px',
                        marginBottom: '20px',
                      }}
                    >
                      <div style={{ padding: '16px', backgroundColor: '#F8FAFC', borderRadius: '14px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '24px', fontWeight: 800, color: '#0F172A' }}>
                          {reports.total_unique_candidates ?? reports.attended_count ?? reports.total_registered ?? 0}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', marginTop: '2px' }}>
                          Unique Candidates
                        </div>
                      </div>
                      <div style={{ padding: '16px', backgroundColor: '#F8FAFC', borderRadius: '14px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '24px', fontWeight: 800, color: '#0052CC' }}>
                          {reports.total_attempts ?? reports.attended_count ?? 0}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', marginTop: '2px' }}>
                          Total Attempts
                        </div>
                      </div>
                      <div style={{ padding: '16px', backgroundColor: '#F8FAFC', borderRadius: '14px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '24px', fontWeight: 800, color: '#059669' }}>
                          {reports.completed_attempts ?? reports.completed_count ?? 0}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', marginTop: '2px' }}>
                          Completed
                        </div>
                      </div>
                      <div style={{ padding: '16px', backgroundColor: '#F8FAFC', borderRadius: '14px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '24px', fontWeight: 800, color: '#D97706' }}>
                          {reports.in_progress_attempts ?? reports.in_progress_count ?? 0}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', marginTop: '2px' }}>
                          In Progress
                        </div>
                      </div>
                      <div style={{ padding: '16px', backgroundColor: '#F8FAFC', borderRadius: '14px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '24px', fontWeight: 800, color: '#DC2626' }}>
                          {reports.flagged_attempts ?? 0}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', marginTop: '2px' }}>
                          Flagged
                        </div>
                      </div>
                      <div style={{ padding: '16px', backgroundColor: '#F8FAFC', borderRadius: '14px', textAlign: 'center', border: '1px solid #E2E8F0' }}>
                        <div style={{ fontSize: '24px', fontWeight: 800, color: '#4F46E5' }}>
                          {reports.average_score !== undefined ? `${reports.average_score} pts` : 'N/A'}
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748B', fontWeight: 700, textTransform: 'uppercase', marginTop: '2px' }}>
                          Avg Score
                        </div>
                      </div>
                    </div>

                    {/* Detailed Per-Assessment Breakdown */}
                    <div style={{ marginBottom: '24px' }}>
                      <h4 style={{ margin: '0 0 12px', fontSize: '14px', fontWeight: 800, color: '#1E293B', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                        <span>Associated Assessments Performance</span>
                        <span style={{ fontSize: '12px', fontWeight: 600, color: '#64748B' }}>
                          Completion Rate: {reports.completion_rate ? `${reports.completion_rate}%` : '0%'}
                        </span>
                      </h4>
                      <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px', borderRadius: '12px', overflow: 'hidden', border: '1px solid #E2E8F0' }}>
                        <thead>
                          <tr style={{ backgroundColor: '#F8FAFC', borderBottom: '2px solid #E2E8F0', color: '#475569', fontSize: '11px', textTransform: 'uppercase' }}>
                            <th style={{ padding: '10px 12px' }}>Assessment Title & Code</th>
                            <th style={{ padding: '10px 12px' }}>Delivery Mode</th>
                            <th style={{ padding: '10px 12px' }}>Attempts</th>
                            <th style={{ padding: '10px 12px' }}>Completed</th>
                            <th style={{ padding: '10px 12px' }}>In Progress</th>
                            <th style={{ padding: '10px 12px' }}>Avg Score</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reports.assessments_breakdown && reports.assessments_breakdown.length > 0 ? (
                            reports.assessments_breakdown.map((ab: any) => (
                              <tr key={ab.assessment_id} style={{ borderBottom: '1px solid #F1F5F9' }}>
                                <td style={{ padding: '12px', fontWeight: 700, color: '#0F172A' }}>
                                  <div>{ab.title || ab.assessment_title}</div>
                                  <div style={{ fontSize: '11px', color: '#0052CC', fontWeight: 600 }}>{ab.code || ab.assessment_code}</div>
                                </td>
                                <td style={{ padding: '12px', color: '#64748B' }}>
                                  <span style={{ padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 600, backgroundColor: '#F1F5F9' }}>
                                    {ab.delivery_mode || 'MCQ'}
                                  </span>
                                </td>
                                <td style={{ padding: '12px', fontWeight: 700 }}>{ab.total_attempts ?? ab.attempts_count ?? 0}</td>
                                <td style={{ padding: '12px', color: '#059669', fontWeight: 700 }}>{ab.completed_attempts ?? ab.completed_count ?? 0}</td>
                                <td style={{ padding: '12px', color: '#D97706', fontWeight: 700 }}>{ab.in_progress_attempts ?? ab.in_progress_count ?? 0}</td>
                                <td style={{ padding: '12px', color: '#4F46E5', fontWeight: 700 }}>
                                  {ab.average_score !== undefined ? `${ab.average_score} pts` : '-'}
                                </td>
                              </tr>
                            ))
                          ) : (
                            <tr>
                              <td colSpan={6} style={{ padding: '20px', textAlign: 'center', color: '#94A3B8' }}>
                                No assessment attempt data recorded yet for this drive.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>

                    {/* Participating Colleges Breakdown */}
                    {reports.college_participation && reports.college_participation.length > 0 && (
                      <div>
                        <h4 style={{ margin: '0 0 12px', fontSize: '14px', fontWeight: 800, color: '#1E293B' }}>
                          Institutional Participation
                        </h4>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '10px' }}>
                          {reports.college_participation.map((cp: any, idx: number) => (
                            <div key={idx} style={{ padding: '12px 14px', backgroundColor: '#F8FAFC', borderRadius: '10px', border: '1px solid #E2E8F0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <span style={{ fontSize: '12px', fontWeight: 700, color: '#0F172A', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {cp.college_name}
                              </span>
                              <span style={{ fontSize: '12px', fontWeight: 800, color: '#0052CC', backgroundColor: '#EFF6FF', padding: '2px 8px', borderRadius: '6px' }}>
                                {cp.candidate_count}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <p style={{ color: '#64748B', textAlign: 'center', padding: '24px' }}>Loading analytics report...</p>
                )}
              </div>
            )}

            {/* TAB: SETTINGS & ELIGIBILITY */}
            {manageTab === 'settings' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                <div style={{ padding: '20px', backgroundColor: '#F8FAFC', borderRadius: '16px', border: '1px solid #E2E8F0' }}>
                  <h4 style={{ margin: '0 0 16px', fontSize: '15px', fontWeight: 800, color: '#0F172A' }}>
                    Drive Settings & Operational Parameters
                  </h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Drive Name</label>
                        <input
                          type="text"
                          value={editForm.name}
                          onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                          style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                        />
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Drive Code</label>
                        <input
                          type="text"
                          value={editForm.code}
                          onChange={(e) => setEditForm({ ...editForm, code: e.target.value.toUpperCase() })}
                          style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px', fontFamily: 'monospace' }}
                        />
                      </div>
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Description</label>
                      <textarea
                        rows={3}
                        value={editForm.description}
                        onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                        style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px' }}
                      />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Status</label>
                        <select
                          value={editForm.status}
                          onChange={(e) => setEditForm({ ...editForm, status: e.target.value as any })}
                          style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: '#FFFFFF' }}
                        >
                          <option value="DRAFT">Draft</option>
                          <option value="UPCOMING">Upcoming</option>
                          <option value="ACTIVE">Active</option>
                          <option value="COMPLETED">Completed</option>
                          <option value="ARCHIVED">Archived</option>
                        </select>
                      </div>
                      <div>
                        <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>Visibility</label>
                        <select
                          value={editForm.visibility}
                          onChange={(e) => setEditForm({ ...editForm, visibility: e.target.value as any })}
                          style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '13px', backgroundColor: '#FFFFFF' }}
                        >
                          <option value="PUBLIC">Public</option>
                          <option value="INVITE_ONLY">Invite Only</option>
                        </select>
                      </div>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '6px' }}>
                      <button
                        type="button"
                        onClick={handleUpdateDrive}
                        disabled={updating}
                        style={{
                          padding: '10px 20px',
                          borderRadius: '10px',
                          border: 'none',
                          backgroundColor: '#0052CC',
                          color: '#FFFFFF',
                          fontWeight: 700,
                          fontSize: '13px',
                          cursor: 'pointer',
                        }}
                      >
                        {updating ? 'Saving Changes...' : 'Save Drive Settings'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Institutional Eligibility Embedded in Settings */}
                <div style={{ padding: '20px', backgroundColor: '#F8FAFC', borderRadius: '16px', border: '1px solid #E2E8F0' }}>
                  <h4 style={{ margin: '0 0 12px', fontSize: '15px', fontWeight: 800, color: '#0F172A' }}>
                    Eligible Colleges & Institutions
                  </h4>
                  <p style={{ margin: '0 0 14px', fontSize: '13px', color: '#64748B' }}>
                    Leave unselected to make this Drive open to all verified institutions.
                  </p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: '8px', maxHeight: '180px', overflowY: 'auto', padding: '8px', backgroundColor: '#FFFFFF', borderRadius: '10px', border: '1px solid #E2E8F0', marginBottom: '14px' }}>
                    {colleges.map((c) => {
                      const isChecked = selectedEligibleColleges.includes(c.id);
                      return (
                        <label key={c.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#0F172A', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedEligibleColleges([...selectedEligibleColleges, c.id]);
                              } else {
                                setSelectedEligibleColleges(selectedEligibleColleges.filter((id) => id !== c.id));
                              }
                            }}
                          />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.name} ({c.code})</span>
                        </label>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      onClick={handleSaveEligibility}
                      style={{
                        padding: '8px 18px',
                        borderRadius: '10px',
                        border: 'none',
                        backgroundColor: '#0F172A',
                        color: '#FFFFFF',
                        fontWeight: 700,
                        fontSize: '13px',
                        cursor: 'pointer',
                      }}
                    >
                      Update Eligible Colleges
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </AccessibleModal>
    </PageContainer>
  );
}
