import { useRef, useState } from 'react';
import { Ellipsis, Pause, Pin, PinOff, Play, SlidersHorizontal, Trash } from '@droidex/icons';
import { useBot, useBotClient, useBotId } from '../../../features/bot/bot';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { Menu } from '../../ui/Menu';
import { useBotFace } from '../botFaces';
import { attempt } from '../chat/act';
import type { BotActions } from './actions';

export interface Placed {
  isFirst: boolean;
  pinned: boolean;
}

/** The … that shows on a Bot in the list while you point at it. */
export function BotMenu({
  isFirst,
  pinned,
  actions,
  className,
}: Placed & { actions: BotActions; className: string }) {
  const botId = useBotId();
  const client = useBotClient();
  const { name } = useBotFace();
  const paused = useBot((state) => state.snapshot?.paused);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <span
      className={cn(
        'absolute z-20 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 phone:opacity-100',
        open && 'opacity-100',
        className,
      )}
    >
      <Button
        ref={button}
        variant="ghost"
        size="sm"
        icon={Ellipsis}
        aria-label={`Options for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={button}
        label={`Options for ${name}`}
        placement="bottom-end"
      >
        <Menu.Item
          icon={pinned ? PinOff : Pin}
          onSelect={() => {
            actions.onTogglePin(botId, !pinned);
          }}
        >
          {pinned ? 'Unpin' : 'Pin to top'}
        </Menu.Item>
        <Menu.Item
          icon={SlidersHorizontal}
          onSelect={() => {
            actions.onSettings(botId);
          }}
        >
          Settings
        </Menu.Item>
        <Menu.Item
          icon={paused ? Play : Pause}
          disabled={paused === undefined}
          onSelect={() => {
            void attempt(paused ? client.resume() : client.pause());
          }}
        >
          {paused ? 'Resume its work' : 'Pause its work'}
        </Menu.Item>
        {/* The first Bot is DROIDEX's own, and stays. */}
        {!isFirst && (
          <>
            <Menu.Divider />
            <Menu.Item
              danger
              icon={Trash}
              onSelect={() => {
                actions.onRemove(botId);
              }}
            >
              Remove…
            </Menu.Item>
          </>
        )}
      </Menu>
    </span>
  );
}
