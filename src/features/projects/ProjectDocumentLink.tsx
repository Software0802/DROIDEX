import { useRef, useState, type ReactNode } from 'react';
import { Menu } from '../../components/ui/Menu';
import type { AnchorPoint } from '../../components/ui/usePopoverPosition';
import { useLongPress } from '../../hooks/useLongPress';
import { isDesktop, isRemoteClient } from '../../lib/desktop';
import { openFiles } from '../../lib/openedFiles';
import { isWorkspaceFilePath, pathFileName } from '../../lib/pathDisplay';
import { toast } from '../../lib/toast';

// A Project has no Review tab. Preview the document here without handing
// its path to a browser or the system's default application.
export function ProjectDocumentLink({
  path,
  cwd,
  children,
}: {
  path: string;
  cwd?: string;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [point, setPoint] = useState<AnchorPoint>();
  const press = useLongPress(({ clientX, clientY }) => setPoint({ x: clientX, y: clientY }));
  if (
    !cwd ||
    !isDesktop() ||
    isRemoteClient() ||
    !/^(?:\/(?![\\/])|[a-z]:[\\/])/i.test(path) ||
    path.split(/[\\/]/).includes('..') ||
    /\p{Cc}/u.test(path)
  ) {
    return children;
  }
  const open = () => {
    openFiles({
      kind: 'file',
      path,
      name: pathFileName(path),
      workspaceRoot: isWorkspaceFilePath(path, [cwd]) ? cwd : undefined,
    });
  };
  return (
    <>
      <button
        ref={anchor}
        type="button"
        title={path}
        className="text-left text-link underline decoration-transparent hover:decoration-current"
        onClick={open}
        {...press}
      >
        {children}
      </button>
      <Menu
        open={point !== undefined}
        anchorRef={anchor}
        anchorPoint={point}
        label="Link actions"
        onClose={() => setPoint(undefined)}
      >
        <Menu.Item onSelect={open}>Preview file</Menu.Item>
        <Menu.Divider />
        <Menu.Item
          onSelect={() => {
            void navigator.clipboard
              .writeText(path)
              .catch(() => toast.error('Could not copy the path.'));
          }}
        >
          Copy path
        </Menu.Item>
      </Menu>
    </>
  );
}
