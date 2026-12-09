import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { prefersReducedMotion, useAdminTheme } from '../../utils/adminTheme';

const MODAL_CLOSE_DURATION_MS = 180;
const modalStack: string[] = [];

function syncBodyScrollLock() {
  if (typeof document === 'undefined') return;
  document.body.style.overflow = modalStack.length > 0 ? 'hidden' : '';
}

export interface ModalPortalProps {
  isOpen: boolean;
  onClose?: () => void;
  closeOnBackdropClick?: boolean;
  closeOnEscape?: boolean;
  padding?: string;
  zIndexBase?: number;
  children: React.ReactNode;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  ariaLabel?: string;
  /** Optional custom backdrop background; defaults to rgba(15, 23, 42, 0.58). */
  backdropColor?: string;
}

/**
 * Application-level modal portal rendered directly into document.body.
 * Guarantees full-viewport dimmed + blurred backdrop coverage above sidebar,
 * header, right panels, and any transformed tab containers.
 */
export function ModalPortal({
  isOpen,
  onClose,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  padding = '16px',
  zIndexBase = 10050,
  children,
  backdropColor = 'rgba(15, 23, 42, 0.58)',
}: ModalPortalProps) {
  const { tokens } = useAdminTheme();
  const modalId = useId();
  const [rendered, setRendered] = useState(isOpen);
  const [closing, setClosing] = useState(false);
  const [stackIndex, setStackIndex] = useState(0);
  const onCloseRef = useRef(onClose);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // Handle open/close lifecycle with exit animation before unmount
  useEffect(() => {
    if (isOpen) {
      setRendered(true);
      setClosing(false);
      return;
    }
    if (!rendered) return;

    if (prefersReducedMotion()) {
      setClosing(false);
      setRendered(false);
      return;
    }

    setClosing(true);
    const tid = window.setTimeout(() => {
      setClosing(false);
      setRendered(false);
    }, MODAL_CLOSE_DURATION_MS);
    return () => window.clearTimeout(tid);
  }, [isOpen, rendered]);

  // Ref-counted stack, body scroll lock, and Escape handler for topmost modal only
  useEffect(() => {
    if (!rendered) return;

    previousFocusRef.current = document.activeElement as HTMLElement | null;
    if (!modalStack.includes(modalId)) {
      modalStack.push(modalId);
    }
    setStackIndex(Math.max(0, modalStack.indexOf(modalId)));
    syncBodyScrollLock();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!closeOnEscape || e.key !== 'Escape') return;
      const topId = modalStack[modalStack.length - 1];
      if (topId === modalId && onCloseRef.current) {
        e.preventDefault();
        onCloseRef.current();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      const idx = modalStack.indexOf(modalId);
      if (idx !== -1) {
        modalStack.splice(idx, 1);
      }
      syncBodyScrollLock();
      const prevEl = previousFocusRef.current;
      if (prevEl && typeof prevEl.focus === 'function' && document.contains(prevEl)) {
        prevEl.focus();
      }
    };
  }, [rendered, modalId, closeOnEscape]);

  if (!rendered || typeof document === 'undefined') return null;

  const node = (
    <div
      role="presentation"
      data-testid="csl-modal-portal-backdrop"
      className={closing ? 'csl-modal-backdrop-exit' : 'csl-modal-backdrop-enter'}
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        backgroundColor: backdropColor,
        backdropFilter: 'blur(4px)',
        WebkitBackdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding,
        zIndex: zIndexBase + stackIndex * 10,
        fontFamily: tokens.fontFamily,
        overflowY: 'auto',
      }}
      onClick={(e) => {
        if (closeOnBackdropClick && e.target === e.currentTarget && onCloseRef.current) {
          onCloseRef.current();
        }
      }}
    >
      <div
        className={closing ? 'csl-modal-panel-exit' : 'csl-modal-panel-enter'}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
          maxHeight: '100%',
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            display: 'contents',
            pointerEvents: 'auto',
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );

  return createPortal(node, document.body);
}
