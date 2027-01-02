import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  CircleCheckFilled,
  Globe,
  Lock,
  Pencil,
  Plus,
  Trash,
} from '@droidex/icons';
import type { LibraryUserProfile, MemoryEntry, MemoryGroupTarget } from '@droidex/protocol';
import { MarkdownEditor } from '../../components/markdown/MarkdownEditor';
import { Dropdown } from '../../components/settingsKit';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import { Tooltip } from '../../components/ui/Tooltip';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { detectSystemTimeZone, supportedLibraryTimeZones } from './libraryFormat';
import {
  formatMemoryFullDate,
  formatMemoryUpdatedShort,
  type MemoryAreaGroup,
  type MemoryTopicGroup,
} from './memoryGrouping';
import { BackButton } from '../../components/ui/BackButton';
import { rowFill } from '../../components/ui/Row';

export type MemoryDetailSelection =
  | { kind: 'profile' }
  | { kind: 'preferences' }
  | { kind: 'topic'; key: string }
  | { kind: 'area'; key: string };

interface UnifiedMemoryDetailProps {
  selection: MemoryDetailSelection;
  profile: LibraryUserProfile;
  profileEntries: readonly MemoryEntry[];
  profileUpdatedAt: number;
  generalPreferenceEntries: readonly MemoryEntry[];
  preferencesUpdatedAt: number;
  topic: MemoryTopicGroup | null;
  area: MemoryAreaGroup | null;
  backLabel: string;
  busyId: string | null;
  onBack: () => void;
  onUpdateProfile: (patch: {
    preferredName?: string;
    howToAddress?: string;
    timezone?: string;
    roleTitle?: string;
    workingStyle?: string;
  }) => Promise<boolean>;
  onAddMemory: () => void;
  onEditMemory: (entry: MemoryEntry) => void;
  onToggleRetire: (entry: MemoryEntry) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
  onDeleteGroup: (target: MemoryGroupTarget, label: string) => Promise<boolean>;
}

