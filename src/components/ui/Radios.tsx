import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from './cn';

function optionName(option: string | null): string {
  if (option === null) return 'None';
  const words = option.replace('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Options side by side, each picked by seeing it. */
export function Radios<T extends string | null>({
  label,
  options,
  value,
  onPick,
  className,
  round = false,
  named = false,
  children,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onPick: (option: T) => void;
  className: string;
  /** Each option is a circle. */
  round?: boolean;
  /** Each option shows its own name, so none is added over it. */
  named?: boolean;
  children: (option: T, picked: boolean) => ReactNode;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const picked = Math.max(0, options.indexOf(value));

  // A radio group: the arrows move the choice and the focus together.
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = (picked + step + options.length) % options.length;
    onPick(options[next]);
    buttons.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn('flex flex-wrap', className)}
      onKeyDown={onKeyDown}
    >
      {options.map((option, index) => (
        <button
          key={option ?? 'none'}
          ref={(button) => {
            buttons.current[index] = button;
          }}
          type="button"
          role="radio"
          aria-checked={index === picked}
          aria-label={named ? undefined : optionName(option)}
          title={named ? undefined : optionName(option)}
          tabIndex={index === picked ? 0 : -1}
          onClick={() => {
            onPick(option);
          }}
          className={cn(
            'group focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring',
            round ? 'rounded-full focus-visible:outline-offset-2' : 'rounded-lg',
          )}
        >
          {children(option, index === picked)}
        </button>
      ))}
    </div>
  );
}
