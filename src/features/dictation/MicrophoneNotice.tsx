import { Notice } from '../../components/ui/Notice';
import { hostNoun } from '../../lib/hostComputer';

export function MicrophoneNotice({
  reason,
  onOpenSettings,
  onDismiss,
}: {
  reason: 'denied' | 'restricted' | 'unavailable';
  onOpenSettings: () => void;
  onDismiss: () => void;
}) {
  if (reason === 'denied') {
    return (
      <Notice
        problem
        onDismiss={onDismiss}
        action={{ label: 'Open System Settings', onClick: onOpenSettings }}
      >
        Microphone access is off. In System Settings, open Privacy &amp; Security → Microphone and
        allow DROIDEX.
      </Notice>
    );
  }
  return (
    <Notice problem onDismiss={onDismiss}>
      {reason === 'restricted'
        ? `Microphone access is restricted by this ${hostNoun()}’s settings.`
        : 'No microphone is available. Connect one and try again.'}
    </Notice>
  );
}
