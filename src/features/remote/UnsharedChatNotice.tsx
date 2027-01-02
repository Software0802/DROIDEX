import { CircleInfo } from '@droidex/icons';
import type { AppState } from '../../hooks/useStore';

/** Says why the chat that was on screen here is gone. */
export default function UnsharedChatNotice({
  hostName,
  title,
}: NonNullable<AppState['unsharedChat']>) {
  return (
    <p
      role="status"
      className="mx-auto flex w-fit max-w-full items-start gap-2 rounded-md bg-surface px-3 py-2 text-body text-secondary"
    >
      <CircleInfo className="mt-0.5 size-icon-sm shrink-0 text-muted" aria-hidden="true" />
      {hostName} stopped sharing “{title}”.
    </p>
  );
}
