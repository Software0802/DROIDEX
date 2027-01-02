import { useEffect, useState } from 'react';
import type { ComputerRemoteHostLinkView } from '../../../packages/remote/src/computer';
import { desktopApi } from '../../lib/desktop';
import { remoteWorkspaceKey, type RemoteWorkspaceSection } from './remoteSessions';

export function useRemoteProjects(
  hosts: Partial<Record<string, ComputerRemoteHostLinkView>>,
): RemoteWorkspaceSection[] {
  const [projects, setProjects] = useState<RemoteWorkspaceSection[]>([]);
  const connected = Object.values(hosts).filter(
    (host): host is ComputerRemoteHostLinkView => host?.status === 'connected',
  );
  const signature = JSON.stringify(
    connected.map(({ hostPin, hostName }) => [hostPin, hostName]).sort(),
  );
  useEffect(() => {
    let active = true;
    const api = desktopApi();
    const selected: [string, string][] = JSON.parse(signature);
    if (!api || selected.length === 0) {
      setProjects([]);
      return;
    }
    void Promise.all(
      selected.map(async ([hostPin, hostName]) => {
        try {
          const result = await api.listComputerRemoteProjects(hostPin);
          return result.projects.map(
            (project): RemoteWorkspaceSection => ({
              key: remoteWorkspaceKey(hostPin, project.path),
              hostPin,
              hostName,
              cwd: project.path,
              name: project.name,
              sessions: [],
            }),
          );
        } catch {
          return [];
        }
      }),
    ).then((groups) => {
      if (active) setProjects(groups.flat());
    });
    return () => {
      active = false;
    };
  }, [signature]);
  return projects;
}
