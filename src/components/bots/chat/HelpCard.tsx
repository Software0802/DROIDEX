import { useBotClient } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { attempt } from './act';
import type { HelpMessage } from './thread';

const STATES: Record<HelpMessage['state'], string> = {
  waiting: 'Waiting for the answer',
  answered: 'Answered',
  failed: 'No answer',
  cancelled: 'Cancelled',
};

/** A question one bot put to another, as both of their chats show it. */
export function HelpCard({ message }: { message: HelpMessage }) {
  const bot = useBotClient();
  const { id, direction, name, question, state, answer } = message;
  return (
    <div className="p-3">
      <p className="text-caption text-muted">
        {direction === 'asked' ? `Asked ${name}` : `${name} asked`} · {STATES[state]}
      </p>
      <p className="whitespace-pre-wrap break-words pt-1 text-body text-primary">{question}</p>
      {answer !== undefined && (
        <p className="whitespace-pre-wrap break-words pt-2 text-body text-secondary">{answer}</p>
      )}
      {state === 'waiting' && (
        <div className="flex justify-end pt-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void attempt(bot.cancelHelp(id));
            }}
          >
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}
