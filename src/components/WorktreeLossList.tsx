import { useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

export function WorktreeLossList({ losses }: { losses: readonly string[] }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({
    count: losses.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 32,
    overscan: 4,
  });
  if (!losses.length) return null;
  return (
    <div
      ref={scrollRef}
      role="list"
      tabIndex={0}
      className="max-h-40 overflow-y-auto"
      aria-label="Work that will be lost"
    >
      <div className="relative" style={{ height: rows.getTotalSize() }}>
        {rows.getVirtualItems().map((row) => (
          <p
            key={row.key}
            ref={rows.measureElement}
            data-index={row.index}
            role="listitem"
            className="absolute left-0 top-0 w-full break-all text-body text-danger"
            style={{ transform: `translateY(${String(row.start)}px)` }}
          >
            {losses[row.index]}
          </p>
        ))}
      </div>
    </div>
  );
}
