import { useContext, useState } from 'react';
import { ChatText, CircleAlert } from '@droidex/icons';
import type { ProjectActivityEntry } from '../../components/chatFeed';
import { Collapse, FoldChevron } from '../../components/ui/Collapse';
import { RowObject, RowToggle, RowVerb } from '../../components/transcript/row';
import { Button } from '../../components/ui/Button';
import { LeadThread } from './leadConversation';

const TIME = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

function countLabel(count: number, word: string) {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

export function ProjectActivity({ entries }: { entries: ProjectActivityEntry[] }) {
  const [open, setOpen] = useState(false);
  const thread = useContext(LeadThread);
  const reports = entries.filter(({ kind }) => kind === 'report').length;
  const failed = entries.length - reports;
  return (
    <div className="space-y-1">
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen(!open);
        }}
      >
        <ChatText aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
        <RowVerb>
          {reports ? countLabel(reports, 'worker report') : countLabel(failed, 'failed step')}
        </RowVerb>
        {reports > 0 && failed > 0 && <RowObject>· {countLabel(failed, 'failed step')}</RowObject>}
        <FoldChevron open={open} />
      </RowToggle>
      <Collapse open={open}>
        <ol
          aria-label="Worker activity"
          // eslint-disable-next-line design-policy/design-tokens -- Project-chat activity: joins the events in one exchange.
          className="ml-5 space-y-3 border-l border-divider pb-1 pl-3 pt-1"
        >
          {entries.map(({ id, kind, title, body, ts, workerId }) => {
            const Mark = kind === 'report' ? ChatText : CircleAlert;
            return (
              <li key={id} className="group">
                <div className="flex min-w-0 items-baseline gap-2">
                  <Mark
                    aria-hidden="true"
                    className="size-icon-sm shrink-0 self-center text-muted"
                  />
                  <span className="min-w-0 flex-1 break-words text-body-strong text-secondary">
                    {title}
                  </span>
                  {thread && workerId && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="-my-1 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 phone:opacity-100"
                      onClick={() => {
                        thread.openWorker(workerId);
                      }}
                    >
                      Open worker
                    </Button>
                  )}
                  <time
                    dateTime={new Date(ts).toISOString()}
                    className="shrink-0 text-caption tabular-nums text-muted"
                  >
                    {TIME.format(ts)}
                  </time>
                </div>
                {body && (
                  <p className="ml-5 mt-0.5 whitespace-pre-wrap break-words text-body text-muted">
                    {body}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
      </Collapse>
    </div>
  );
}
