import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
const P = '/private/tmp/t130-base/packages/protocol/';
const exp = JSON.parse(readFileSync(P + 'package.json', 'utf8')).exports ?? {};
export async function resolve(s, c, next) {
  if (s.startsWith('@droidex/protocol/')) {
    const e = exp['.' + s.slice('@droidex/protocol'.length)];
    const t = typeof e === 'string' ? e : (e?.source ?? e?.types ?? e?.default ?? e?.import);
    if (t) return { url: 'file://' + P + t.replace(/^\.\//, ''), shortCircuit: true };
  }
  if (s === '@droidex/protocol') return { url: 'file:///private/tmp/t130-base/packages/protocol/src/index.ts', shortCircuit: true };
  if (/^\.\.?\//.test(s) && c.parentURL?.startsWith('file:')) {
    const u = new URL(s.replace(/\.js$/, '.ts'), c.parentURL);
    if (existsSync(fileURLToPath(u))) return { url: u.href, shortCircuit: true };
    const v = new URL(s + '.ts', c.parentURL);
    if (existsSync(fileURLToPath(v))) return { url: v.href, shortCircuit: true };
  }
  if (!/^(node:|#|\.|\/|file:)/.test(s)) { try { return await next(s, { ...c, parentURL: 'file://' + process.env.T130_DEPS }); } catch {} }
  return next(s, c);
}
