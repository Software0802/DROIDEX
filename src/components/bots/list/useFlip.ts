import { useLayoutEffect, useRef, type RefObject } from 'react';
import { prefersReducedMotion } from '../../../lib/motion';

const FLIGHT = { duration: 520, easing: 'cubic-bezier(0.3, 1.25, 0.5, 1)' };

/**
 * Flies every `[data-flip]` face under `root` from where it stood to where it
 * is once `order` has changed. Call the returned function just before the change.
 */
export function useFlip(root: RefObject<HTMLElement | null>, order: string): () => void {
  const before = useRef(new Map<string, DOMRect>());
  const faces = () => root.current?.querySelectorAll<HTMLElement>('[data-flip]') ?? [];

  useLayoutEffect(() => {
    const stood = before.current;
    before.current = new Map();
    if (stood.size === 0 || prefersReducedMotion()) return;
    faces().forEach((face) => {
      const from = stood.get(face.dataset.flip ?? '');
      if (!from) return;
      const to = face.getBoundingClientRect();
      const x = from.left + from.width / 2 - to.left - to.width / 2;
      const y = from.top + from.height / 2 - to.top - to.height / 2;
      if (Math.abs(x) + Math.abs(y) < 1) return;
      const start = `translate(${String(x)}px, ${String(y)}px) scale(${String(from.width / to.width)})`;
      face.animate({ transform: [start, 'none'] }, FLIGHT);
    });
  }, [order]);

  return () => {
    faces().forEach((face) =>
      before.current.set(face.dataset.flip ?? '', face.getBoundingClientRect()),
    );
  };
}
