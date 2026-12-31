import { useId, useRef, useState } from 'react';
import { Megaphone } from '@droidex/icons';
import type { ProjectTold, ProjectView } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Popover } from '../../components/ui/Popover';
import { Tooltip } from '../../components/ui/Tooltip';
import { tellProject } from './projectCommands';
import { atWork } from './toldWorkers';

const HEARD: Record<ProjectTold['outcome'], string> = {
  sent: 'Sent',
  maybe: 'May have arrived, so it is not sent again',
  failed: 'Not received',
};

/** One message to everyone at work in the project, without going through the lead. */
export function TellWorkers({ project }: { project: ProjectView }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  // Kept while some were not reached, for the retry.
  const [told, setTold] = useState<ProjectTold[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One id per message, so the sidecar never gives a worker the same one twice.
  const messageId = useRef<string>(crypto.randomUUID());
  // State alone lets a second click in the same frame through.
  const inFlight = useRef(false);
  const count = atWork(project).length;
  const workers = count === 1 ? 'worker' : 'workers';
  const failed = told?.filter((entry) => entry.outcome === 'failed').length ?? 0;

  const reset = () => {
    messageId.current = crypto.randomUUID();
    setText('');
    setTold(null);
    setError(null);
  };
  const send = async () => {
    const words = text.trim();
    if (!words || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      const reached = await tellProject(project.id, messageId.current, words);
      if (reached.every((entry) => entry.outcome === 'sent')) {
        reset();
        setOpen(false);
      } else setTold(reached);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const label =
    count === 0 && !told && !sending ? 'No one is working right now' : 'Tell every worker';
  return (
    <>
      <Tooltip label={label}>
        <Button
          ref={anchorRef}
          variant="ghost"
          size="md"
          icon={Megaphone}
          aria-label="Tell every worker"
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={count === 0 && !told && !sending}
          onClick={() => {
            setOpen((value) => !value);
          }}
        />
      </Tooltip>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={anchorRef}
        label="Tell every worker"
        placement="bottom-end"
        width={320}
      >
        <div className="flex flex-col gap-3 p-3">
          <label htmlFor={fieldId} className="select-none text-label text-secondary">
            {told
              ? `Sent to ${String(told.length - failed)} of ${String(told.length)}`
              : `Tell the ${String(count)} running ${workers}`}
          </label>
          <textarea
            id={fieldId}
            autoFocus
            rows={3}
            value={text}
            readOnly={sending || told !== null}
            placeholder="Main is frozen until noon. Don’t rebase."
            onChange={(event) => {
              setText(event.target.value);
            }}
            className="w-full resize-none rounded-md bg-field px-3 py-2 text-body text-primary transition-colors duration-150 ease-out placeholder:text-muted hover:bg-active"
          />
          {told && (
            <ul role="status" className="flex max-h-40 flex-col gap-2 overflow-y-auto">
              {told.map((entry) => (
                <li key={entry.workerId} className="flex flex-col">
                  <span className="truncate text-body text-primary">{entry.title}</span>
                  <span
                    className={
                      entry.outcome === 'failed'
                        ? 'text-caption text-danger'
                        : 'text-caption text-muted'
                    }
                  >
                    {HEARD[entry.outcome]}
                    {entry.error ? `: ${entry.error}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {error && (
            <p role="alert" className="text-caption text-danger">
              {error}
            </p>
          )}
          <div className="flex items-center justify-end gap-2">
            {told ? (
              <>
                <Button variant="ghost" size="sm" disabled={sending} onClick={reset}>
                  New message
                </Button>
                {failed > 0 && (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={sending}
                    busy={sending}
                    onClick={() => void send()}
                  >
                    Retry {failed}
                  </Button>
                )}
              </>
            ) : (
              <>
                <p className="min-w-0 flex-1 text-caption text-muted">
                  They read it before their next step.
                </p>
                <Button
                  variant="primary"
                  size="sm"
                  loading={sending}
                  busy={sending}
                  disabled={!text.trim() || count === 0}
                  onClick={() => void send()}
                >
                  Send
                </Button>
              </>
            )}
          </div>
        </div>
      </Popover>
    </>
  );
}
