import mermaid from 'mermaid';

export type ColorScheme = 'light' | 'dark';

let mermaidScheme: ColorScheme | null = null;

// Mermaid's configuration is global, so the theme is set before each render
// from the app's current canvas; its dark theme draws light ink that vanishes
// on a light canvas.
function applyMermaidScheme(scheme: ColorScheme): void {
  if (mermaidScheme !== scheme) {
    mermaid.initialize({
      startOnLoad: false,
      // Mermaid otherwise leaves an error drawing at the end of the page.
      suppressErrorRendering: true,
      // Agents write these diagrams, so a link in one must not run script.
      securityLevel: 'strict',
      theme: scheme === 'dark' ? 'dark' : 'neutral',
      themeVariables: {
        fontFamily: 'ui-sans-serif, system-ui, sans-serif',
        fontSize: '13px',
      },
    });
    mermaidScheme = scheme;
  }
}

// Models frequently emit flowchart syntax mermaid rejects (unquoted special
// characters in subgraph titles, and `[/text]` which mermaid reads as a
// parallelogram shape). Quote these so common flowcharts render instead of
// falling back to a raw code block.
function sanitizeMermaid(src: string): string {
  return src
    .split('\n')
    .map((line) => {
      const sg = /^(\s*subgraph\s+)(.+?)\s*$/i.exec(line);
      if (sg) {
        const title = sg[2].trim();
        const alreadySafe = title.startsWith('"') || /^[\w-]+(\[.*\]|\(.*\))?$/.test(title);
        if (!alreadySafe && /[/()\-:&.,]/.test(title)) {
          return `${sg[1]}"${title.replace(/"/g, '')}"`;
        }
        return line;
      }
      // [/register] -> ["/register"] (but keep real parallelograms [/text/]).
      return line.replace(/\[\/([^/\]\n]+)\]/g, '["/$1"]');
    })
    .join('\n');
}

export async function drawMermaid(id: string, source: string, scheme: ColorScheme) {
  applyMermaidScheme(scheme);
  const { svg } = await mermaid
    .render(id, source)
    .catch(() => mermaid.render(`${id}-s`, sanitizeMermaid(source)))
    .catch(() => ({ svg: null }));
  return svg;
}
