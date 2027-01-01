import { accessSync, constants, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { checkPublicPush } from './check-public-push.mjs';

const [previous, hook, policyFile, ...args] = process.argv.slice(2);
let policy;
try {
  policy = JSON.parse(readFileSync(policyFile, 'utf8'));
} catch {
  process.stderr.write('Unable to verify Git identity or public baseline.\n');
  process.exit(1);
}
const input = hook === 'pre-push' ? readFileSync(0) : undefined;

let executable = false;
try {
  accessSync(previous, constants.X_OK);
  executable = true;
} catch {
  // Git also ignores missing and non-executable hooks.
}
if (executable) {
  const old = spawnSync(previous, args, {
    input,
    stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
  });
  if (old.status !== 0) process.exit(old.status ?? 1);
}

function git(args, input) {
  const result = spawnSync('git', args, {
    input,
    encoding: 'utf8',
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
  });
  if (result.status !== 0) throw new Error('Unable to verify push.');
  return result.stdout;
}

try {
  if (hook === 'prepare-commit-msg') {
    const trailer = `Signed-off-by: ${policy.name} <${policy.email}>`;
    const message = readFileSync(args[0], 'utf8');
    const signoffs = git(['interpret-trailers', '--parse'], message).split('\n');
    if (!signoffs.some((line) => line.toLowerCase() === trailer.toLowerCase()))
      git(['interpret-trailers', '--in-place', '--trailer', trailer, args[0]]);
  } else if (hook === 'pre-push') {
    const destination = args[1] ?? '';
    const match = destination.match(
      /^(?:https:\/\/(?:[^/@]+@)?github\.com(?::443)?\/|ssh:\/\/(?:git@)?(?:github\.com(?::22)?|ssh\.github\.com:443)\/|(?:git@)?github\.com:)([^/]+\/[^/]+?)(?:\.git)?\/?$/i,
    );
    if (match?.[1].toLowerCase() !== policy.repository.toLowerCase()) process.exit(0);
    const refs = git(['ls-remote', '--heads', destination]).trim().split('\n');
    const parsed = refs.map((line) => line.split('\t'));
    const baseline = parsed.find(([, ref]) => ref === policy.baseline)?.[0];
    if (!baseline || !/^[0-9a-f]{40,64}$/.test(baseline))
      throw new Error('Unable to verify push baseline.');
    git(['cat-file', '-e', `${baseline}^{commit}`]);
    const publicTips = parsed.flatMap(([sha]) => {
      if (!/^[0-9a-f]{40,64}$/.test(sha ?? '')) return [];
      const known = spawnSync('git', ['cat-file', '-e', `${sha}^{commit}`], {
        env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
      });
      return known.status === 0 ? [sha] : [];
    });
    const problems = checkPublicPush(input.toString('utf8'), baseline, policy, publicTips);
    if (problems.length) {
      process.stderr.write(`${problems.join('\n')}\n`);
      process.exit(1);
    }
  }
} catch {
  process.stderr.write('Unable to verify Git identity or public baseline.\n');
  process.exit(1);
}
