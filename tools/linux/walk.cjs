// Entry of the walkthrough package only; it never reaches the delivered one.
// main.cjs refuses a debugging port in every packaged build, so this opens one
// after that check, for Playwright to drive the installed app.
const process = require('node:process');
const { app } = require('electron');

require('./electron/main.cjs');
app.commandLine.appendSwitch('remote-debugging-port', process.env.DROIDEX_WALK_PORT);
app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
