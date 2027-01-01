import { useState, useSyncExternalStore } from 'react';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch } from '../../hooks/useStore';
import { dictationApi } from './api';
import type { DictationField } from './fields';
import { MicrophoneNotice } from './MicrophoneNotice';
import { dismissNotice, getNotice, subscribeNotice } from './runtime';

export default function DictationNotice({ field }: { field: DictationField }) {
  const dispatch = useStoreDispatch();
  const notice = useSyncExternalStore(
    subscribeNotice,
    () => getNotice(field),
    () => undefined,
  );
  const [openFailed, setOpenFailed] = useState(false);
  if (!notice) return null;
  if (notice.kind === 'denied' || notice.kind === 'restricted' || notice.kind === 'unavailable') {
    return (
      <>
        <MicrophoneNotice
          reason={notice.kind}
          onOpenSettings={() => {
            void dictationApi()
              ?.openMicrophoneSettings()
              .catch(() => {
                setOpenFailed(true);
              });
          }}
          onDismiss={() => {
            setOpenFailed(false);
            dismissNotice(field);
          }}
        />
        {openFailed && (
          <p className="text-body text-muted">
            Open System Settings → Privacy &amp; Security → Microphone to allow DROIDEX.
          </p>
        )}
      </>
    );
  }
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center gap-2 px-3 text-caption text-muted"
    >
      <span>{notice.text}</span>
      {(notice.kind === 'model' || notice.kind === 'disabled') && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            dispatch({
              type: 'OPEN_SETTINGS',
              request: {
                tab: 'General',
                setting: notice.kind === 'model' ? 'Voice model' : 'Voice input',
              },
            });
          }}
        >
          Open Settings
        </Button>
      )}
      {notice.kind !== 'state' && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setOpenFailed(false);
            dismissNotice(field);
          }}
        >
          Close
        </Button>
      )}
    </div>
  );
}
