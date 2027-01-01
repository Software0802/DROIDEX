const base = require('./electron-builder.config.cjs');
const { version } = require('./package.json');

const appId = 'app.software0802.droidex.dev';

/** @type {import('electron-builder').Configuration} */
module.exports = {
  ...base,
  appId,
  productName: 'DROIDEX Dev',
  forceCodeSigning: false,
  publish: null,
  extraMetadata: {
    appUserModelId: appId,
    homepage: 'https://github.com/Software0802/DROIDEX',
    ...(process.env.GITHUB_RUN_NUMBER && {
      version: `${version}-preview.${process.env.GITHUB_RUN_NUMBER}`,
    }),
  },
  files: [
    ...base.files,
    '!electron/dist/simulator-trace/**',
    '!node_modules/node-pty/prebuilds/darwin-*/**',
    '!node_modules/node-pty/prebuilds/linux-*/**',
    '!node_modules/node-pty/prebuilds/win32-arm64/**',
  ],
  extraFiles: [],
  extraResources: base.extraResources.filter(({ to }) => to.startsWith('sidecar/')),
  // node-pty and Canvas ship Node-API binaries for Windows in the npm lockfile.
  npmRebuild: false,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'electron/assets/icon.png',
    signExecutable: false,
  },
  nsis: {
    artifactName: 'DROIDEX-Dev-${version}-${arch}-Setup.${ext}',
    oneClick: true,
    perMachine: false,
    packElevateHelper: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    deleteAppDataOnUninstall: false,
    runAfterFinish: false,
  },
};
