import type { Automation } from '@droidex/protocol';

export interface AutomationLookup {
  isRunSession: (appSessionId: string) => Promise<boolean>;
  botIdOfRunSession?: (appSessionId: string) => Promise<string | undefined>;
  all: () => Promise<Automation[]>;
}

let lookup: AutomationLookup | null = null;

export function configureAutomationLookup(next: AutomationLookup): void {
  lookup = next;
}

export async function isUnattendedAutomationSession(
  appSessionId: string | undefined,
): Promise<boolean> {
  if (!appSessionId || !lookup) return false;
  try {
    return await lookup.isRunSession(appSessionId);
  } catch {
    // If automation state cannot be loaded, do not grant mutation permissions
    // or attach automation tools to a session whose origin is unknown.
    return true;
  }
}

export async function automationBotIdForSession(
  appSessionId: string | undefined,
): Promise<string | undefined> {
  if (!appSessionId || !lookup?.botIdOfRunSession) return undefined;
  try {
    return await lookup.botIdOfRunSession(appSessionId);
  } catch {
    return undefined;
  }
}

/** None while automations are not loaded, which is until the first one is made. */
export const knownAutomations = async (): Promise<Automation[]> => (await lookup?.all()) ?? [];
