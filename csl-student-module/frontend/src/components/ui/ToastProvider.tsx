import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAdminTheme } from '../../utils/adminTheme';

export type ToastType = 'success' | 'error' | 'warning' | 'info';

export interface ToastInput {
  type?: ToastType;
  title?: string;
  message: string;
  durationMs?: number;
  actionLabel?: string;
  onAction?: () => void;
}

export interface ToastItem extends Required<Pick<ToastInput, 'type' | 'message'>> {
  id: string;
  title?: string;
  durationMs: number;
  actionLabel?: string;
  onAction?: () => void;
  closing?: boolean;
}

interface ToastContextValue {
  showToast: (toast: ToastInput) => string;
  dismissToast: (id: string) => void;
  clearToasts: () => void;
  toasts: ToastItem[];
}

const DEFAULT_DURATIONS: Record<ToastType, number> = {
  success: 4500,
  info: 4500,
  warning: 6000,
  error: 7500,
};

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timersRef = useRef<Map<string, number>>(new Map());

  const removeToastNow = useCallback((id: string) => {
    const tid = timersRef.current.get(id);
    if (tid !== undefined) {
      window.clearTimeout(tid);
      timersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const dismissToast = useCallback(
    (id: string) => {
      const tid = timersRef.current.get(id);
      if (tid !== undefined) {
        window.clearTimeout(tid);
        timersRef.current.delete(id);
      }
      setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, closing: true } : t)));
      window.setTimeout(() => {
        removeToastNow(id);
      }, 170);
    },
    [removeToastNow]
  );

  const showToast = useCallback(
    (input: ToastInput): string => {
      const type: ToastType = input.type || 'info';
      const durationMs =
        typeof input.durationMs === 'number' && input.durationMs >= 0
          ? input.durationMs
          : DEFAULT_DURATIONS[type];
      const id = `csl-toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const item: ToastItem = {
        id,
        type,
        title: input.title,
        message: input.message,
        durationMs,
        actionLabel: input.actionLabel,
        onAction: input.onAction,
        closing: false,
      };

      setToasts((prev) => [...prev.slice(-4), item]);

      if (durationMs > 0 && typeof window !== 'undefined') {
        const tid = window.setTimeout(() => {
          dismissToast(id);
        }, durationMs);
        timersRef.current.set(id, tid);
      }

      return id;
    },
    [dismissToast]
  );

  const clearToasts = useCallback(() => {
    timersRef.current.forEach((tid) => window.clearTimeout(tid));
    timersRef.current.clear();
    setToasts([]);
  }, []);

  useEffect(() => {
    const map = timersRef.current;
    return () => {
      map.forEach((tid) => window.clearTimeout(tid));
      map.clear();
    };
  }, []);

  const value = useMemo(
    () => ({ showToast, dismissToast, clearToasts, toasts }),
    [showToast, dismissToast, clearToasts, toasts]
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    // Graceful fallback if rendered outside ToastProvider in isolated unit tests
    return {
      showToast: () => '',
      dismissToast: () => undefined,
      clearToasts: () => undefined,
      toasts: [],
    };
  }
  return ctx;
}

function ToastIcon({ type, color }: { type: ToastType; color: string }) {
  if (type === 'success') {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
        <polyline points="22 4 12 14.01 9 11.01" />
      </svg>
    );
  }
  if (type === 'error') {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <line x1="15" y1="9" x2="9" y2="15" />
        <line x1="9" y1="9" x2="15" y2="15" />
      </svg>
    );
  }
  if (type === 'warning') {
    return (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    );
  }
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </svg>
  );
}

function ToastViewport({ toasts, onDismiss }: { toasts: ToastItem[]; onDismiss: (id: string) => void }) {
  const { isDark, tokens } = useAdminTheme();

  if (typeof document === 'undefined' || toasts.length === 0) return null;

  const palette: Record<ToastType, { accent: string; bg: string; border: string; titleColor: string }> = {
    success: {
      accent: '#16A34A',
      bg: isDark ? '#0F2419' : '#F0FDF4',
      border: isDark ? '#166534' : '#BBF7D0',
      titleColor: isDark ? '#86EFAC' : '#166534',
    },
    error: {
      accent: '#DC2626',
      bg: isDark ? '#2A1215' : '#FEF2F2',
      border: isDark ? '#991B1B' : '#FECACA',
      titleColor: isDark ? '#FCA5A5' : '#991B1B',
    },
    warning: {
      accent: '#D97706',
      bg: isDark ? '#271D0B' : '#FFFBEB',
      border: isDark ? '#92400E' : '#FDE68A',
      titleColor: isDark ? '#FCD34D' : '#92400E',
    },
    info: {
      accent: tokens.cslBlue,
      bg: isDark ? '#0F1E36' : '#EFF6FF',
      border: isDark ? '#1E40AF' : '#BFDBFE',
      titleColor: isDark ? '#93C5FD' : '#1E40AF',
    },
  };

  const node = (
    <div
      data-testid="csl-toast-viewport"
      aria-label="Notifications"
      style={{
        position: 'fixed',
        bottom: '20px',
        right: '20px',
        zIndex: 10500,
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        maxWidth: 'min(420px, calc(100vw - 32px))',
        width: '100%',
        pointerEvents: 'none',
      }}
    >
      {toasts.map((t) => {
        const styleSet = palette[t.type];
        const isError = t.type === 'error';
        return (
          <div
            key={t.id}
            role={isError ? 'alert' : 'status'}
            aria-live={isError ? 'assertive' : 'polite'}
            aria-atomic="true"
            className={t.closing ? 'csl-toast-exit' : 'csl-toast-enter'}
            style={{
              pointerEvents: 'auto',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '12px',
              padding: '13px 14px',
              borderRadius: '12px',
              backgroundColor: styleSet.bg,
              border: `1px solid ${styleSet.border}`,
              borderLeft: `4px solid ${styleSet.accent}`,
              boxShadow: tokens.modalShadow,
              color: tokens.textPrimary,
            }}
          >
            <div style={{ flexShrink: 0, marginTop: '1px' }}>
              <ToastIcon type={t.type} color={styleSet.accent} />
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              {t.title && (
                <div
                  style={{
                    fontSize: '13px',
                    fontWeight: 700,
                    color: styleSet.titleColor,
                    marginBottom: '2px',
                  }}
                >
                  {t.title}
                </div>
              )}
              <div
                style={{
                  fontSize: '12.5px',
                  lineHeight: 1.45,
                  color: tokens.textPrimary,
                  wordBreak: 'break-word',
                }}
              >
                {t.message}
              </div>
              {t.actionLabel && t.onAction && (
                <button
                  type="button"
                  onClick={() => {
                    t.onAction?.();
                    onDismiss(t.id);
                  }}
                  style={{
                    marginTop: '6px',
                    padding: '3px 8px',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    borderRadius: '6px',
                    border: `1px solid ${styleSet.border}`,
                    backgroundColor: 'transparent',
                    color: styleSet.titleColor,
                    cursor: 'pointer',
                  }}
                >
                  {t.actionLabel}
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              aria-label="Dismiss notification"
              title="Dismiss"
              style={{
                flexShrink: 0,
                background: 'transparent',
                border: 'none',
                color: tokens.textMuted,
                cursor: 'pointer',
                padding: '2px 5px',
                fontSize: '14px',
                lineHeight: 1,
                borderRadius: '6px',
              }}
            >
              ✕
            </button>
          </div>
        );
      })}
    </div>
  );

  return createPortal(node, document.body);
}
