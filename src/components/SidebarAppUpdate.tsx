import { appUpdateLabel, type AppUpdate } from '../lib/appUpdate';
import type * as UpdateButtonModule from './AppUpdateButton';
import { cn } from './ui/cn';
import { Tooltip } from './ui/Tooltip';

// Chromium caches failed imports. Bundle the button with the row so Settings
// can still check for updates if the row fails to load.
const { AppUpdateButton } = import.meta.glob<typeof UpdateButtonModule>('./AppUpdateButton.tsx', {
  eager: true,
  query: '?sidebar',
})['./AppUpdateButton.tsx'];

/** A new release, from being offered to the restart, on its own line above the profile. */
export default function SidebarAppUpdate({ update }: { update: AppUpdate }) {
  const isWorking = ['downloading', 'preparing', 'restarting'].includes(update.status);
  const error = update.status === 'failed' ? update.error : '';
  return (
    <div className="row-open">
      <div>
        <div className="relative mb-2 flex h-control-md items-center gap-2 overflow-hidden rounded-md bg-elevated pl-3 pr-0.5">
          {/* Holds the button too, so focusing it also tells why an update failed. */}
          <Tooltip className="min-w-0 flex-1 items-center gap-2" label={error} disabled={!error}>
            <span
              role="status"
              className={cn(
                'min-w-0 flex-1 truncate text-body',
                isWorking ? 'shimmer-text' : 'text-primary',
              )}
            >
              {appUpdateLabel(update)}
              {error && <span className="sr-only">. {error}</span>}
            </span>
            <AppUpdateButton update={update} />
          </Tooltip>
          {update.status === 'downloading' && (
            <>
              <span className="pr-2.5 text-caption tabular-nums text-muted">{update.percent}%</span>
              <span
                role="progressbar"
                aria-label="Update download"
                aria-valuenow={update.percent}
                className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-update transition-transform duration-quick ease-out"
                style={{ transform: `scaleX(${String(update.percent / 100)})` }}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
