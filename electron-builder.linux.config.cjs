// The Ubuntu package of this fork's preview build: the macOS configuration with
// what differs on Linux. It is named DROIDEX Dev because upstream's trademark
// rules keep a fork from shipping as DROIDEX.
const process = require('node:process');
const base = require('./electron-builder.config.cjs');
const { version } = require('./package.json');

// The command, the package and the folder under /opt. No spaces: the sandbox
// profile and helper paths are built from it.
const NAME = 'droidex-dev';
const MAINTAINER = 'Software0802 <211437964+Software0802@users.noreply.github.com>';
const HOMEPAGE = 'https://github.com/Software0802/DROIDEX';
const MACOS_ONLY_RESOURCES = new Set(['agent-desktop/agent-desktop', 'simulator-engine']);
// The same package with one more entry file, which opens a debugging port for
// Playwright. It only ever passes between CI jobs.
const isWalkBuild = process.env.DROIDEX_LINUX_WALK === '1';

/** @type {import('electron-builder').Configuration} */
module.exports = {
  ...base,
  appId: 'app.software0802.droidex.dev',
  productName: NAME,
  forceCodeSigning: false,
  publish: null,
  extraMetadata: {
    ...base.extraMetadata,
    appName: 'DROIDEX Dev',
    desktopName: `${NAME}.desktop`,
    homepage: HOMEPAGE,
    // Each build installs over the previous one, which needs a higher version.
    ...(process.env.GITHUB_RUN_NUMBER && {
      version: `${version}-preview.${process.env.GITHUB_RUN_NUMBER}`,
    }),
    ...(isWalkBuild && { main: 'walk.cjs' }),
  },
  directories: { ...base.directories, output: isWalkBuild ? 'release/walk' : 'release' },
  files: [
    ...base.files,
    ...(isWalkBuild ? [{ from: 'tools/linux', to: '.', filter: ['walk.cjs'] }] : []),
  ],
  // Sparkle is the macOS updater.
  extraFiles: [],
  extraResources: base.extraResources.filter(({ to }) => !MACOS_ONLY_RESOURCES.has(to)),
  linux: {
    target: [{ target: 'deb', arch: ['x64'] }],
    executableName: NAME,
    category: 'Development',
    icon: 'electron/assets/icon.png',
    maintainer: MAINTAINER,
    synopsis: 'Fork preview of DROIDEX, a desktop workspace for coding agents',
    description:
      'Personal test build of a fork of DROIDEX (https://github.com/droidex-anas/DROIDEX). Not an official release.',
    desktop: { entry: { Name: 'DROIDEX Dev' } },
  },
  deb: {
    packageName: NAME,
    artifactName: `${isWalkBuild ? `${NAME}-walk-TEST-ONLY` : NAME}_\${version}_\${arch}.\${ext}`,
    // Naming any dependency replaces electron-builder's own list, so it is repeated.
    depends: [
      'libgtk-3-0',
      'libnotify4',
      'libnss3',
      'libxss1',
      'libxtst6',
      'xdg-utils',
      'libatspi2.0-0',
      'libuuid1',
      'libsecret-1-0',
      'libgbm1',
      'libasound2t64 | libasound2',
      // A fresh Ubuntu has neither, and agent installers and checkouts need them.
      'curl',
      // curl cannot fetch an installer over HTTPS without it.
      'ca-certificates',
      'git',
      'lsof',
      'procps',
      // gdbus, which says whether the top bar can show an icon.
      'libglib2.0-bin',
    ],
    recommends: ['gnome-keyring | kwallet6 | libkf5wallet-bin', 'bubblewrap'],
  },
};
