import { isRecord } from '@droidex/protocol';
import { isComposerDraftHydrationPending } from '../features/composer-drafts/composerDrafts';
import { saveDraftProvider } from '../features/providers/providerDraft';
import { saveFoundTasks } from '../features/suggestions/taskStorage';
import { draftTiles } from '../features/tabs/tabNavigation';
import { saveTabStrip } from '../features/tabs/tabStorage';
import { saveDefaultAutonomy } from '../lib/autonomy';
import { CHAT_METADATA_STORAGE_KEY, saveChatMetadata } from '../lib/chatMetadata';
import { writeSharedStorage } from '../lib/desktop';
import type { SharedStorageKey } from '../lib/desktopContract';
import { isEmbedded } from '../lib/embed';
import { saveToolActivity } from '../lib/toolActivity';
import { persistTheme } from './persistedThemePreferences';
import {
  saveCompactionModel,
  saveDefaultVoice,
  saveDiffView,
  saveHarnessModels,
  saveImagePasteQuality,
  saveKnownVoices,
  saveLiveEnterBehavior,
  saveNarrationMode,
  savePersistedUiState,
  saveReviewScope,
  saveSessionLastSeen,
  saveShortcutBindings,
  saveSideChatPlacement,
  saveWorkspaceCwds,
  WORKSPACES_STORAGE_KEY,
  type PersistedUiStateSource,
} from './persistedUiPreferences';
import type { AppState, StoreContextValue } from './useStore';

// Saved together as one record by savePersistedUiState.
const UI_STATE_FIELDS = [
  'activeAppSessionId',
  'rightPanelOpen',
  'utilityPanels',
  'sidebarCollapsed',
  'sidebarWidth',
  'sidebarProjectsCollapsed',
  'specMode',
  'browsers',
  'mainView',
  'activeProjectId',
  'prWorkspaceCwd',
  'prWorkspaceNumber',
  'prBacklogIds',
] as const satisfies readonly (keyof PersistedUiStateSource)[];

// Each persisted field and its saver, compared by reference after a commit.
const FIELD_SAVERS = [
  saver('theme', persistTheme),
  saver('chatMetadata', sharedSave(CHAT_METADATA_STORAGE_KEY, saveChatMetadata)),
  saver('sessionLastSeen', saveSessionLastSeen),
  saver('suggestedTasks', saveFoundTasks),
  saver('workspaceCwds', sharedSave(WORKSPACES_STORAGE_KEY, saveWorkspaceCwds)),
  saver('reviewScope', saveReviewScope),
  saver('diffView', saveDiffView),
  saver('sideChatDefaultPlacement', saveSideChatPlacement),
  saver('defaultVoice', saveDefaultVoice),
  saver('knownVoices', saveKnownVoices),
  saver('narrationMode', saveNarrationMode),
  saver('liveEnterBehavior', saveLiveEnterBehavior),
  saver('imagePasteQuality', saveImagePasteQuality),
  saver('shortcutBindings', saveShortcutBindings),
  saver('defaultAutonomy', saveDefaultAutonomy),
  saver('toolActivity', saveToolActivity),
  saver('draftProvider', saveDraftProvider),
  saver('harnessModels', saveHarnessModels),
  saver('compactionModel', saveCompactionModel),
  saveTabsOnChange,
];

function saver<Field extends keyof AppState>(field: Field, save: (value: AppState[Field]) => void) {
  return (previous: AppState, next: AppState) => {
    if (next[field] !== previous[field]) save(next[field]);
  };
}

// Relays a shared value to the other copies of the app (the laptop window and
// paired Remote browsers) when saving changed it. A value received from another
// copy is stored before it is dispatched, so it does not echo back.
function sharedSave<Value>(key: SharedStorageKey, save: (value: Value) => void) {
  return (value: Value) => {
    const before = storedValue(key);
    save(value);
    const after = storedValue(key);
    if (after !== null && after !== before) writeSharedStorage(key, after);
  };
}

function storedValue(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// Until hydration gives a departed draft its workspace, the saved tab is its
// only owner on restart. Commit the latest navigation when hydration finishes.
const savedPages = new WeakMap<
  AppState,
  Pick<AppState, 'mainView' | 'activeProjectId' | 'activeAppSessionId'>
>();

const withoutDraftStorage = new WeakSet<AppState>();

// A failed import leaves hydration pending for the life of the window.
// Only annotate existing disk records. The unhydrated store lacks their content.
function saveDraftScopes(state: AppState): boolean {
  try {
    const key = 'droid-composer-drafts';
    const raw = localStorage.getItem(key);
    if (!raw) return true;
    const saved: unknown = JSON.parse(raw);
    if (!isRecord(saved) || saved.version !== 1 || !isRecord(saved.drafts)) return false;
    let changed = false;
    for (const [id, draft] of Object.entries(saved.drafts)) {
      const scope = state.composerDrafts[id]?.scope;
      if (scope && id.startsWith('draft:') && isRecord(draft) && draft.scope !== scope) {
        draft.scope = scope;
        changed = true;
      }
    }
    if (changed) localStorage.setItem(key, JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

export function persistTabsWithoutDrafts({ getState, subscribe }: StoreContextValue) {
  const state = getState();
  withoutDraftStorage.add(state);
  if (savedPages.has(state) && saveDraftScopes(state)) {
    savedPages.delete(state);
    saveTabStrip(state);
    savePersistedUiState(state);
  }
  return subscribe(() => withoutDraftStorage.add(getState()));
}

// The active tab saves the live page, so navigating saves the strip too. An
// embedded copy of the app shows no tabs and must not overwrite the window's.
function saveTabsOnChange(previous: AppState, next: AppState) {
  if (isEmbedded()) return;
  const savedPage = savedPages.get(previous);
  if (
    savedPage ||
    next.tabStrip !== previous.tabStrip ||
    next.mainView !== previous.mainView ||
    next.activeProjectId !== previous.activeProjectId ||
    next.activeAppSessionId !== previous.activeAppSessionId ||
    next.draftChat !== previous.draftChat
  ) {
    if (
      isComposerDraftHydrationPending() &&
      (savedPage ||
        draftTiles(previous).some(({ id }) => next.composerDrafts[`draft:${id}`]?.scope)) &&
      (!withoutDraftStorage.has(next) || !saveDraftScopes(next))
    ) {
      const { mainView, activeProjectId, activeAppSessionId } = previous;
      savedPages.set(next, savedPage ?? { mainView, activeProjectId, activeAppSessionId });
      return;
    }
    saveTabStrip(next);
  }
}

// This saves changed fields after each commit. Drafts subscribe on boot once
// their storage is ready. Custom themes are saved by their handler before it dispatches
// (see persistCustomThemes), and compaction token limits by their reducer
// branches, because whether the user set a limit lives only in storage
// markers (see compactionSettings).
export function persistStoreChanges(previous: AppState, next: AppState): void {
  for (const save of FIELD_SAVERS) save(previous, next);
  const savedPage = savedPages.get(next);
  if (
    (!savedPage && savedPages.has(previous)) ||
    UI_STATE_FIELDS.some((field) => next[field] !== previous[field])
  ) {
    savePersistedUiState(savedPage ? { ...next, ...savedPage } : next);
  }
}
