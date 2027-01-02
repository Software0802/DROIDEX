import { useCallback, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotion, type DragControls } from 'framer-motion';
import {
  Ellipsis,
  Folder,
  FolderOpen,
  GripVertical,
  Minus,
  SquarePen,
  WifiOff,
} from '@droidex/icons';
import { Spinner } from './ui/Spinner';
import { Tooltip } from './ui/Tooltip';
import { Menu } from './ui/Menu';
import type { AnchorPoint } from './ui/usePopoverPosition';
import { TRANSITION } from '../lib/motion';
import { useLongPress } from '../hooks/useLongPress';

const MENU_WIDTH = 200;

function WorkspaceFolderIcon({ open, reorderable }: { open: boolean; reorderable: boolean }) {
  const reduceMotion = useReducedMotion();
  const transition = reduceMotion ? { duration: 0 } : TRANSITION.quick;
  return (
    <span
      className={`block size-icon-md shrink-0 transition-opacity duration-quick ${
        reorderable ? 'group-hover:opacity-0 group-focus-within:opacity-0' : ''
      }`}
    >
      <span className="relative block size-icon-md text-muted transition-colors group-hover:text-secondary">
        <motion.span
          className="absolute inset-0 flex items-center justify-center"
          initial={false}
          animate={{ opacity: open ? 0 : 1 }}
          transition={transition}
        >
          <Folder className="size-icon-md" />
        </motion.span>
        <motion.span
          className="absolute inset-0 flex items-center justify-center"
          initial={false}
          animate={{ opacity: open ? 1 : 0 }}
          transition={transition}
        >
          <FolderOpen className="size-icon-md" />
        </motion.span>
      </span>
    </span>
  );
}

