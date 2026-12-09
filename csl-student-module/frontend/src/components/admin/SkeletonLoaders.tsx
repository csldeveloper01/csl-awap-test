import { useAdminTheme } from '../../utils/adminTheme';

export function MetricCardSkeleton({ minWidth = '150px' }: { minWidth?: string }) {
  const { tokens } = useAdminTheme();
  return (
    <div
      style={{
        backgroundColor: tokens.surfaceCard,
        border: `1px solid ${tokens.border}`,
        borderRadius: '10px',
        padding: '20px',
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        flex: `1 1 ${minWidth}`,
        minHeight: '112px',
      }}
    >
      <div className="csl-skeleton-shimmer" style={{ height: '12px', width: '40%', borderRadius: '4px' }} />
      <div className="csl-skeleton-shimmer" style={{ height: '28px', width: '55%', borderRadius: '6px' }} />
      <div className="csl-skeleton-shimmer" style={{ height: '10px', width: '30%', borderRadius: '4px' }} />
    </div>
  );
}

export function MetricGridSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', width: '100%' }}>
      {Array.from({ length: count }).map((_, idx) => (
        <MetricCardSkeleton key={idx} />
      ))}
    </div>
  );
}

export function FoldedCardSkeleton() {
  const { tokens } = useAdminTheme();
  return (
    <div
      style={{
        backgroundColor: tokens.surfaceCard,
        borderRadius: '10px',
        border: `1px solid ${tokens.border}`,
        padding: '20px 24px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '16px',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: 1 }}>
        <div className="csl-skeleton-shimmer" style={{ height: '16px', width: '32%', borderRadius: '4px' }} />
        <div className="csl-skeleton-shimmer" style={{ height: '12px', width: '58%', borderRadius: '4px' }} />
      </div>
      <div style={{ display: 'flex', gap: '8px' }}>
        <div className="csl-skeleton-shimmer" style={{ height: '32px', width: '80px', borderRadius: '8px' }} />
        <div className="csl-skeleton-shimmer" style={{ height: '32px', width: '80px', borderRadius: '8px' }} />
      </div>
    </div>
  );
}

export function TableRowSkeleton({ columns = 5, rows = 5 }: { columns?: number; rows?: number }) {
  const { tokens } = useAdminTheme();
  return (
    <>
      {Array.from({ length: rows }).map((_, rIdx) => (
        <tr key={rIdx} style={{ borderBottom: `1px solid ${tokens.border}` }}>
          {Array.from({ length: columns }).map((__, cIdx) => (
            <td key={cIdx} style={{ padding: '14px 16px' }}>
              <div
                className="csl-skeleton-shimmer"
                style={{
                  height: '14px',
                  width: cIdx === 0 ? '70%' : cIdx === columns - 1 ? '45%' : '85%',
                  borderRadius: '4px',
                }}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function QuestionCardSkeleton({ count = 3 }: { count?: number }) {
  const { tokens } = useAdminTheme();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }}>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          style={{
            backgroundColor: tokens.surfaceCard,
            border: `1px solid ${tokens.border}`,
            borderRadius: '10px',
            padding: '18px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div className="csl-skeleton-shimmer" style={{ height: '12px', width: '18%', borderRadius: '4px' }} />
            <div className="csl-skeleton-shimmer" style={{ height: '20px', width: '64px', borderRadius: '9999px' }} />
          </div>
          <div className="csl-skeleton-shimmer" style={{ height: '16px', width: '80%', borderRadius: '4px' }} />
          <div className="csl-skeleton-shimmer" style={{ height: '14px', width: '55%', borderRadius: '4px' }} />
        </div>
      ))}
    </div>
  );
}

export function PageHeaderSkeleton() {
  const { tokens } = useAdminTheme();
  return (
    <div
      style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '12px',
        paddingBottom: '12px',
        borderBottom: `1px solid ${tokens.borderLight}`,
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: '1 1 260px' }}>
        <div className="csl-skeleton-shimmer" style={{ height: '24px', width: '240px', borderRadius: '6px' }} />
        <div className="csl-skeleton-shimmer" style={{ height: '14px', width: '380px', maxWidth: '90%', borderRadius: '4px' }} />
      </div>
      <div style={{ display: 'flex', gap: '8px' }}>
        <div className="csl-skeleton-shimmer" style={{ height: '36px', width: '110px', borderRadius: '8px' }} />
        <div className="csl-skeleton-shimmer" style={{ height: '36px', width: '125px', borderRadius: '8px' }} />
      </div>
    </div>
  );
}

export function TableSkeleton({ columns = 6, rows = 6 }: { columns?: number; rows?: number }) {
  const { tokens } = useAdminTheme();
  return (
    <div
      className="csl-card"
      style={{
        backgroundColor: tokens.surfaceCard,
        border: `1px solid ${tokens.border}`,
        borderRadius: '10px',
        overflow: 'hidden',
      }}
    >
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ backgroundColor: tokens.surfaceElevated, borderBottom: `1px solid ${tokens.border}` }}>
              {Array.from({ length: columns }).map((_, idx) => (
                <th key={idx} style={{ padding: '12px 16px' }}>
                  <div className="csl-skeleton-shimmer" style={{ height: '11px', width: '75%', borderRadius: '4px' }} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <TableRowSkeleton columns={columns} rows={rows} />
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function CardGridSkeleton({ count = 6, minWidth = '300px' }: { count?: number; minWidth?: string }) {
  const { tokens } = useAdminTheme();
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${minWidth}, 1fr))`, gap: '16px' }}>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          style={{
            backgroundColor: tokens.surfaceCard,
            border: `1px solid ${tokens.border}`,
            borderRadius: '12px',
            padding: '18px 20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div className="csl-skeleton-shimmer" style={{ height: '18px', width: '58%', borderRadius: '5px' }} />
            <div className="csl-skeleton-shimmer" style={{ height: '20px', width: '68px', borderRadius: '9999px' }} />
          </div>
          <div className="csl-skeleton-shimmer" style={{ height: '13px', width: '82%', borderRadius: '4px' }} />
          <div className="csl-skeleton-shimmer" style={{ height: '13px', width: '46%', borderRadius: '4px' }} />
          <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
            <div className="csl-skeleton-shimmer" style={{ height: '30px', width: '72px', borderRadius: '7px' }} />
            <div className="csl-skeleton-shimmer" style={{ height: '30px', width: '88px', borderRadius: '7px' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ActivityListSkeleton({ rows = 5 }: { rows?: number }) {
  const { tokens } = useAdminTheme();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {Array.from({ length: rows }).map((_, idx) => (
        <div
          key={idx}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            padding: '12px 14px',
            backgroundColor: tokens.surfaceCard,
            border: `1px solid ${tokens.border}`,
            borderRadius: '8px',
          }}
        >
          <div className="csl-skeleton-shimmer" style={{ width: '32px', height: '32px', borderRadius: '8px', flexShrink: 0 }} />
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div className="csl-skeleton-shimmer" style={{ height: '13px', width: '65%', borderRadius: '4px' }} />
            <div className="csl-skeleton-shimmer" style={{ height: '11px', width: '35%', borderRadius: '4px' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function DetailPanelSkeleton() {
  const { tokens } = useAdminTheme();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', padding: '4px 0' }}>
      <div className="csl-skeleton-shimmer" style={{ height: '22px', width: '45%', borderRadius: '6px' }} />
      <MetricGridSkeleton count={3} />
      <div
        style={{
          backgroundColor: tokens.surfaceElevated,
          border: `1px solid ${tokens.border}`,
          borderRadius: '10px',
          padding: '16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div className="csl-skeleton-shimmer" style={{ height: '14px', width: '90%', borderRadius: '4px' }} />
        <div className="csl-skeleton-shimmer" style={{ height: '14px', width: '75%', borderRadius: '4px' }} />
        <div className="csl-skeleton-shimmer" style={{ height: '14px', width: '60%', borderRadius: '4px' }} />
      </div>
    </div>
  );
}

export function FormFieldsSkeleton({ fields = 4 }: { fields?: number }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {Array.from({ length: fields }).map((_, idx) => (
        <div key={idx} style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div className="csl-skeleton-shimmer" style={{ height: '12px', width: '120px', borderRadius: '4px' }} />
          <div className="csl-skeleton-shimmer" style={{ height: '38px', width: '100%', borderRadius: '8px' }} />
        </div>
      ))}
    </div>
  );
}
