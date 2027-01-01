// The computer DROIDEX runs on, for the words and features that differ by
// system. Keys are named for the keyboard in hand instead: see shortcuts.ts.

import { useSyncExternalStore } from 'react';
import { isRemoteClient } from './desktop';

let reported: string | undefined;
const listeners = new Set<() => void>();

/** What the computer's environment report says it runs. */
export function noteHostPlatform(platform: string): void {
  if (platform === reported) return;
  reported = platform;
  for (const listener of listeners) listener();
}

// A window reads its own system. A paired browser's says nothing about the
// laptop, which reads as a Mac until it has reported.
export function isLinuxHost(): boolean {
  if (isRemoteClient()) return reported === 'linux';
  return typeof navigator !== 'undefined' && navigator.userAgent.includes('Linux');
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For what a paired browser may draw before the report is in. */
export function useLinuxHost(): boolean {
  return useSyncExternalStore(subscribe, isLinuxHost, isLinuxHost);
}

/** "this Mac" or "this computer". */
export const hostNoun = () => (isLinuxHost() ? 'computer' : 'Mac');
export const systemName = () => (isLinuxHost() ? 'Ubuntu' : 'macOS');
export const keyStoreName = () => (isLinuxHost() ? 'system keyring' : 'Keychain');
