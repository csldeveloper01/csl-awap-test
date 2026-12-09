import React, { useState, useRef, useCallback } from 'react';
import { useAdminTheme } from '../../utils/adminTheme';

export type AsyncButtonVariant = 'primary' | 'secondary' | 'danger' | 'success' | 'ghost';
export type AsyncButtonSize = 'xs' | 'sm' | 'md';

export interface AsyncButtonProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  /** External loading state (e.g. from React Query mutation.isPending or row state). */
  isLoading?: boolean;
  /** Optional text displayed while loading, e.g. "Opening...", "Saving...". */
  loadingText?: React.ReactNode;
  variant?: AsyncButtonVariant;
  size?: AsyncButtonSize;
  icon?: React.ReactNode;
  /** Async or sync click handler. Promises automatically trigger pending state and prevent double-clicks. */
  onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void | Promise<unknown>;
  preventDoubleSubmit?: boolean;
}

const SIZE_STYLES: Record<AsyncButtonSize, React.CSSProperties> = {
  xs: { padding: '4px 9px', fontSize: '11.5px', borderRadius: '7px', gap: '5px' },
  sm: { padding: '6px 12px', fontSize: '12.5px', borderRadius: '8px', gap: '6px' },
  md: { padding: '9px 16px', fontSize: '13.5px', borderRadius: '8px', gap: '7px' },
};

export function AsyncButton({
  isLoading = false,
  loadingText,
  variant = 'primary',
  size = 'sm',
  icon,
  children,
  disabled = false,
  onClick,
  preventDoubleSubmit = true,
  className = '',
  style,
  type = 'button',
  ...rest
}: AsyncButtonProps) {
  const { tokens } = useAdminTheme();
  const [internalLoading, setInternalLoading] = useState(false);
  const inflightRef = useRef(false);

  const busy = Boolean(isLoading || internalLoading);
  const isDisabled = Boolean(disabled || busy);

  const handleClick = useCallback(
    async (e: React.MouseEvent<HTMLButtonElement>) => {
      if (isDisabled || !onClick) return;
      if (preventDoubleSubmit && inflightRef.current) return;

      const result = onClick(e);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        inflightRef.current = true;
        setInternalLoading(true);
        try {
          await result;
        } finally {
          inflightRef.current = false;
          setInternalLoading(false);
        }
      }
    },
    [isDisabled, onClick, preventDoubleSubmit]
  );

  const variantClass =
    variant === 'primary'
      ? 'csl-btn-primary'
      : variant === 'secondary'
      ? 'csl-btn-secondary'
      : '';

  const variantStyle: React.CSSProperties =
    variant === 'danger'
      ? {
          backgroundColor: tokens.dangerBg,
          color: tokens.dangerText,
          border: `1px solid ${tokens.dangerBorder}`,
          fontWeight: 600,
        }
      : variant === 'success'
      ? {
          backgroundColor: tokens.successBg,
          color: tokens.successText,
          border: `1px solid ${tokens.successBorder}`,
          fontWeight: 600,
        }
      : variant === 'ghost'
      ? {
          backgroundColor: 'transparent',
          color: tokens.textSecondary,
          border: '1px solid transparent',
          fontWeight: 500,
        }
      : {};

  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-busy={busy || undefined}
      onClick={handleClick}
      className={`csl-async-btn ${variantClass} ${className}`.trim()}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        whiteSpace: 'nowrap',
        lineHeight: 1.25,
        cursor: busy ? 'wait' : disabled ? 'not-allowed' : 'pointer',
        opacity: isDisabled ? 0.72 : 1,
        transition: 'opacity 160ms ease, transform 160ms ease, background-color 160ms ease, border-color 160ms ease',
        ...SIZE_STYLES[size],
        ...variantStyle,
        ...style,
      }}
      {...rest}
    >
      {busy ? (
        <span
          aria-hidden="true"
          className="csl-btn-spinner"
          style={{
            width: size === 'xs' ? '11px' : '13px',
            height: size === 'xs' ? '11px' : '13px',
            borderRadius: '50%',
            border: '2px solid currentColor',
            borderTopColor: 'transparent',
            display: 'inline-block',
            flexShrink: 0,
          }}
        />
      ) : icon ? (
        <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
          {icon}
        </span>
      ) : null}
      <span>{busy && loadingText !== undefined ? loadingText : children}</span>
    </button>
  );
}

export const LoadingButton = AsyncButton;
