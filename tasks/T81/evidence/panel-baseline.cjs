const [,, nm, exe, url] = process.argv;
const { chromium } = require(nm + '/node_modules/playwright-core');
const now = Date.now();
const S = (o) => ({ appSessionId: 'x', provider: 'droid', providerSessionId: 'p', sessionPurpose: 'chat', interactionMode: 'auto', role: 'primary', title: 'Chat', goal: '', cwd: '', workspaceKind: 'none', autonomy: 'medium', phase: 'completed', features: [], tokensIn: 0, tokensOut: 0, contextTokens: 0, createdAt: now, updatedAt: now, ...o });
const project = (i, n) => ({ id: 'p' + i, name: 'Project ' + i, goal: 'Goal ' + i, cwd: '/repo' + i, folder: '/projects/p' + i, lead: { provider: 'droid', appSessionId: 'lead-' + i }, waiting: [], createdAt: 1, updatedAt: now,
  tasks: Array.from({ length: n }, (_, k) => { const state = k < n * 0.7 ? 'done' : k < n * 0.75 ? 'working' : 'planned'; return { id: 'T' + (k + 1), title: `Task ${k + 1} of project ${i}`, state, ...(state === 'done' ? { resolvedSummary: 'Checked and merged', resolvedAt: now - k * 1000 } : {}), workers: state === 'planned' ? [] : [{ id: 'W' + (k + 1), title: `Task ${k + 1}`, label: 'builder', harness: 'droid', appSessionId: `w-${i}-${k}`, state: state === 'done' ? 'done' : 'working', lastReport: 'Built it and ran the check', reportedAt: now - k * 1000 }] }; }) });
const projects = [project(0, 5), project(1, 200), project(2, 50), ...Array.from({ length: 7 }, (_, i) => project(i + 3, 20))];
const chat = (i) => Array.from({ length: 200 }, (_, k) => ({ id: `e${i}-${k}`, appSessionId: 'lead-' + i, ts: now - (200 - k) * 1000, timestamp: now, kind: 'text', role: k % 4 ? 'assistant' : 'user', text: `Line ${k} of lead ${i}. `.repeat(8) }));
(async () => {
  const browser = await chromium.launch({ executablePath: exe, headless: true });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  let send, seq = 0;
  await page.routeWebSocket((u) => u.searchParams.has('bridgeProtocol'), (socket) => {
    send = (event) => { seq++; socket.send(JSON.stringify({ type: 'events.batch', generation: 'perf', firstSeq: seq, lastSeq: seq, events: [{ seq, event }] })); };
    socket.onMessage((m) => { const c = JSON.parse(m);
      if (c.type === 'connect') send({ type: 'connection', status: 'connected' });
      else if (c.type === 'sessions.list') send({ type: 'sessions.list', sessions: projects.flatMap((p, i) => [S({ appSessionId: 'lead-' + i, projectTools: 'lead', title: p.name }), ...p.tasks.flatMap((t) => t.workers.map((w) => S({ appSessionId: w.appSessionId, projectTools: w.id, title: w.title, phase: w.state === 'done' ? 'completed' : 'running' })))]) });
      else if (c.type === 'projects.list') send({ type: 'projects.snapshot', projects });
      else if (c.type === 'project.plan.read') { const p = projects.find((x) => x.id === c.projectId); send({ type: 'project.plan.result', requestId: c.requestId, ok: true, plan: { goal: p.goal, tasks: p.tasks.map((t, order) => ({ id: t.id, title: t.title, owner: 'worker', harness: 'droid', order, doneWhen: 'Tests pass', assumptions: [] })) } }); }
      else if (c.type === 'session.loadHistory' && c.appSessionId.startsWith('lead-')) send({ type: 'session.history', appSessionId: c.appSessionId, transcripts: chat(c.appSessionId.slice(5)) });
    }); });
  await page.addInitScript(() => { window.__long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(e.duration))).observe({ entryTypes: ['longtask'] }); });
  await page.goto(url);
  const row = (i) => page.getByTestId('sidebar-project').filter({ hasText: new RegExp(`Project ${i}(?!\\d)`) }).first();
  await row(0).waitFor();
  // Click inside the page and stop the clock two frames after the panel lists that Project's tasks.
  const go = (i) => page.evaluate(async (i) => { const el = [...document.querySelectorAll('[data-testid="sidebar-project"]')].find((e) => new RegExp(`Project ${i}(?!\\d)`).test(e.textContent)); const t = performance.now(); (el.matches('button,a') ? el : el.querySelector('button,a') ?? el).click(); const frame = () => new Promise((r) => requestAnimationFrame(r)); while (!(document.querySelector('[data-testid="project-view"]')?.textContent ?? '').includes(`of project ${i}`)) { if (performance.now() - t > 8000) return -1; await frame(); } await frame(); await frame(); return performance.now() - t; }, i);
  const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(0); };
  console.log('first open of a Project (cold chunk):', (await go(0)).toFixed(0), 'ms');
  for (const [name, a, b] of [['20 tasks', 3, 4], ['200 tasks', 0, 1]]) { const t = []; await page.evaluate(() => { window.__long = []; }); for (let k = 0; k < 20; k++) { await go(a); t.push(await go(b)); } const long = await page.evaluate(() => window.__long); console.log(`switch to ${name}: p50 ${q(t, .5)} p95 ${q(t, .95)} ms, long tasks ${long.length}, longest ${Math.max(0, ...long).toFixed(0)} ms`); }
  const nodes = () => page.evaluate(() => document.querySelector('[data-testid="project-view"]').querySelectorAll('*').length);
  console.log('DOM nodes, 200 tasks, as opened:', await nodes());
  const more = page.getByRole('button', { name: /done|show|more|earlier/i }); console.log('fold controls:', (await more.allTextContents()).slice(0, 8));
  for (const b of await more.all()) if (/all|more|earlier|show/i.test(await b.textContent())) { await b.click().catch(() => {}); }
  await page.waitForTimeout(200); console.log('DOM nodes after opening folds:', await nodes());
  await page.evaluate(() => { window.__long = []; });
  for (let k = 0; k < 50; k++) { projects[1] = { ...projects[1], updatedAt: now + k, tasks: projects[1].tasks.map((t, j) => j === 142 ? { ...t, workers: [{ ...t.workers[0], lastReport: 'Step ' + k }] } : t) }; send({ type: 'projects.snapshot', projects }); await page.waitForTimeout(20); }
  const long = await page.evaluate(() => window.__long); console.log(`50 snapshots: long tasks ${long.length}, longest ${Math.max(0, ...long).toFixed(0)} ms; snapshot ${JSON.stringify(projects).length} bytes`);
  await page.screenshot({ path: '/private/tmp/t81-w261/shots/baseline.png' });
  console.log('errors:', errors.slice(0, 3)); await browser.close();
})();
