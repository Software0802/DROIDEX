import { ghPullRequests } from './projects/pullRequests.js';
import { landedPullRequest } from './projects/taskLanding.js';

const worker = {
  id: 'W293',
  state: 'done',
  started: true,
  branch: 'thread/project-6ae201b6-t114-w293',
  baseCommit: 'none',
};
console.log(
  await landedPullRequest(
    { cwd: process.cwd(), integrationBranch: 'integration/droiedx' } as never,
    { id: 'T114', state: 'working', workers: [worker] } as never,
    ghPullRequests(),
  ),
);
