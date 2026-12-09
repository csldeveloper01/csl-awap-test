import { useAdminTheme } from '../../utils/adminTheme';

export interface PaginationBarProps {
  currentPage: number;
  totalPages: number;
  totalCount: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  isFetching?: boolean;
  isPlaceholderData?: boolean;
  itemLabel?: string;
  testId?: string;
}

export function PaginationBar({
  currentPage,
  totalPages,
  totalCount,
  pageSize,
  onPageChange,
  onPageSizeChange,
  isFetching = false,
  isPlaceholderData = false,
  itemLabel = 'record',
  testId = 'csl-pagination-bar',
}: PaginationBarProps) {
  const { tokens } = useAdminTheme();
  const safeTotalPages = Math.max(1, totalPages);

  return (
    <div
      data-testid={testId}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexWrap: 'wrap',
        gap: '12px',
        padding: '12px 16px',
        borderTop: `1px solid ${tokens.border}`,
        backgroundColor: tokens.surfaceElevated,
        fontSize: '12.5px',
        color: tokens.textSecondary,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <span className="csl-tabular">
          Total: <strong style={{ color: tokens.textPrimary }}>{totalCount}</strong> {itemLabel}
          {totalCount === 1 ? '' : 's'}
        </span>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <span>Rows per page:</span>
          <select
            aria-label="Rows per page"
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            style={{
              padding: '4px 8px',
              borderRadius: '6px',
              border: `1px solid ${tokens.border}`,
              backgroundColor: tokens.inputBg,
              color: tokens.textPrimary,
              fontSize: '12.5px',
              cursor: 'pointer',
            }}
          >
            <option value={10}>10</option>
            <option value={25}>25</option>
            <option value={50}>50</option>
          </select>
        </label>
        {isFetching && isPlaceholderData && (
          <span
            data-testid={`${testId}-refreshing`}
            style={{ fontSize: '12px', color: tokens.cslBlue, fontWeight: 500 }}
          >
            Refreshing...
          </span>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => onPageChange(1)}
          disabled={currentPage <= 1 || isFetching}
          className="csl-btn-secondary"
          style={{ padding: '5px 10px', fontSize: '12px', opacity: currentPage <= 1 ? 0.5 : 1 }}
        >
          First
        </button>
        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, currentPage - 1))}
          disabled={currentPage <= 1 || isFetching}
          className="csl-btn-secondary"
          style={{ padding: '5px 10px', fontSize: '12px', opacity: currentPage <= 1 ? 0.5 : 1 }}
        >
          Previous
        </button>
        <span className="csl-tabular" style={{ padding: '0 8px', fontWeight: 600, color: tokens.textPrimary }}>
          Page {currentPage} of {safeTotalPages}
        </span>
        <button
          type="button"
          onClick={() => onPageChange(Math.min(safeTotalPages, currentPage + 1))}
          disabled={currentPage >= safeTotalPages || isFetching}
          className="csl-btn-secondary"
          style={{ padding: '5px 10px', fontSize: '12px', opacity: currentPage >= safeTotalPages ? 0.5 : 1 }}
        >
          Next
        </button>
        <button
          type="button"
          onClick={() => onPageChange(safeTotalPages)}
          disabled={currentPage >= safeTotalPages || isFetching}
          className="csl-btn-secondary"
          style={{ padding: '5px 10px', fontSize: '12px', opacity: currentPage >= safeTotalPages ? 0.5 : 1 }}
        >
          Last
        </button>
      </div>
    </div>
  );
}
