import { Notice } from '../../components/ui/Notice';
import { microphoneMessage, microphoneSettingsAction, type MicrophoneProblem } from './microphone';

export function MicrophoneNotice({
  reason,
  onOpenSettings,
  onDismiss,
}: {
  reason: MicrophoneProblem;
  onOpenSettings: () => void;
  onDismiss: () => void;
}) {
  const settings = reason === 'denied' ? microphoneSettingsAction() : undefined;
  return (
    <Notice
      problem
      onDismiss={onDismiss}
      action={settings && { label: settings.label, onClick: onOpenSettings }}
    >
      {microphoneMessage(reason)}
    </Notice>
  );
}
