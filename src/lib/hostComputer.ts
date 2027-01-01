// The computer DROIDEX runs on, for the words and features that differ by
// system. Keys are named for the keyboard in hand instead: see shortcuts.ts.

import { useSyncExternalStore } from 'react';
import { isRemoteClient } from './desktop';

type HostPlatform = 'darwin' | 'linux' | 'win32';

let reported: HostPlatform = 'darwin';
const listeners = new Set<() => void>();

/** What the computer's environment report says it runs. */
export function noteHostPlatform(platform: string): void {
  const next = platform === 'win32' || platform === 'linux' ? platform : 'darwin';
  if (next === reported) return;
  reported = next;
  for (const listener of listeners) listener();
}

// A window reads its own system. A paired browser's says nothing about the
// laptop, which reads as a Mac until it has reported.
export function hostPlatform(): HostPlatform {
  if (isRemoteClient()) return reported;
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  if (agent.includes('Windows')) return 'win32';
  return agent.includes('Linux') ? 'linux' : 'darwin';
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For what a paired browser may draw before the report is in. */
export function useHostPlatform(): HostPlatform {
  return useSyncExternalStore(subscribe, hostPlatform, hostPlatform);
}

/** Native app control, iOS simulation and the other macOS integrations. */
export const supportsMacFeatures = (platform = hostPlatform()) => platform === 'darwin';
export const usesManualAppUpdates = () => hostPlatform() === 'win32';

const HOST_LABELS = {
  darwin: { system: 'macOS', settings: 'macOS System Settings', keys: 'Keychain', files: 'Finder' },
  linux: { system: 'Ubuntu', settings: 'Ubuntu Settings', keys: 'system keyring', files: 'Files' },
  win32: {
    system: 'Windows',
    settings: 'Windows Settings',
    keys: 'Windows user account',
    files: 'File Explorer',
  },
};

/** "this Mac" or "this computer". */
export const hostNoun = () => (supportsMacFeatures() ? 'Mac' : 'computer');
export const systemName = () => HOST_LABELS[hostPlatform()].system;
export const systemSettingsName = () => HOST_LABELS[hostPlatform()].settings;
export const keyStoreName = () => HOST_LABELS[hostPlatform()].keys;
export const fileManagerName = () => HOST_LABELS[hostPlatform()].files;
