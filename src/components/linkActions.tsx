import {
  createContext,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import { useGitEnvironment } from '../hooks/useGitEnvironment';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import type { AppLink } from '../lib/appLinks';
import { openBrowser } from '../lib/commands';
import { authorizeFilesRoot, canonicalPath, isDesktop, isRemoteClient } from '../lib/desktop';
import { getGitEnvironment } from '../lib/git';
import { ipcErrorMessage } from '../lib/ipcError';
import { describeLink } from '../lib/linkPresentation';
import { resolveLocalHtmlLink } from '../lib/markdownFileLinks';
import { openExternal } from '../lib/onboarding';
import { comparablePath, isPathInside } from '../lib/pathComparison';
import { toast } from '../lib/toast';
import { Menu } from './ui/Menu';
import type { AnchorPoint } from './ui/usePopoverPosition';
import {
  gitHubRemoteRepoKey,
  parsePullRequestLink,
  resolvePullRequestPaneTarget,
} from '../features/pull-requests/lib/prLinkTarget';

export interface LocalHtmlLinkContext {
  projectId?: string;
  workspaceRoot?: string;
}

// What a link in a chat transcript can do beyond following itself. GitHub
// links open in the in-app browser by default — a pull request belongs next
// to the conversation about it — and right-click always offers both targets.
export interface LinkActions {
  // Whether a click stays in the app; any other link opens as the system does.
  opensInApp: (url: string) => boolean;
  // The default click target: a pull request link opens in the pane when it
  // names the chat's own repository, everything else in the in-app browser.
  openLink: (url: string) => void;
  openInAppBrowser: (url: string) => void;
  // The link element takes focus back when the menu closes.
  openMenu: (
    link: HTMLElement,
    point: AnchorPoint,
    url: string,
    localHtml?: LocalHtmlLinkContext,
  ) => void;
}

export const LinkActionsContext = createContext<LinkActions | null>(null);

// The active chat's GitHub repository as `owner/repo`, or null when its
// workspace has no GitHub remote. A bare `#826` in a message links to a pull
// request only when this is known.
export const ChatGitHubRepoContext = createContext<string | null>(null);

// Draws a link to something in DROIDEX, such as a job. Where nothing can open
// one, its words stay plain text.
export const AppLinkContext = createContext<ComponentType<{
  link: AppLink;
  children: ReactNode;
}> | null>(null);

const UNAUTHORIZED_LOCAL_HTML_MESSAGE =
  'This local HTML file is outside authorized project folders.';

function canOpenLocalHtml(target: string): boolean {
  return (
    isDesktop() &&
    !isRemoteClient() &&
    typeof window.droidex?.openLocalHtml === 'function' &&
    resolveLocalHtmlLink(target, undefined) !== null
  );
}

function canOpenExternally(target: string): boolean {
  return /^https?:\/\//i.test(target) || canOpenLocalHtml(target);
}

async function isTargetInsideWorkspace(workspaceRoot: string, filePath: string): Promise<boolean> {
  if (isPathInside(workspaceRoot, filePath)) return true;
  const canonicalRoot = await canonicalPath(workspaceRoot);
  if (canonicalRoot !== workspaceRoot && isPathInside(canonicalRoot, filePath)) return true;
  if (filePath.startsWith('~/') || filePath.startsWith('~\\')) {
    const canonicalTarget = await canonicalPath(filePath);
    return (
      isPathInside(workspaceRoot, canonicalTarget) || isPathInside(canonicalRoot, canonicalTarget)
    );
  }
  return false;
}

async function openLocalHtmlInBrowser(
  target: string,
  localHtml?: LocalHtmlLinkContext,
): Promise<void> {
  const opener = window.droidex?.openLocalHtml;
  if (!opener) throw new Error('Local HTML opening is only available in the desktop app.');
  if (localHtml?.projectId !== undefined) {
    await opener({ url: target, projectId: localHtml.projectId });
    return;
  }
  const workspaceRoot = localHtml?.workspaceRoot;
  const resolved =
    workspaceRoot !== undefined ? resolveLocalHtmlLink(target, workspaceRoot) : null;
  if (
    workspaceRoot === undefined ||
    resolved === null ||
    !(await isTargetInsideWorkspace(workspaceRoot, resolved.filePath))
  ) {
    throw new Error(UNAUTHORIZED_LOCAL_HTML_MESSAGE);
  }
  const accessToken = await authorizeFilesRoot(workspaceRoot);
  await opener({ url: target, accessToken });
}

function openExternalTarget(target: string, localHtml?: LocalHtmlLinkContext): void {
  const opening = canOpenLocalHtml(target)
    ? openLocalHtmlInBrowser(target, localHtml)
    : openExternal(target);
  void opening.catch((error: unknown) => {
    toast.error(ipcErrorMessage(error));
  });
}

// A link opens in the side-panel browser when it names something the app has
// a real view of: GitHub pull requests, issues, and commits. Everything else
// keeps the system browser.
function linkOpensInApp(href: string): boolean {
  if (!isDesktop()) return false;
  const description = describeLink(href);
  return description?.isGitHub === true && description.label != null;
}

export interface LinkMenuState {
  point: AnchorPoint;
  url: string;
  localHtml?: LocalHtmlLinkContext;
}

// The right-click menu for a link, opened at the pointer. It is the shared
// Menu, so arrows, type-ahead, Tab and Escape behave as everywhere else and
// focus returns to the link on close.
export function LinkMenu({
  menu,
  anchorRef,
  inApp,
  onOpenInApp,
  onOpenInPullRequestPane,
  onClose,
}: {
  menu: LinkMenuState | null;
  anchorRef: RefObject<HTMLElement | null>;
  inApp: boolean;
  onOpenInApp: (url: string) => void;
  // Given when the link names the pull request of the chat's own repository, so
  // the pane can show it; the menu offers that target next to the browser.
  onOpenInPullRequestPane?: (url: string) => void;
  onClose: () => void;
}) {
  const url = menu?.url ?? '';
  const opensExternally = canOpenExternally(url);
  return (
    <Menu
      open={menu !== null}
      onClose={onClose}
      anchorRef={anchorRef}
      anchorPoint={menu?.point}
      label="Link actions"
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      {onOpenInPullRequestPane ? (
        <Menu.Item
          onSelect={() => {
            onOpenInPullRequestPane(url);
          }}
        >
          Open in pull requests
        </Menu.Item>
      ) : null}
      {inApp ? (
        <Menu.Item
          onSelect={() => {
            onOpenInApp(url);
          }}
        >
          {parsePullRequestLink(url) ? 'Open in browser' : 'Open in app browser'}
        </Menu.Item>
      ) : null}
      {opensExternally ? (
        <Menu.Item
          onSelect={() => {
            openExternalTarget(url, menu?.localHtml);
          }}
        >
          Open in default browser
        </Menu.Item>
      ) : null}
      {onOpenInPullRequestPane !== undefined || inApp || opensExternally ? <Menu.Divider /> : null}
      <Menu.Item
        onSelect={() => {
          void navigator.clipboard.writeText(url);
        }}
      >
        Copy link
      </Menu.Item>
    </Menu>
  );
}
// One host for every markdown tree in the app: it owns the singleton menu
// and knows the active chat, so the in-app browser opens in the panel the
// user is already looking at.
export function LinkActionsProvider({ children }: { children: ReactNode }) {
  const dispatch = useStoreDispatch();
  const activeAppSessionId = useStoreSelector((state) => state.activeAppSessionId);
  const activeCwd = useStoreSelector((state) => {
    if (!state.activeAppSessionId) return null;
    const sessions: Partial<typeof state.sessions> = state.sessions;
    return sessions[state.activeAppSessionId]?.cwd ?? null;
  });
  // The session view subscribes this same poller for its own surfaces, so the
  // remote lookup a pull request link needs is already cached and fresh.
  const { env } = useGitEnvironment(activeCwd ?? '', 'worktree');
  const [menu, setMenu] = useState<LinkMenuState | null>(null);
  const menuAnchorRef = useRef<HTMLElement | null>(null);

  const openInAppBrowser = useCallback(
    (url: string) => {
      if (!activeAppSessionId || !isDesktop()) {
        void openExternal(url);
        return;
      }
      dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'browser', appSessionId: activeAppSessionId });
      openBrowser({ appSessionId: activeAppSessionId, url });
    },
    [dispatch, activeAppSessionId],
  );

  const openInPullRequestPane = useCallback(
    (url: string) => {
      if (!activeAppSessionId || !activeCwd || !isDesktop()) {
        openInAppBrowser(url);
        return;
      }
      // Captured so a remote read below lands on the chat that was clicked in.
      const appSessionId = activeAppSessionId;
      const cwd = activeCwd;
      const open = (remoteUrl: string | null) => {
        const target = resolvePullRequestPaneTarget(url, cwd, remoteUrl);
        if (!target) {
          openInAppBrowser(url);
          return;
        }
        // The id names the pull request, so a second click on the same link
        // reactivates the open tab instead of piling up duplicates.
        dispatch({
          type: 'OPEN_UTILITY_TOOL',
          tool: 'pull-request',
          appSessionId,
          tabId: `pr:${comparablePath(target.cwd)}:${String(target.number)}`,
          cwd: target.cwd,
          prNumber: target.number,
          label: `PR #${String(target.number)}`,
        });
      };
      if (env) {
        open(env.remoteUrl ?? null);
        return;
      }
      // Right after a chat switch the shared poller may not have answered yet;
      // read the remote once instead of sending the link to the browser.
      void getGitEnvironment(cwd).then((fresh) => {
        open(fresh.remoteUrl ?? null);
      });
    },
    [dispatch, activeAppSessionId, activeCwd, env, openInAppBrowser],
  );

  const openLink = useCallback(
    (url: string) => {
      if (parsePullRequestLink(url)) {
        openInPullRequestPane(url);
        return;
      }
      openInAppBrowser(url);
    },
    [openInPullRequestPane, openInAppBrowser],
  );

  const closeMenu = useCallback(() => {
    setMenu(null);
  }, []);

  const actions = useMemo<LinkActions>(
    () => ({
      opensInApp: linkOpensInApp,
      openLink,
      openInAppBrowser,
      openMenu: (link, point, url, localHtml) => {
        menuAnchorRef.current = link;
        setMenu(localHtml === undefined ? { point, url } : { point, url, localHtml });
      },
    }),
    [openLink, openInAppBrowser],
  );

  return (
    <LinkActionsContext.Provider value={actions}>
      <ChatGitHubRepoContext.Provider value={gitHubRemoteRepoKey(env?.remoteUrl)}>
        {children}
      </ChatGitHubRepoContext.Provider>
      <LinkMenu
        menu={menu}
        anchorRef={menuAnchorRef}
        inApp={menu ? linkOpensInApp(menu.url) : false}
        onOpenInApp={openInAppBrowser}
        onOpenInPullRequestPane={
          menu && resolvePullRequestPaneTarget(menu.url, activeCwd, env?.remoteUrl ?? null)
            ? openInPullRequestPane
            : undefined
        }
        onClose={closeMenu}
      />
    </LinkActionsContext.Provider>
  );
}

// Called from the markdown anchor renderer; returns whether the click was
// taken over, so plain web links keep their native behavior untouched.
export function interceptLinkClick(
  event: ReactMouseEvent<HTMLAnchorElement>,
  href: string,
  actions: LinkActions | null,
  localHtml?: LocalHtmlLinkContext,
): boolean {
  if (canOpenLocalHtml(href)) {
    event.preventDefault();
    openExternalTarget(href, localHtml);
    return true;
  }
  if (!actions?.opensInApp(href)) return false;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
  event.preventDefault();
  actions.openLink(href);
  return true;
}
