import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type Ref,
} from 'react';
import { Maximize } from '@droidex/icons';
import type { ColorScheme } from './drawMermaid';

import { useVisibleOnce } from '../hooks/useVisibleOnce';
import { svgImageAlternative, svgImageSrc } from '../lib/svgMarkup';
import { setRecent } from '../lib/recentValues';
import { appColorScheme } from '../lib/colorScheme';
import { CardHeader, CodeCard, CodeCopyButton } from './MarkdownCode';
import { Button } from './ui/Button';
import { cn } from './ui/cn';
import { ImageLightbox } from './media/ImageLightbox';

/* Renderers for the fenced languages that draw a diagram instead of code. */

function currentColorScheme(): ColorScheme {
  const canvas = getComputedStyle(document.documentElement).getPropertyValue('--bg');
  return appColorScheme(canvas.trim());
}

// applyTheme writes the palette onto the root element's style, so a change
// there is the moment a drawn diagram may need the other scheme.
function subscribeToThemeChanges(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style', 'class'],
  });
  return () => {
    observer.disconnect();
  };
}

let mermaidSeq = 0;

// The transcript unmounts rows out of sight, so a diagram drawn before is back
// in full on its first frame instead of being drawn and faded in again. Source
// that does not parse is null, and shows as code.
const drawnDiagrams = new Map<string, string | null>();

function diagramKey(code: string, scheme: ColorScheme): string {
  return `${scheme}\n${code}`;
}

function svgDataUrl(markup: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

// Mermaid serializes its SVG as HTML (a bare `<br>` inside labels), which is
// not valid XML, so an image of it would fail to load; parse it inertly and
// re-serialize as XML. Its root also caps its own width, which would keep it
// small in the full view.
function mermaidImageSrc(svg: string): string | null {
  const root = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
  if (!root) return null;
  root.style.removeProperty('max-width');
  return svgDataUrl(new XMLSerializer().serializeToString(root));
}

function DiagramCard({
  kind,
  source,
  viewLabel,
  imageSrc,
  hostRef,
  children,
}: {
  kind: string;
  source: string;
  viewLabel: string;
  // Built on demand: only an expanded diagram pays for its full-view image.
  imageSrc: (() => string | null) | null;
  hostRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const [expandedSrc, setExpandedSrc] = useState<string | null>(null);
  return (
    <div ref={hostRef} className="my-3 overflow-hidden rounded-lg bg-elevated/50">
      <CardHeader label={kind}>
        <Button
          variant="ghost"
          size="sm"
          icon={Maximize}
          onClick={() => {
            setExpandedSrc(imageSrc?.() ?? null);
          }}
          disabled={!imageSrc}
          aria-label={`Expand ${viewLabel}`}
        >
          Expand
        </Button>
        <CodeCopyButton text={source} />
      </CardHeader>
      <div className="flex min-h-24 items-center justify-center px-5 pb-5 pt-1">{children}</div>
      {expandedSrc && (
        <ImageLightbox
          src={expandedSrc}
          label={viewLabel}
          vector
          onClose={() => {
            setExpandedSrc(null);
          }}
        />
      )}
    </div>
  );
}

export const MermaidBlock = memo(function MermaidBlock({ code }: { code: string }) {
  const idRef = useRef(`mmd-${String(++mermaidSeq)}`);
  const hostRef = useRef<HTMLDivElement>(null);
  const visible = useVisibleOnce(hostRef);
  const scheme = useSyncExternalStore<ColorScheme>(
    subscribeToThemeChanges,
    currentColorScheme,
    // A static render draws no diagram, so its scheme is never used.
    () => 'dark',
  );
  // Tagged with its source: a changed fence keeps showing the last drawing while
  // the new one renders, but Expand must never open a diagram of other code.
  const [rendered, setRendered] = useState<{ code: string; svg: string | null } | null>(() => {
    const svg = drawnDiagrams.get(diagramKey(code, scheme));
    return svg === undefined ? null : { code, svg };
  });
  const [wasDrawn] = useState(rendered !== null);
  const storedKey = useRef('');

  useEffect(() => {
    if (!visible) return;
    const key = diagramKey(code, scheme);
    const drawn = drawnDiagrams.get(key);
    if (drawn !== undefined) {
      setRendered({ code, svg: drawn });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const raw = code.trim();
    const draw = async () => {
      const { drawMermaid } = await import('./drawMermaid');
      signal.throwIfAborted();
      const svg = await drawMermaid(idRef.current, raw, scheme);
      if (signal.aborted) return;
      // A fence still being written draws many versions; only its last is kept.
      if (key.startsWith(storedKey.current)) drawnDiagrams.delete(storedKey.current);
      storedKey.current = key;
      setRecent(drawnDiagrams, key, svg);
      setRendered({ code, svg });
    };
    draw().catch(() => {
      if (!signal.aborted) setRendered({ code, svg: null });
    });
    return () => {
      controller.abort();
    };
  }, [code, scheme, visible]);

  // The strict level drops the target that sends a link to the browser.
  useEffect(() => {
    for (const link of hostRef.current?.querySelectorAll('a') ?? [])
      link.setAttribute('target', '_blank');
  }, [rendered]);

  if (rendered?.svg === null) return <CodeCard code={code} className="language-mermaid" />;

  const currentSvg = rendered?.code === code ? rendered.svg : null;
  return (
    <DiagramCard
      kind="Mermaid"
      source={code}
      viewLabel="Mermaid diagram"
      imageSrc={currentSvg ? () => mermaidImageSrc(currentSvg) : null}
      hostRef={hostRef}
    >
      {rendered ? (
        <div
          className={cn(
            'flex w-full justify-center [&_svg]:h-auto [&_svg]:max-w-full',
            !wasDrawn && 'animate-fade-in',
          )}
          dangerouslySetInnerHTML={{ __html: rendered.svg }}
        />
      ) : (
        <span className="text-caption text-muted">Rendering diagram…</span>
      )}
    </DiagramCard>
  );
});

export function SvgCodeBlock({ content }: { content: string }) {
  const image = useMemo(
    () => ({ src: svgImageSrc(content), alt: svgImageAlternative(content) }),
    [content],
  );

  return (
    <DiagramCard kind="SVG" source={content} viewLabel={image.alt} imageSrc={() => image.src}>
      {/* Capped so a tall drawing stays a preview; Expand shows it whole. */}
      <img
        className="block max-h-96 w-full rounded-md object-contain"
        src={image.src}
        alt={image.alt}
      />
    </DiagramCard>
  );
}
