import { writeFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RoutingRationaleSection } from './src/features/projects/ProjectSettingsDialog.tsx';

const html = renderToStaticMarkup(
  createElement(RoutingRationaleSection, {
    project: { lead: { provider: 'codex', modelId: 'codex' }, tasks: [] } as never,
    detail: { value: undefined, error: null, loading: true, retry: () => {} },
    cleanup: { value: undefined, error: null, loading: true, retry: () => {} },
    open: true,
    onToggle: () => {},
  }),
);
writeFileSync(
  '.tmp-routing-preview.html',
  `<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/dist/assets/index-CBcdaiK6.css"></head><body class="bg-window text-primary"><main style="max-width:720px;margin:48px auto;padding:24px"><h1 class="text-heading text-primary">Project settings</h1><div class="rounded-xl bg-surface p-4">${html}</div></main><script>const theme = new URLSearchParams(location.search).get('theme'); if (theme) document.documentElement.dataset.theme = theme;</script></body></html>`,
);
