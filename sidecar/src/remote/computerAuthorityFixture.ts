import { registerComputerAuthority } from './computerAuthority.js';

let applied = false;
registerComputerAuthority(async (_command, result, authorize) => {
  authorize();
  if (applied) result('unavailable');
  else {
    applied = true;
    result('applied');
  }
}, process);
