import { useEffect, useState } from 'react';
import { getGitEnvironment } from '../../lib/git';
import type { GitEnvironment } from '../../types/vcs';

export function useGitDraftEnvironment(cwd: string, observedBranch: string | null) {
  const [snapshot, setSnapshot] = useState<{
    cwd: string;
    observedBranch: string | null;
    env: GitEnvironment;
  } | null>(null);
  useEffect(() => {
    let active = true;
    void getGitEnvironment(cwd).then((env) => {
      if (active) setSnapshot({ cwd, observedBranch, env });
    });
    return () => {
      active = false;
    };
  }, [cwd, observedBranch]);
  return snapshot?.cwd === cwd && snapshot.observedBranch === observedBranch ? snapshot.env : null;
}
