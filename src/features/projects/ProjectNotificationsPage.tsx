import { useState } from 'react';
import type { ProjectNotify, ProjectView } from '@droidex/protocol';
import { PickedMark } from '../../components/ui/PickedMark';
import { Radios } from '../../components/ui/Radios';
import { setProjectPreference } from './projectCommands';

type Choice = ProjectNotify | 'all';

const CHOICES: Record<Choice, { label: string; does: string }> = {
  needs: { label: 'When it needs you', does: 'Questions, approvals and failures only' },
  done: { label: 'And when a task is done', does: 'Also each result the lead has checked' },
  all: { label: 'Every update', does: 'Everything the lead posts in the chat' },
  off: { label: 'Off', does: 'The sidebar still shows what waits on you' },
};
const ORDER = ['needs', 'done', 'all', 'off'] as const;

/** When this Project notifies the user, inside what their notification settings allow. */
export function ProjectNotificationsPage({ project }: { project: ProjectView }) {
  const [error, setError] = useState<string>();
  const pick = async (choice: Choice) => {
    setError(undefined);
    try {
      await setProjectPreference(project.id, {
        kind: 'notify',
        notify: choice === 'all' ? null : choice,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  return (
    <section aria-label="Notify me">
      <h3 className="text-body font-medium text-primary">Notify me</h3>
      <p className="pb-2 text-caption text-muted">
        For this project only. What you turned off in Settings, Notifications, stays off.
      </p>
      {error && (
        <p role="alert" className="pb-2 text-caption text-danger">
          {error}
        </p>
      )}
      <Radios<Choice>
        label="Notify me"
        className="-mx-3 flex-col"
        options={ORDER}
        named
        value={project.notify ?? 'all'}
        onPick={(choice) => void pick(choice)}
      >
        {(choice, picked) => (
          <span
            className={`flex items-center gap-3 rounded-lg px-3 py-2 text-left ${
              picked ? 'bg-elevated' : 'group-hover:bg-elevated'
            }`}
          >
            <span className="min-w-0 flex-1">
              <span className="block text-body text-primary">{CHOICES[choice].label}</span>
              <span className="block text-caption text-muted">{CHOICES[choice].does}</span>
            </span>
            {picked && <PickedMark />}
          </span>
        )}
      </Radios>
    </section>
  );
}