export function UnifiedMemoryDetail({
  selection,
  profile,
  profileEntries,
  profileUpdatedAt,
  generalPreferenceEntries,
  preferencesUpdatedAt,
  topic,
  area,
  backLabel,
  busyId,
  onBack,
  onUpdateProfile,
  onAddMemory,
  onEditMemory,
  onToggleRetire,
  onDeleteMemory,
  onDeleteGroup,
}: UnifiedMemoryDetailProps) {
  const [confirmDeleteGroup, setConfirmDeleteGroup] = useState(false);
  const [deletingGroup, setDeletingGroup] = useState(false);
  const [armedDelete, setArmedDelete] = useState<{ selectionKey: string; id: string } | null>(null);
  const addRuleButtonRef = useRef<HTMLButtonElement | null>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);
  const editButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const deleteButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocusAfterDeleteRef = useRef<{
    deletedId: string;
    fallbackId: string | null;
    selectionKey: string;
    sawBusy: boolean;
  } | null>(null);

  const selectionKey =
    selection.kind === 'topic' || selection.kind === 'area'
      ? `${selection.kind}:${selection.key}`
      : selection.kind;

  const title =
    selection.kind === 'profile'
      ? 'Profile'
      : selection.kind === 'preferences'
        ? 'Preferences'
        : selection.kind === 'topic'
          ? (topic?.title ?? 'Topic')
          : (area?.title ?? 'Area');

  const updatedAt =
    selection.kind === 'profile'
      ? profileUpdatedAt
      : selection.kind === 'preferences'
        ? preferencesUpdatedAt
        : selection.kind === 'topic'
          ? (topic?.updatedAt ?? 0)
          : (area?.updatedAt ?? 0);

  const entries = useMemo(() => {
    if (selection.kind === 'profile') return profileEntries;
    if (selection.kind === 'preferences') return generalPreferenceEntries;
    if (selection.kind === 'topic') return topic?.entries ?? [];
    return area?.entries ?? [];
  }, [selection.kind, profileEntries, generalPreferenceEntries, topic, area]);

  const summary =
    selection.kind === 'topic'
      ? topic?.summary
      : selection.kind === 'area'
        ? area?.summary
        : undefined;

  const groupTarget: MemoryGroupTarget | null =
    selection.kind === 'topic' && topic
      ? { kind: 'topic', topicKey: topic.key }
      : selection.kind === 'area' && area
        ? {
            kind: 'area',
            scope: area.kind,
            workspaceKey: area.workspaceKey,
            workspaceLabel: area.workspaceLabel,
            projectId: area.projectId,
            projectTitle: area.projectTitle,
          }
        : null;

  const canDeleteGroup = groupTarget !== null && entries.length > 0;

  const activeArmedDeleteId =
    armedDelete !== null &&
    armedDelete.selectionKey === selectionKey &&
    entries.some((entry) => entry.id === armedDelete.id)
      ? armedDelete.id
      : null;

  useEffect(() => {
    setArmedDelete(null);
    pendingFocusAfterDeleteRef.current = null;
  }, [selectionKey]);

  useEffect(() => {
    const pending = pendingFocusAfterDeleteRef.current;
    if (!pending) return;
    if (pending.selectionKey !== selectionKey) {
      pendingFocusAfterDeleteRef.current = null;
      return;
    }
    if (!entries.some((entry) => entry.id === pending.deletedId)) {
      const target =
        (pending.fallbackId !== null
          ? editButtonRefs.current.get(pending.fallbackId)
          : undefined) ?? addRuleButtonRef.current;
      target?.focus();
      pendingFocusAfterDeleteRef.current = null;
      return;
    }
    if (busyId === pending.deletedId) {
      pending.sawBusy = true;
      return;
    }
    if (pending.sawBusy) {
      deleteButtonRefs.current.get(pending.deletedId)?.focus();
      pendingFocusAfterDeleteRef.current = null;
    }
  }, [entries, busyId, selectionKey]);

  const armDelete = (id: string) => {
    setConfirmDeleteGroup(false);
    flushSync(() => {
      setArmedDelete({ selectionKey, id });
    });
    cancelDeleteRef.current?.focus();
  };

  const cancelDelete = (restoreFocus: boolean) => {
    if (activeArmedDeleteId !== null && busyId === activeArmedDeleteId) return;
    const id = activeArmedDeleteId;
    flushSync(() => {
      setArmedDelete(null);
    });
    if (restoreFocus && id !== null) {
      deleteButtonRefs.current.get(id)?.focus();
    }
  };

  useEscapeLayer(activeArmedDeleteId !== null, () => {
    cancelDelete(true);
  });

  const handleConfirmDeleteMemory = async (id: string) => {
    const index = entries.findIndex((entry) => entry.id === id);
    const nextEntry = index >= 0 && index + 1 < entries.length ? entries[index + 1] : undefined;
    const prevEntry = index > 0 ? entries[index - 1] : undefined;
    const fallbackId = nextEntry?.id ?? prevEntry?.id ?? null;
    pendingFocusAfterDeleteRef.current = {
      deletedId: id,
      fallbackId,
      selectionKey,
      sawBusy: false,
    };
    try {
      await onDeleteMemory(id);
    } finally {
      setArmedDelete((current) =>
        current?.selectionKey === selectionKey && current.id === id ? null : current,
      );
    }
  };

  const handleConfirmDeleteGroup = async () => {
    if (!groupTarget) return;
    setDeletingGroup(true);
    try {
      if (!(await onDeleteGroup(groupTarget, title))) return;
      setConfirmDeleteGroup(false);
      onBack();
    } finally {
      setDeletingGroup(false);
    }
  };

  return (
    <div className="space-y-6">
      <BackButton to={backLabel} named onClick={onBack} />

      {/* Title + actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="text-heading text-primary">{title}</h2>
          <div className="text-caption text-muted">
            <span className="font-medium text-secondary">Last updated</span>{' '}
            <span className="tabular-nums">{formatMemoryFullDate(updatedAt)}</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Tooltip label="Add a new memory rule or fact" placement="bottom">
            <Button
              ref={addRuleButtonRef}
              variant="secondary"
              size="sm"
              icon={Plus}
              onClick={() => {
                setArmedDelete(null);
                onAddMemory();
              }}
            >
              Add rule
            </Button>
          </Tooltip>
          {canDeleteGroup && !confirmDeleteGroup && (
            <Tooltip label={`Delete all memories in ${title}`} placement="bottom">
              <Button
                variant="danger"
                size="sm"
                icon={Trash}
                onClick={() => {
                  setArmedDelete(null);
                  setConfirmDeleteGroup(true);
                }}
              >
                Delete
              </Button>
            </Tooltip>
          )}
          {canDeleteGroup && confirmDeleteGroup && (
            <div className="flex items-center gap-1.5 rounded-lg bg-danger-soft px-2.5 py-1">
              <span className="text-caption text-danger">Delete all memories?</span>
              <Button
                variant="ghost"
                size="sm"
                disabled={deletingGroup}
                onClick={() => {
                  setConfirmDeleteGroup(false);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                size="sm"
                loading={deletingGroup}
                onClick={() => {
                  void handleConfirmDeleteGroup();
                }}
              >
                Confirm
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Section-specific body */}
      {selection.kind === 'profile' && (
        <ProfileInlineEditor profile={profile} onSave={onUpdateProfile} />
      )}

      {selection.kind === 'preferences' && (
        <PreferencesInlineEditor profile={profile} onSave={onUpdateProfile} />
      )}

      {summary && (
        <section className="space-y-1.5">
          <h3 className="text-label text-muted">Summary</h3>
          <p className="text-pretty text-body text-secondary">{summary}</p>
        </section>
      )}

      {/* Details list */}
      <section className="space-y-2">
        <h3 className="text-label text-muted">
          {selection.kind === 'profile'
            ? 'Saved profile facts'
            : selection.kind === 'preferences'
              ? 'Standing preferences'
              : 'Details'}
        </h3>
        {entries.length === 0 ? (
          <p className="py-3 text-body text-muted">
            No saved entries here yet. Use Quick memory or + Add memory to save one anytime.
          </p>
        ) : (
          <div>
            {entries.map((entry) => (
              <MemoryDetailRow
                key={entry.id}
                entry={entry}
                busy={busyId === entry.id}
                confirmingDelete={activeArmedDeleteId === entry.id}
                cancelDeleteRef={activeArmedDeleteId === entry.id ? cancelDeleteRef : undefined}
                setEditButtonRef={(node) => {
                  if (node) editButtonRefs.current.set(entry.id, node);
                  else editButtonRefs.current.delete(entry.id);
                }}
                setDeleteButtonRef={(node) => {
                  if (node) deleteButtonRefs.current.set(entry.id, node);
                  else deleteButtonRefs.current.delete(entry.id);
                }}
                onEdit={() => {
                  setArmedDelete(null);
                  onEditMemory(entry);
                }}
                onToggleRetire={() => {
                  setArmedDelete(null);
                  void onToggleRetire(entry);
                }}
                onRequestDelete={() => {
                  armDelete(entry.id);
                }}
                onCancelDelete={() => {
                  cancelDelete(true);
                }}
                onConfirmDelete={() => {
                  void handleConfirmDeleteMemory(entry.id);
                }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function ProfileInlineEditor({
  profile,
  onSave,
}: {
  profile: LibraryUserProfile;
  onSave: (patch: {
    preferredName?: string;
    howToAddress?: string;
    timezone?: string;
    roleTitle?: string;
  }) => Promise<boolean>;
}) {
  const [preferredName, setPreferredName] = useState(profile.preferredName);
  const [howToAddress, setHowToAddress] = useState(profile.howToAddress);
  const [timezone, setTimezone] = useState(profile.timezone);
  const [roleTitle, setRoleTitle] = useState(profile.roleTitle);
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);

  const systemTimeZone = useMemo(() => detectSystemTimeZone(), []);
  const timeZoneOptions = useMemo(() => {
    const zones = supportedLibraryTimeZones();
    const list = zones.includes(timezone) || !timezone ? zones : [timezone, ...zones];
    return [
      { value: '', label: `Auto (${systemTimeZone})` },
      ...list.map((zone) => ({
        value: zone,
        label: zone.replaceAll('_', ' ').replaceAll('/', ' / '),
      })),
    ];
  }, [timezone, systemTimeZone]);

  const dirty =
    preferredName !== profile.preferredName ||
    howToAddress !== profile.howToAddress ||
    timezone !== profile.timezone ||
    roleTitle !== profile.roleTitle;

  const handleSave = async () => {
    setSaving(true);
    try {
      const next = {
        preferredName: preferredName.trim(),
        howToAddress: howToAddress.trim(),
        timezone: timezone.trim(),
        roleTitle: roleTitle.trim(),
      };
      if (!(await onSave(next))) return;
      setPreferredName(next.preferredName);
      setHowToAddress(next.howToAddress);
      setRoleTitle(next.roleTitle);
      setSavedFlag(true);
      globalThis.setTimeout(() => {
        setSavedFlag(false);
      }, 2_000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-4 rounded-xl bg-surface p-5 shadow-sm">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Preferred name" hint="Leave blank if you prefer agents not use your name.">
          <Input
            value={preferredName}
            onChange={(event) => {
              setPreferredName(event.target.value);
            }}
            placeholder="e.g. Anas"
            disabled={saving}
          />
        </Field>
        <Field label="How to address you" hint="Tone, pronouns, or name style.">
          <Input
            value={howToAddress}
            onChange={(event) => {
              setHowToAddress(event.target.value);
            }}
            placeholder="e.g. First name, direct and concise"
            disabled={saving}
          />
        </Field>
        <Field label="Timezone" hint="Helps agents format deadlines, schedules, and dates.">
          <div className="flex items-center gap-2">
            <Dropdown
              ariaLabel="Timezone"
              value={timezone}
              options={timeZoneOptions}
              triggerIcon={
                <Globe className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
              }
              width="w-full"
              onChange={setTimezone}
            />
            {timezone !== systemTimeZone && (
              <Tooltip label={`Use ${systemTimeZone}`} placement="top">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setTimezone(systemTimeZone);
                  }}
                >
                  Local
                </Button>
              </Tooltip>
            )}
          </div>
        </Field>
        <Field label="Role & focus" hint="Your primary craft or domain context.">
          <Input
            value={roleTitle}
            onChange={(event) => {
              setRoleTitle(event.target.value);
            }}
            placeholder="e.g. Principal engineer · desktop & AI tools"
            disabled={saving}
          />
        </Field>
      </div>
      <div className="flex items-center justify-between gap-3 pt-1">
        <span className="flex items-center gap-1.5 text-caption text-muted">
          <Lock className="size-icon-sm shrink-0" aria-hidden="true" />
          Only your name, address style, and timezone enter the automatic session header.
        </span>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setPreferredName(profile.preferredName);
                setHowToAddress(profile.howToAddress);
                setTimezone(profile.timezone);
                setRoleTitle(profile.roleTitle);
              }}
            >
              Reset
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            icon={savedFlag && !dirty ? CircleCheckFilled : undefined}
            loading={saving}
            disabled={saving || !dirty}
            onClick={() => {
              void handleSave();
            }}
          >
            {savedFlag && !dirty ? 'Saved' : 'Save profile'}
          </Button>
        </div>
      </div>
    </section>
  );
}

function PreferencesInlineEditor({
  profile,
  onSave,
}: {
  profile: LibraryUserProfile;
  onSave: (patch: { workingStyle?: string }) => Promise<boolean>;
}) {
  const [workingStyle, setWorkingStyle] = useState(profile.workingStyle);
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const dirty = workingStyle !== profile.workingStyle;

  const handleSave = async () => {
    setSaving(true);
    try {
      const next = workingStyle.trim();
      if (!(await onSave({ workingStyle: next }))) return;
      setWorkingStyle(next);
      setSavedFlag(true);
      globalThis.setTimeout(() => {
        setSavedFlag(false);
      }, 2_000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3 rounded-xl bg-surface p-5 shadow-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="text-label text-secondary">Working style & response notes</span>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button
              variant="ghost"
              size="sm"
              disabled={saving}
              onClick={() => {
                setWorkingStyle(profile.workingStyle);
              }}
            >
              Reset
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            icon={savedFlag && !dirty ? CircleCheckFilled : undefined}
            loading={saving}
            disabled={saving || !dirty}
            onClick={() => {
              void handleSave();
            }}
          >
            {savedFlag && !dirty ? 'Saved' : 'Save'}
          </Button>
        </div>
      </div>
      <MarkdownEditor
        label="Working style and response notes"
        value={workingStyle}
        onChange={setWorkingStyle}
        placeholder="e.g. Prefer small surgical diffs, skip boilerplate intros, explain trade-offs concisely…"
        variant="field"
        toolbar="compact"
        minHeightPx={112}
        maxHeightPx={240}
        maxChars={1200}
        disabled={saving}
        onSave={() => {
          if (dirty) void handleSave();
        }}
      />
    </section>
  );
}

function MemoryDetailRow({
  entry,
  busy,
  confirmingDelete,
  cancelDeleteRef,
  setEditButtonRef,
  setDeleteButtonRef,
  onEdit,
  onToggleRetire,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  entry: MemoryEntry;
  busy: boolean;
  confirmingDelete: boolean;
  cancelDeleteRef?: RefObject<HTMLButtonElement | null>;
  setEditButtonRef: (node: HTMLButtonElement | null) => void;
  setDeleteButtonRef: (node: HTMLButtonElement | null) => void;
  onEdit: () => void;
  onToggleRetire: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const retired = entry.status === 'retired';
  return (
    <div
      className={`group -mx-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-3 py-3 ${rowFill(confirmingDelete)} ${retired && !confirmingDelete ? 'opacity-60' : ''}`}
    >
      <div className="min-w-52 flex-1 space-y-1">
        <p className="whitespace-pre-wrap text-body text-primary">{entry.text}</p>
        {entry.whenCondition && (
          <p className="text-caption text-secondary">
            <span className="font-medium text-muted">When:</span> {entry.whenCondition}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-muted">
          {entry.personal && (
            <Badge tone="neutral" icon={Lock}>
              Personal
            </Badge>
          )}
          {retired && <Badge tone="warning">Retired</Badge>}
          {entry.topics.map((topic) => (
            <span key={topic} className="rounded-md bg-elevated px-1.5 py-0.5 text-caption">
              #{topic}
            </span>
          ))}
          {entry.sourceLabel && <span>{entry.sourceLabel}</span>}
          <span className="tabular-nums">{formatMemoryUpdatedShort(entry.updatedAt)}</span>
        </div>
      </div>
      {confirmingDelete ? (
        <div
          role="alertdialog"
          aria-label="Delete memory"
          className="flex max-w-full shrink-0 flex-wrap items-center justify-between gap-2 rounded-lg bg-danger-soft px-2.5 py-1"
        >
          <span className="text-caption text-danger">Delete permanently?</span>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              ref={cancelDeleteRef}
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={onCancelDelete}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={busy}
              disabled={busy}
              onClick={onConfirmDelete}
            >
              Delete memory
            </Button>
          </div>
        </div>
      ) : (
        <div className="can-hover:pointer-events-none flex shrink-0 items-center gap-3 can-hover:opacity-0 transition-opacity duration-150 ease-out group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
          <div className="flex items-center gap-1">
            <Tooltip label="Edit memory" placement="top">
              <Button
                ref={setEditButtonRef}
                variant="ghost"
                size="sm"
                icon={Pencil}
                aria-label="Edit memory"
                disabled={busy}
                onClick={onEdit}
              />
            </Tooltip>
            <Tooltip label={retired ? 'Reactivate memory' : 'Retire memory'} placement="top">
              <Button
                variant="ghost"
                size="sm"
                icon={retired ? ArchiveRestore : Archive}
                aria-label={retired ? 'Reactivate memory' : 'Retire memory'}
                disabled={busy}
                onClick={onToggleRetire}
              />
            </Tooltip>
          </div>
          <Tooltip label="Delete memory" placement="top">
            <Button
              ref={setDeleteButtonRef}
              variant="ghost"
              size="sm"
              icon={Trash}
              aria-label="Delete memory"
              disabled={busy}
              onClick={onRequestDelete}
            />
          </Tooltip>
        </div>
      )}
    </div>
  );
}
