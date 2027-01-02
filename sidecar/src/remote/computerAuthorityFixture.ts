import { registerComputerAuthority } from './computerAuthority.js';

let applied = false;
registerComputerAuthority(async (command, remote) => {
  const cwd = '/synthetic';
  await remote.decide({ getLive: () => ({ summary: { cwd } }) }, () => {
    if (applied) return 'unavailable';
    applied = true;
    return 'applied';
  });
}, process);
