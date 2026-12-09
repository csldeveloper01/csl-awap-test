import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { adminKeys, useDebouncedValue } from '../../api/adminQueries';
import { useAdminTheme } from '../../utils/adminTheme';
import { OdometerCard } from '../../components/admin/OdometerCard';
import { FoldedCardSkeleton } from '../../components/admin/SkeletonLoaders';
import { PageContainer, SectionHeader, StatusBadge, SearchToolbar, EmptyState, ProgressBar, PaginationBar, useToast } from '../../components/ui';
import {
  getAdminLiveAttemptsPaginated,
  deleteAdminAttempt,
  type AdminLiveAttempt,
  type PaginatedResponse,
} from '../../api/admin';

interface AdminLiveAttemptsViewProps {
  onReviewAttempt: (attemptId: string) => void;
}

export function AdminLiveAttemptsView({ onReviewAttempt }: AdminLiveAttemptsViewProps) {
  const { tokens } = useAdminTheme();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search.trim(), 250);
  const [stateFilter, setStateFilter] = useState('');
  const [evalFilter, setEvalFilter] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selectedAttemptIds, setSelectedAttemptIds] = useState<string[]>([]);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, stateFilter, evalFilter]);

  const {
    data: attemptsPage,
    isLoading: loading,
    isFetching,
    isPlaceholderData,
    isError,
    refetch,
  } = useQuery<PaginatedResponse<AdminLiveAttempt>>({
    queryKey: adminKeys.liveAttemptsList({
      state: stateFilter || undefined,
      search: debouncedSearch || undefined,
      coding_eval_status: evalFilter || undefined,
      page,
      pageSize,
    }),
    queryFn: () =>
      getAdminLiveAttemptsPaginated({
        state: stateFilter || undefined,
        search: debouncedSearch || undefined,
        coding_eval_status: evalFilter || undefined,
        page,
        page_size: pageSize,
      }),
    placeholderData: keepPreviousData,
    staleTime: 8_000,
    refetchInterval: autoRefresh ? 10_000 : false,
  });

  const attempts = attemptsPage?.results ?? [];
  const totalCount = attemptsPage?.count ?? attempts.length;
  const totalPages = Math.max(1, attemptsPage?.num_pages ?? 1);
  const currentPage = attemptsPage?.current_page ?? page;

  const loadAttempts = async () => {
    await refetch();
  };

  const handleToggleSelectAllAttempts = (e: React.ChangeEvent<HTMLInputElement>) => {
    const pageIds = attempts.map((a) => a.id);
    if (e.target.checked) {
      setSelectedAttemptIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    } else {
      const pageSet = new Set(pageIds);
      setSelectedAttemptIds((prev) => prev.filter((id) => !pageSet.has(id)));
    }
  };

  const handleToggleSelectAttempt = (id: string) => {
    setSelectedAttemptIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleDeleteAttempt = async (att: AdminLiveAttempt) => {
    const confirmed = window.confirm(
      `Are you sure you want to permanently delete the assessment attempt for candidate ${att.candidate_name} (${att.register_number})?`
    );
    if (!confirmed) return;

    try {
      await deleteAdminAttempt(att.id);
      void queryClient.invalidateQueries({ queryKey: adminKeys.liveAttemptsRoot });
      setSelectedAttemptIds((prev) => prev.filter((id) => id !== att.id));
      showToast({ type: 'success', title: 'Attempt Deleted', message: `Removed attempt for ${att.candidate_name}.` });
    } catch {
      showToast({ type: 'error', title: 'Delete Failed', message: 'Failed to delete attempt.' });
    }
  };

  const formatSeconds = (secs: number) => {
    if (secs <= 0) return '00:00';
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const activeCount = attempts.filter((a) => a.state === 'IN_PROGRESS').length;
  const submittedCount = attempts.filter(
    (a) => a.state === 'SUBMITTED' || a.state === 'COMPLETED_PENDING_MANUAL_EVALUATION'
  ).length;
  const autoEvaluatedCount = attempts.filter((a) => a.coding_eval_status === 'AUTO_EVALUATED').length;
  const manualPendingCount = attempts.filter(
    (a) => a.is_manual_evaluation_pending === true || a.coding_eval_status === 'MANUAL_REVIEW_REQUIRED'
  ).length;
  const flaggedCount = attempts.filter((a) => a.is_flagged).length;

  const getAttemptStateLabel = (state: string) => {
    if (state === 'SUBMITTED') return 'Submitted';
    if (state === 'COMPLETED_PENDING_MANUAL_EVALUATION') return 'Submitted (Pending Review)';
    if (state === 'IN_PROGRESS') return 'In Progress';
    if (state === 'TIMED_OUT') return 'Timed Out';
    if (state === 'FLAGGED_FOR_REVIEW') return 'Flagged';
    if (state === 'CREATED') return 'Created';
    return state;
  };

  const getCodingEvalBadge = (att: AdminLiveAttempt) => {
    const statusKey = att.coding_eval_status || 'NONE';
    if (statusKey === 'IN_PROGRESS') {
      return { status: 'EVALUATION_IN_PROGRESS', label: 'Evaluation in progress' };
    }
    if (statusKey === 'AUTO_EVALUATED') {
      return { status: 'AUTO_EVALUATED', label: 'Automatically evaluated' };
    }
    if (statusKey === 'EVALUATION_FAILED') {
      return { status: 'EVALUATION_FAILED', label: 'Evaluation failed' };
    }
    if (statusKey === 'MANUAL_REVIEW_REQUIRED') {
      return { status: 'MANUAL_REVIEW_REQUIRED', label: 'Manual review required' };
    }
    if (statusKey === 'FINALIZED') {
      return { status: 'FINALIZED', label: 'Finalized' };
    }
    return null;
  };

  return (
    <PageContainer>
      <SectionHeader
        title="Live Sessions Monitor"
        description="Real-time view of candidate attempt progression, remaining time, tab switches, and proctoring integrity status."
        actions={
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', fontWeight: 500, color: tokens.textSecondary, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={autoRefresh}
                onChange={(e) => setAutoRefresh(e.target.checked)}
                style={{ accentColor: tokens.cslBlue, cursor: 'pointer', width: '15px', height: '15px' }}
              />
              Auto-refresh (10s)
            </label>
            <button
              onClick={() => loadAttempts()}
              className="csl-btn-secondary"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              🔄 Refresh
            </button>
          </div>
        }
      />

      {/* Metrics Row */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
          gap: '16px',
        }}
      >
        <OdometerCard label="Tracked Sessions" value={attempts.length} subtitle="Loaded attempts" />
        <OdometerCard label="In Progress" value={activeCount} subtitle="Live active now" accent="blue" />
        <OdometerCard label="Submitted" value={submittedCount} subtitle="Completed sessions" accent="green" />
        <OdometerCard label="Auto-Evaluated" value={autoEvaluatedCount} subtitle="Coding auto-graded" accent="green" />
        <OdometerCard label="Manual Review" value={manualPendingCount} subtitle="Awaiting review" accent="amber" />
        <OdometerCard label="Flagged" value={flaggedCount} subtitle="Integrity alerts" accent="red" />
      </div>

      {/* Search & Status Filter */}
      <SearchToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search candidate, roll number, or college..."
        filters={
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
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
              <option value="">All Attempt States</option>
              <option value="IN_PROGRESS">In Progress</option>
              <option value="SUBMITTED">Submitted</option>
              <option value="COMPLETED_PENDING_MANUAL_EVALUATION">Submitted (Pending Review)</option>
              <option value="TIMED_OUT">Timed Out</option>
              <option value="FLAGGED_FOR_REVIEW">Flagged</option>
            </select>

            <select
              value={evalFilter}
              onChange={(e) => setEvalFilter(e.target.value)}
              aria-label="Filter by coding evaluation status"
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
              <option value="">All Coding Evaluations</option>
              <option value="IN_PROGRESS">Evaluation In Progress</option>
              <option value="AUTO_EVALUATED">Automatically Evaluated</option>
              <option value="EVALUATION_FAILED">Evaluation Failed</option>
              <option value="MANUAL_REVIEW_REQUIRED">Manual Review Required</option>
              <option value="FINALIZED">Finalized</option>
            </select>
          </div>
        }
      />

      {/* Live Sessions Table / Cards */}
      <div
        className="csl-card"
        style={{
          padding: 0,
          overflowX: 'auto',
        }}
      >
        <div style={{ minWidth: '980px' }}>
          {/* Table Header Row */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '40px 2fr 1.15fr 1.35fr 1fr 0.85fr 0.85fr 1fr',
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
                checked={attempts.length > 0 && attempts.every((a) => selectedAttemptIds.includes(a.id))}
                ref={(el) => {
                  const pageSelected = attempts.filter((a) => selectedAttemptIds.includes(a.id)).length;
                  if (el) el.indeterminate = pageSelected > 0 && pageSelected < attempts.length;
                }}
                onChange={handleToggleSelectAllAttempts}
                title="Select all sessions on this page"
                style={{ cursor: 'pointer', width: '15px', height: '15px', accentColor: tokens.cslBlue }}
              />
            </div>
            <div>Candidate</div>
            <div>Attempt Status</div>
            <div>Code Evaluation</div>
            <div>Time Remaining</div>
            <div style={{ textAlign: 'center' }}>Tab Switches</div>
            <div style={{ textAlign: 'center' }}>Fullscreen Exits</div>
            <div>Integrity Status</div>
          </div>

          {loading ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', padding: '16px' }}>
              <FoldedCardSkeleton />
              <FoldedCardSkeleton />
              <FoldedCardSkeleton />
              <FoldedCardSkeleton />
            </div>
          ) : isError ? (
            <div style={{ padding: '24px' }}>
              <EmptyState
                title="Failed to load live sessions"
                description="Unable to fetch live session telemetry. Please retry."
                action={
                  <button type="button" onClick={() => void refetch()} className="csl-btn-primary">
                    Retry
                  </button>
                }
              />
            </div>
          ) : attempts.length === 0 ? (
            <div style={{ padding: '24px' }}>
              <EmptyState
                title="No live assessment attempts found"
                description="No candidate sessions match the selected state or search query."
              />
            </div>
          ) : (
            <div>
              {attempts.map((att) => {
                const totalQ = att.total_questions || 50;
                const progressPct = Math.min(100, Math.round((att.answered_count / totalQ) * 100));
                const isSelected = selectedAttemptIds.includes(att.id);

                return (
                  <div
                    key={att.id}
                    style={{
                      padding: '14px 18px',
                      borderBottom: `1px solid ${tokens.borderLight}`,
                      backgroundColor: isSelected ? tokens.cslBlueSoftBg : 'transparent',
                    }}
                  >
                    {/* Top Grid Row */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '40px 2fr 1.15fr 1.35fr 1fr 0.85fr 0.85fr 1fr',
                        alignItems: 'center',
                        marginBottom: '12px',
                      }}
                    >
                      <div>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectAttempt(att.id)}
                          style={{ cursor: 'pointer', width: '15px', height: '15px', accentColor: tokens.cslBlue }}
                        />
                      </div>

                      <div>
                        <div style={{ fontSize: '14px', fontWeight: 600, color: tokens.textPrimary }}>
                          {att.candidate_name}
                        </div>
                        <div style={{ fontSize: '12px', color: tokens.textMuted, marginTop: '2px', fontFamily: tokens.monoFamily }}>
                          {att.register_number}
                        </div>
                        <div style={{ fontSize: '12px', color: tokens.textSecondary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '240px' }}>
                          {att.college || 'Academic Institution'}
                        </div>
                      </div>

                      <div>
                        <StatusBadge
                          status={att.state}
                          label={getAttemptStateLabel(att.state)}
                          size="sm"
                        />
                      </div>

                      <div data-testid="live-attempt-coding-eval">
                        {(() => {
                          const evalBadge = getCodingEvalBadge(att);
                          if (!evalBadge) {
                            return (
                              <span style={{ fontSize: '12px', color: tokens.textMuted }}>
                                {att.delivery_mode === 'CODING' ? 'Awaiting Code' : '—'}
                              </span>
                            );
                          }
                          return (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                              <StatusBadge
                                status={evalBadge.status}
                                label={evalBadge.label}
                                size="sm"
                              />
                              {(att.coding_submissions_count || 0) > 0 && (
                                <span style={{ fontSize: '11px', color: tokens.textMuted }}>
                                  {att.coding_submissions_count} coding {att.coding_submissions_count === 1 ? 'problem' : 'problems'}
                                </span>
                              )}
                            </div>
                          );
                        })()}
                      </div>

                      <div className="csl-tabular" style={{ fontSize: '13px', fontWeight: 600, color: tokens.textPrimary, fontFamily: tokens.monoFamily }}>
                        {att.state === 'SUBMITTED' || att.state === 'TIMED_OUT' || att.state === 'COMPLETED_PENDING_MANUAL_EVALUATION' ? (
                          <span style={{ color: tokens.textMuted, fontFamily: tokens.fontFamily }}>Session Finished</span>
                        ) : (
                          formatSeconds(att.remaining_seconds)
                        )}
                      </div>

                      <div className="csl-tabular" style={{ textAlign: 'center', fontSize: '15px', fontWeight: 700, color: (att.tab_switch_count || 0) > 0 ? tokens.warningText : tokens.textPrimary }}>
                        {String(att.tab_switch_count || 0).padStart(2, '0')}
                      </div>

                      <div className="csl-tabular" style={{ textAlign: 'center', fontSize: '15px', fontWeight: 700, color: (att.fullscreen_exit_count || 0) > 0 ? tokens.dangerText : tokens.textPrimary }}>
                        {String(att.fullscreen_exit_count || 0).padStart(2, '0')}
                      </div>

                      <div>
                        <StatusBadge
                          status={att.is_flagged ? 'FLAGGED' : 'ACTIVE'}
                          label={att.is_flagged ? 'Flagged' : 'Normal'}
                          size="sm"
                        />
                      </div>
                    </div>

                    {/* Bottom Row: Question Progress Bar & Actions */}
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '16px',
                        flexWrap: 'wrap',
                        borderTop: `1px solid ${tokens.borderLight}`,
                        paddingTop: '10px',
                      }}
                    >
                      <div style={{ flex: 1, minWidth: '240px', maxWidth: '420px' }}>
                        <ProgressBar
                          label="Question Progress"
                          rightText={`${att.answered_count}/${totalQ} (${progressPct}%)`}
                          value={progressPct}
                          tone={att.is_flagged ? 'warning' : 'success'}
                          height={6}
                        />
                      </div>

                      <div style={{ display: 'flex', gap: '8px' }}>
                        <button
                          onClick={() => onReviewAttempt(att.id)}
                          className="csl-btn-primary"
                          style={{ padding: '6px 14px', fontSize: '12px' }}
                        >
                          Inspect Review
                        </button>
                        <button
                          onClick={() => handleDeleteAttempt(att)}
                          style={{
                            backgroundColor: tokens.dangerBg,
                            color: tokens.dangerText,
                            border: `1px solid ${tokens.dangerBorder}`,
                            borderRadius: '8px',
                            padding: '6px 14px',
                            fontSize: '12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <PaginationBar
          currentPage={currentPage}
          totalPages={totalPages}
          totalCount={totalCount}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(sz) => {
            setPageSize(sz);
            setPage(1);
          }}
          isFetching={isFetching}
          isPlaceholderData={isPlaceholderData}
          itemLabel="session"
          testId="live-attempts-pagination-bar"
        />
      </div>
    </PageContainer>
  );
}