export function SidebarWorkspaceRow({
  name,
  open,
  working = false,
  unread = false,
  sourceLabel,
  sourceOffline = false,
  sourceTooltip,
  readOnly = false,
  rowTestId,
  onToggle,
  onNewChat,
  onRemoteOpenProject,
  onRemoteNewChat,
  onRemove,
  dragControls,
  onMove,
  reorderHelpId,
  children,
}: {
  name: string;
  open: boolean;
  // Shown only while folded, for the chats the folder hides.
  working?: boolean;
  unread?: boolean;
  /** The computer the folder is on, named once folders from two are listed. */
  sourceLabel?: string;
  sourceOffline?: boolean;
  sourceTooltip?: string;
  /** Remote workspace rows are read-only on Mac: no local new-chat or remove actions. */
  readOnly?: boolean;
  rowTestId?: string;
  onToggle: () => void;
  onNewChat?: () => void;
  onRemoteOpenProject?: () => void;
  onRemoteNewChat?: () => void;
  onRemove?: () => void;
  dragControls?: DragControls;
  onMove?: (step: -1 | 1) => void;
  reorderHelpId?: string;
  children: ReactNode;
}) {
  const rowButtonRef = useRef<HTMLButtonElement>(null);
  const remoteMenuRef = useRef<HTMLButtonElement>(null);
  const [remoteMenuOpen, setRemoteMenuOpen] = useState(false);
  const [menuPoint, setMenuPoint] = useState<AnchorPoint | null>(null);
  const closeMenu = useCallback(() => {
    setMenuPoint(null);
  }, []);
  const reorderable = !readOnly && dragControls !== undefined && onMove !== undefined;
  const longPress = useLongPress((point) => {
    if (readOnly || !onRemove) return;
    setMenuPoint({ x: point.clientX, y: point.clientY });
  });

  return (
    <div data-testid={rowTestId} data-remote-host={sourceLabel}>
      <div className="group relative flex min-h-control-md items-center gap-2 px-3">
        <button
          ref={rowButtonRef}
          type="button"
          onClick={onToggle}
          {...(readOnly ? {} : longPress)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md text-left active:bg-raised-hover"
        >
          <WorkspaceFolderIcon open={open} reorderable={reorderable} />
          <Tooltip label={sourceTooltip ?? name} className="min-w-0 flex-1">
            <span
              className={`min-w-0 flex-1 truncate text-body text-primary${!open && unread ? ' font-semibold' : ''}`}
            >
              {!open && unread && <span className="sr-only">Unread: </span>}
              {name}
            </span>
          </Tooltip>
          {sourceLabel && (
            <span
              data-testid="remote-workspace-host"
              title={sourceOffline ? `${sourceLabel} · Offline` : sourceLabel}
              className="flex max-w-32 shrink-0 items-center gap-1 text-caption text-muted"
            >
              {sourceOffline && (
                <WifiOff className="size-icon-sm shrink-0 text-warning" aria-label="Offline" />
              )}
              <span className="truncate">{sourceLabel}</span>
            </span>
          )}
          {!open && working && (
            <Spinner
              className="size-icon-sm shrink-0 text-muted motion-safe:animate-spin-slow"
              aria-label="working"
            />
          )}
        </button>
        {reorderable && (
          <Tooltip
            label="Drag to reorder"
            className="pointer-events-none absolute left-1.5 top-1/2 z-10 -translate-y-1/2"
          >
            <button
              type="button"
              aria-label={`Move ${name} workspace`}
              aria-describedby={reorderHelpId}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                dragControls.start(event);
              }}
              onClick={(event) => {
                event.preventDefault();
              }}
              onKeyDown={(event) => {
                if (!event.altKey) return;
                let step: -1 | 1 | null = null;
                if (event.key === 'ArrowUp') step = -1;
                else if (event.key === 'ArrowDown') step = 1;
                if (step === null) return;
                event.preventDefault();
                event.stopPropagation();
                onMove(step);
              }}
              className="pointer-events-none flex size-control-sm touch-none cursor-grab items-center justify-center rounded-md text-primary opacity-0 transition-opacity duration-quick active:cursor-grabbing group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
            >
              <GripVertical className="size-icon-md" />
            </button>
          </Tooltip>
        )}
        {/* The same pen as New chat, so it never reads as Add workspace above it. */}
        {!readOnly && onNewChat && (
          <Tooltip label={`New chat in ${name}`}>
            <button
              type="button"
              onClick={onNewChat}
              aria-label={`New chat in ${name}`}
              className="touch-target -m-1.5 flex size-control-sm shrink-0 cursor-pointer items-center justify-center rounded-md text-muted transition-colors can-hover:text-muted/0 focus-visible:text-primary group-hover:text-muted hover:text-primary"
            >
              <SquarePen className="size-icon-md" />
            </button>
          </Tooltip>
        )}
        {readOnly && onRemoteOpenProject && onRemoteNewChat && (
          <Tooltip label={`${name} workspace actions`}>
            <button
              ref={remoteMenuRef}
              type="button"
              aria-label={`${name} workspace actions`}
              aria-haspopup="menu"
              aria-expanded={remoteMenuOpen}
              onClick={() => setRemoteMenuOpen(true)}
              className="flex size-control-sm shrink-0 items-center justify-center rounded-md text-muted hover:text-primary"
            >
              <Ellipsis className="size-icon-md" />
            </button>
          </Tooltip>
        )}
      </div>
      {children}
      {readOnly && onRemoteOpenProject && onRemoteNewChat && (
        <Menu
          open={remoteMenuOpen}
          onClose={() => setRemoteMenuOpen(false)}
          anchorRef={remoteMenuRef}
          label={`${name} workspace actions`}
          width={MENU_WIDTH}
        >
          <Menu.Item icon={FolderOpen} onSelect={onRemoteOpenProject}>
            Open project
          </Menu.Item>
          <Menu.Item icon={SquarePen} onSelect={onRemoteNewChat}>
            New chat here
          </Menu.Item>
        </Menu>
      )}
      {!readOnly && onRemove && (
        <Menu
          open={menuPoint !== null}
          onClose={closeMenu}
          anchorRef={rowButtonRef}
          {...(menuPoint ? { anchorPoint: menuPoint } : {})}
          label={`${name} workspace`}
          width={MENU_WIDTH}
          onContextMenu={(event) => {
            event.preventDefault();
          }}
        >
          <Menu.Item icon={Minus} onSelect={onRemove}>
            Remove workspace
          </Menu.Item>
        </Menu>
      )}
    </div>
  );
}
