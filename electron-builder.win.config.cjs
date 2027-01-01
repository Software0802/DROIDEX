const process = require('node:process');
const base = require('./electron-builder.config.cjs');
const { version } = require('./package.json');

const appId = 'app.software0802.droidex.dev';
const productName = 'DROIDEX Dev';
const variant = process.env.DROIDEX_WINDOWS_PACKAGE;
const isWalkBuild = variant === 'walk';
const isPreviousBuild = variant === 'previous';
const runNumber = process.env.GITHUB_RUN_NUMBER;

/** @type {import('electron-builder').Configuration} */
module.exports = {
  ...base,
  appId,
  productName,
  forceCodeSigning: false,
  publish: null,
  extraMetadata: {
    appUserModelId: appId,
    homepage: 'https://github.com/Software0802/DROIDEX',
    ...(runNumber && {
      version: `${version}-preview.${isPreviousBuild ? Number(runNumber) - 1 : runNumber}`,
    }),
    ...(isWalkBuild && { main: 'walk.cjs' }),
  },
  directories: {
    ...base.directories,
    output: isWalkBuild || isPreviousBuild ? `release/${variant}` : 'release',
  },
  files: [
    ...base.files,
    '!electron/dist/simulator-trace/**',
    '!node_modules/node-pty/prebuilds/darwin-*/**',
    '!node_modules/node-pty/prebuilds/linux-*/**',
    '!node_modules/node-pty/prebuilds/win32-arm64/**',
    // Debug symbols contain the dependency's build-machine paths.
    '!node_modules/node-pty/prebuilds/win32-x64/*.pdb',
    ...(isWalkBuild ? [{ from: 'tools/linux', to: '.', filter: ['walk.cjs'] }] : []),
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
    artifactName: `${isWalkBuild ? 'DROIDEX-Dev-TEST-ONLY' : 'DROIDEX-Dev'}-\${version}-\${arch}-Setup.\${ext}`,
    uninstallDisplayName: productName,
    oneClick: true,
    perMachine: false,
    packElevateHelper: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    deleteAppDataOnUninstall: false,
    runAfterFinish: false,
  },
};
