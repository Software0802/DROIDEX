import { Check } from '@droidex/icons';
import { PROJECT_HUES, PROJECT_ICONS, type ProjectMark } from '@droidex/protocol';
import { Radios } from '../../components/bots/BotLookPickers';
import { cn } from '../../components/ui/cn';
import { MARK_COLOURS, MARK_ICONS } from './ProjectMarkBadge';

/** A Project's icon and colour, each a row of choices the arrows move through. */
export function ProjectMarkPicker({
  value,
  onChange,
}: {
  value: ProjectMark;
  onChange: (mark: ProjectMark) => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Radios
        label="Icon"
        options={PROJECT_ICONS}
        value={value.icon}
        onPick={(icon) => {
          onChange({ ...value, icon });
        }}
        className="gap-1"
      >
        {(icon, picked) => {
          const Glyph = MARK_ICONS[icon];
          return (
            <span
              className={cn(
                'flex size-control-md items-center justify-center rounded-lg',
                picked ? 'bg-active text-primary' : 'text-muted group-hover:bg-elevated',
              )}
            >
              <Glyph className="size-icon-md" aria-hidden="true" />
            </span>
          );
        }}
      </Radios>
      <Radios
        label="Colour"
        options={PROJECT_HUES}
        value={value.hue}
        onPick={(hue) => {
          onChange({ ...value, hue });
        }}
        className="gap-2"
        round
      >
        {(hue, picked) => (
          <span
            className="flex size-control-sm items-center justify-center rounded-full"
            style={{ background: MARK_COLOURS[hue], color: 'var(--bg)' }}
          >
            {picked && <Check className="size-icon-sm" aria-hidden="true" />}
          </span>
        )}
      </Radios>
    </div>
  );
}
