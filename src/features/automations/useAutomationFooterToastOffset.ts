import { useIsPresent } from 'framer-motion';
import { useLayoutEffect, type RefObject } from 'react';

// Published on :root while the automation editor is visible so .toast-stack
// lifts above the footer's validation reason and primary button.
export const AUTOMATION_EDITOR_FOOTER_OFFSET_VAR = '--automation-editor-footer-offset';

interface FooterRect {
  width: number;
  height: number;
  top: number;
}

interface FooterOffsetTarget {
  clientHeight: number;
  style: {
    setProperty(name: string, value: string): void;
    removeProperty(name: string): unknown;
  };
}

interface MeasurableFooter {
  getBoundingClientRect(): FooterRect;
}

interface FooterOffsetObserver {
  observe(target: MeasurableFooter): void;
  disconnect(): void;
}

interface BindFooterOffsetOptions {
  createResizeObserver?: (callback: () => void) => FooterOffsetObserver;
  subscribeViewportResize?: (callback: () => void) => () => void;
}

let activeOwner: symbol | null = null;

export function computeFooterToastOffsetPx(
  footerRect: FooterRect,
  viewportHeight: number,
): number | null {
  if (
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0 ||
    !Number.isFinite(footerRect.top) ||
    !Number.isFinite(footerRect.width) ||
    !Number.isFinite(footerRect.height) ||
    footerRect.width <= 0 ||
    footerRect.height <= 0
  ) {
    return null;
  }
  const offset = Math.min(viewportHeight, Math.ceil(viewportHeight - footerRect.top));
  return offset > 0 ? offset : null;
}

export function bindAutomationFooterToastOffset(
  footer: MeasurableFooter,
  target: FooterOffsetTarget,
  options: BindFooterOffsetOptions = {},
): () => void {
  const owner = Symbol('automation-editor-footer');
  activeOwner = owner;

  const update = () => {
    if (activeOwner !== owner) return;
    const offset = computeFooterToastOffsetPx(footer.getBoundingClientRect(), target.clientHeight);
    if (offset === null) target.style.removeProperty(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR);
    else target.style.setProperty(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR, `${String(offset)}px`);
  };

  update();

  let disconnectObserver: (() => void) | null = null;
  if (options.createResizeObserver) {
    const observer = options.createResizeObserver(update);
    observer.observe(footer);
    disconnectObserver = () => {
      observer.disconnect();
    };
  } else if (
    typeof ResizeObserver !== 'undefined' &&
    typeof Element !== 'undefined' &&
    footer instanceof Element
  ) {
    const observer = new ResizeObserver(update);
    observer.observe(footer);
    disconnectObserver = () => {
      observer.disconnect();
    };
  }

  let unsubscribeResize: (() => void) | null = null;
  if (options.subscribeViewportResize) {
    unsubscribeResize = options.subscribeViewportResize(update);
  } else if (typeof window !== 'undefined') {
    unsubscribeResize = subscribeWindowResize(update);
  }

  return () => {
    disconnectObserver?.();
    unsubscribeResize?.();
    if (activeOwner === owner) {
      activeOwner = null;
      target.style.removeProperty(AUTOMATION_EDITOR_FOOTER_OFFSET_VAR);
    }
  };
}

function subscribeWindowResize(callback: () => void): () => void {
  window.addEventListener('resize', callback);
  return () => {
    window.removeEventListener('resize', callback);
  };
}

export function useAutomationFooterToastOffset(footerRef: RefObject<HTMLElement | null>): void {
  const isPresent = useIsPresent();

  useLayoutEffect(() => {
    const footer = footerRef.current;
    if (!isPresent || !footer) return undefined;
    return bindAutomationFooterToastOffset(footer, document.documentElement);
  }, [footerRef, isPresent]);
}
