import { spawnSync } from 'node:child_process';
import process from 'node:process';

function git(args, input) {
  const result = spawnSync('git', args, {
    input,
    encoding: 'utf8',
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' },
  });
  if (result.status !== 0) throw new Error('Unable to verify push.');
  return result.stdout;
}

// The caller supplies a verified public baseline and the actual pre-push input.
export function checkPublicPush(input, baseline, identity, publicTips = []) {
  if (!/^[0-9a-f]{40,64}$/.test(baseline)) throw new Error('Unable to verify push baseline.');
  const positive = [];
  const negative = [baseline, ...publicTips];
  for (const line of input.split('\n').filter(Boolean)) {
    const fields = line.split(' ');
    if (fields.length !== 4 || !fields[0] || !fields[2]) throw new Error('Unable to verify push.');
    const [, local, , remote] = fields;
    if (!/^[0-9a-f]{40,64}$/.test(local) || !/^[0-9a-f]{40,64}$/.test(remote))
      throw new Error('Unable to verify push.');
    if (!/^0+$/.test(local)) positive.push(local);
    if (!/^0+$/.test(remote)) negative.push(remote);
  }
  if (!positive.length) return [];
  const revisions = [...positive, ...negative.map((sha) => `^${sha}`)].join('\n') + '\n';
  const commits = git(['rev-list', '--stdin'], revisions).trim().split('\n').filter(Boolean);
  const problems = [];
  for (const commit of commits) {
    const data = git(['show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', commit]);
    const [author, authorEmail, committer, committerEmail, message, ...extra] = data.split('\0');
    const fields = [];
    if (author !== identity.name || authorEmail !== identity.email) fields.push('author');
    if (committer !== identity.name || committerEmail !== identity.email) fields.push('committer');
    const trailers = git(['interpret-trailers', '--parse'], message);
    const signoff = `Signed-off-by: ${identity.name} <${identity.email}>`;
    const signoffs = trailers.split('\n').filter((line) => /^signed-off-by\s*:/i.test(line));
    if (
      extra.length ||
      !signoffs.length ||
      signoffs.some((line) => line.toLowerCase() !== signoff.toLowerCase())
    )
      fields.push('Signed-off-by');
    if (fields.length) problems.push(`${commit.slice(0, 12)} ${fields.join(', ')}`);
  }
  return problems;
}
