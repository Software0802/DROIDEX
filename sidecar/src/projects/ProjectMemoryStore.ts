import { randomUUID } from 'node:crypto';
import {
  MEMORY_BUDGET,
  memoryBytes,
  memorySection,
  type ProjectMemoryDraft,
  type ProjectMemoryLayer,
} from '@droidex/protocol';
import type { LibraryService } from '../library/LibraryService.js';
import { parseTeam, setTeamSection, teamCleanupId } from './formats.js';
import { accessOf } from './projectAccess.js';
import { fileVersion, type ProjectFolder } from './projectFolder.js';
import { localTime } from './localTime.js';
import {
  checkMemoryTeam,
  memoryCleanupEntries,
  memoryCleanupJournal,
  memoryCleanupRevision,
  memoryLines,
  memoryTitle,
  planMemoryCleanup,
  projectMemoryProblems,
  projectMemoryUsage,
  readMemoryEntry,
  requireMemoryTeam,
  teamForAgent,
  writeMemoryEntry,
  type makeMemory,
} from './projectMemory.js';
import type { ProjectRecord, ProjectTidy } from './types.js';

const TIDY_HISTORY = 'notes/from-memory.md';
const INVALID_TEAM = 'Review TEAM.md in Project Memory before starting a session.';
type CleanupText = Pick<ProjectMemoryDraft, ProjectMemoryLayer>;

function privateDraft(draft: CleanupText, entries: { id: string }[]): ProjectMemoryDraft {
  return { ...draft, privateEntries: entries.map(({ id }) => id), discardEntries: [] };
}

export type ProjectMemoryLibrary = Partial<
  Pick<LibraryService, 'memory' | 'standingProjectMemory'>
>;

interface MemoryPort {
  change<T>(edit: () => Promise<T>): Promise<T>;
  record(id: string): ProjectRecord;
  leadRecord(id: string): Readonly<ProjectRecord>;
  replace(record: ProjectRecord, check?: () => void): Promise<ProjectRecord>;
  assertLeadStateConfirmed(id: string): void;
  library(): ProjectMemoryLibrary | undefined;
  now(): number;
}

export class ProjectMemoryStore {
  constructor(
    private readonly folder: ProjectFolder,
    private readonly port: MemoryPort,
  ) {}

  /** Caller already holds the Project mutation queue. */
  async writeTeam(
    projectId: string,
    content: string,
    baseVersion?: string,
    checkCurrent?: () => void,
  ) {
    const previous = (await this.folder.readIfPresent(projectId, 'TEAM.md'))?.content;
    if (teamCleanupId(content) !== teamCleanupId(previous ?? ''))
      throw new Error('Use the Memory cleanup controls to change the cleanup revision.');
    checkMemoryTeam(content, previous, this.libraryMemoryBudget(projectId));
    return this.folder.write(projectId, 'TEAM.md', content, baseVersion, checkCurrent);
  }

  commitTidy(
    projectId: string,
    input: {
      next: string;
      version: string;
      askedAt?: number;
      removed: ProjectTidy['removed'];
      moved: string[];
      strict?: boolean;
      expectedRecord?: Readonly<ProjectRecord>;
      tidy: ProjectTidy;
    },
    checkCurrent: () => void,
  ) {
    return this.port.change(async () => {
      checkCurrent();
      const record = this.port.leadRecord(projectId);
      const file = await this.folder.read(projectId, 'TEAM.md');
      if (
        file.version !== input.version ||
        input.askedAt !== record.tidy?.askedAt ||
        (input.expectedRecord && input.expectedRecord !== record)
      )
        throw new Error('Project memory changed. Open the tidy-up again.');
      const checkBudget = () => {
        const usage = checkMemoryTeam(
          input.next,
          file.content,
          this.libraryMemoryBudget(projectId),
          input.strict,
        );
        if (input.strict && usage.total > MEMORY_BUDGET.total)
          throw new Error('Global and Project memory exceed the combined budget.');
      };
      checkBudget();
      if (input.next === file.content) {
        await this.port.replace({ ...record, tidy: input.tidy }, checkCurrent);
        return;
      }
      const note = input.moved.length
        ? await this.folder.readIfPresent(projectId, TIDY_HISTORY)
        : undefined;
      await this.port.replace(
        { ...record, tidy: { ...record.tidy, removed: input.removed } },
        checkCurrent,
      );
      let savedTeam = false;
      let savedNote = false;
      try {
        if (input.strict) {
          await this.folder.write(projectId, 'TEAM.md', input.next, file.version, () => {
            checkCurrent();
            checkBudget();
          });
        } else await this.writeTeam(projectId, input.next, file.version, checkCurrent);
        savedTeam = true;
        if (input.moved.length) {
          const start = note?.content.trimEnd() ?? 'by Tidy, Project memory\n\n# Historical memory';
          const history = memorySection(`Moved on ${localTime(this.port.now())}`, input.moved);
          await this.folder.write(
            projectId,
            TIDY_HISTORY,
            `${start}\n\n${history}`,
            note?.version,
            checkCurrent,
          );
          savedNote = true;
        }
        await this.port.replace({ ...record, tidy: input.tidy }, checkCurrent);
      } catch (error) {
        if (savedTeam) await this.folder.restore(projectId, 'TEAM.md', file.content);
        if (savedNote) await this.folder.restore(projectId, TIDY_HISTORY, note?.content);
        await this.port.replace(record);
        throw error;
      }
    });
  }

  async expireLeadMemory(projectId: string, checkCurrent: () => void): Promise<void> {
    const record = this.port.leadRecord(projectId);
    const { content, version } = await this.folder.read(projectId, 'TEAM.md');
    checkCurrent();
    const entries = memoryLines(content);
    const tidy = record.tidy;
    const now = this.port.now();
    const day = 24 * 60 * 60 * 1000;
    const removedNow: NonNullable<ProjectTidy['removed']> = [];
    const normalize = (text: string) =>
      text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
    for (const [text, stored] of entries) {
      const details = readMemoryEntry(stored).details;
      if (
        !tidy?.team?.includes(text) ||
        !details ||
        details.authorship ||
        details.category === 'rule'
      )
        continue;
      if (details.lifetime !== '7-days' && details.lifetime !== '30-days') continue;
      const task = record.tasks.find(({ id }) => id === details.expiresWhenTaskDone);
      const expired =
        task?.state === 'done' ||
        now - (details.lastUsedAt ?? details.at) >= (details.lifetime === '7-days' ? 7 : 30) * day;
      const duplicate = [...entries.keys()].some(
        (other) => other !== text && normalize(other) === normalize(text),
      );
      if (expired || duplicate) {
        removedNow.push({ text, stored, at: now, reason: expired ? 'expired' : 'duplicate' });
        entries.delete(text);
      }
    }
    const next = removedNow.length
      ? setTeamSection(content, 'decisions', [...entries.values()])
      : content;
    const removed = [...(tidy?.removed ?? []), ...removedNow];
    await this.commitTidy(
      projectId,
      {
        next,
        version,
        askedAt: tidy?.askedAt,
        removed,
        strict: true,
        expectedRecord: record,
        moved: removedNow.map(
          ({ text, stored }) => readMemoryEntry(stored ?? text).details?.original ?? text,
        ),
        tidy: {
          ...tidy,
          lastAt: now,
          team: tidy?.team?.filter((text) => entries.has(text)),
          removed,
          ...(removedNow.length && {
            undo: { removed: removedNow.map(({ text }) => text), added: [] },
          }),
        },
      },
      checkCurrent,
    );
  }

  restoreTidy(projectId: string, text?: string) {
    return this.port.change(async () => {
      const record = this.port.leadRecord(projectId);
      const tidy = record.tidy;
      const undo = tidy?.undo;
      if (text === undefined && !undo) throw new Error('There is no tidy-up to undo.');
      const file = await this.folder.read(projectId, 'TEAM.md');
      const entries = memoryLines(file.content);
      const back = text === undefined ? (undo?.removed ?? []) : [text];
      const drop = text === undefined ? (undo?.added ?? []) : [];
      for (const line of drop) if (tidy?.team?.includes(line)) entries.delete(line);
      for (const line of back) {
        const stored = tidy?.removed?.find((entry) => entry.text === line);
        if (!entries.has(line) && stored) entries.set(line, stored.stored ?? line);
      }
      const next = setTeamSection(file.content, 'decisions', [...entries.values()]);
      const changed = next !== file.content;
      if (changed) {
        checkMemoryTeam(next, file.content, this.libraryMemoryBudget(projectId), false, back);
        await this.folder.write(projectId, 'TEAM.md', next, file.version);
      }
      const restored: ProjectTidy = {
        ...tidy,
        team: tidy?.team?.filter((line) => !back.includes(line) && !drop.includes(line)),
        removed: tidy?.removed?.filter((entry) => !back.includes(entry.text)),
      };
      delete restored.askedAt;
      if (text === undefined) delete restored.undo;
      try {
        await this.port.replace({ ...record, tidy: restored });
      } catch (error) {
        if (changed) await this.folder.restore(projectId, 'TEAM.md', file.content);
        throw error;
      }
    });
  }

  propose(
    projectId: string,
    layer: ProjectMemoryLayer,
    entry: ReturnType<typeof makeMemory>,
    replaces: string | undefined,
    checkCurrent: () => void,
  ) {
    return this.port.change(async () => {
      checkCurrent();
      const record = this.port.leadRecord(projectId);
      this.port.assertLeadStateConfirmed(projectId);
      if (record.memoryProposal)
        throw new Error('There is already a proposal in Project Memory awaiting the user.');
      const file = await this.folder.read(projectId, 'TEAM.md');
      const next = writeMemoryEntry(file.content, layer, entry, replaces);
      if (next === file.content) return { pending: false, version: file.version };
      checkMemoryTeam(next, file.content, this.libraryMemoryBudget(projectId));
      await this.port.replace(
        {
          ...record,
          memoryProposal: {
            id: randomUUID(),
            baseVersion: file.version,
            layer,
            ...entry,
            replaces,
          },
        },
        checkCurrent,
      );
      return {
        pending: true,
        next: 'The user can approve this proposal in Project Memory settings.',
      };
    });
  }

  answerProposal(projectId: string, id: string, approve: boolean) {
    return this.port.change(async () => {
      const record = this.port.leadRecord(projectId);
      const proposal = record.memoryProposal;
      if (proposal?.id !== id)
        throw new Error('The memory proposal changed. Reopen Project Memory.');
      const nextRecord = { ...record };
      delete nextRecord.memoryProposal;
      if (!approve) {
        await this.port.replace(nextRecord);
        return;
      }
      if ('draft' in proposal) throw new Error('Use Review cleanup to apply this proposal.');
      const file = await this.folder.read(projectId, 'TEAM.md');
      if (file.version !== proposal.baseVersion) {
        if ((requireMemoryTeam(file.content)[proposal.layer] ?? []).includes(proposal.stored)) {
          await this.port.replace(nextRecord);
          return;
        }
        throw new Error(
          'Project memory changed since this proposal. Ask the lead for an updated proposal.',
        );
      }
      const next = writeMemoryEntry(file.content, proposal.layer, proposal, proposal.replaces);
      checkMemoryTeam(next, file.content, this.libraryMemoryBudget(projectId));
      await this.folder.write(projectId, 'TEAM.md', next, file.version);
      try {
        await this.port.replace(nextRecord);
      } catch (error) {
        await this.folder.restore(projectId, 'TEAM.md', file.content);
        throw error;
      }
    });
  }

  proposeCleanup(
    projectId: string,
    baseVersion: string,
    draft: CleanupText,
    checkCurrent: () => void,
  ) {
    return this.port.change(async () => {
      checkCurrent();
      const record = this.port.leadRecord(projectId);
      this.port.assertLeadStateConfirmed(projectId);
      if (record.memoryProposal && !('draft' in record.memoryProposal))
        throw new Error('There is already a proposal in Project Memory awaiting the user.');
      const file = await this.folder.read(projectId, 'TEAM.md');
      if (file.version !== baseVersion)
        throw new Error(
          'Project memory changed. Read the current Project memory and update the draft.',
        );
      if (teamCleanupId(file.content)) throw new Error('Memory cleanup was already applied.');
      const entries = memoryCleanupEntries(file.content).map(({ entry }) => entry);
      const plan = planMemoryCleanup(
        file.content,
        privateDraft(draft, entries),
        this.libraryMemoryBudget(projectId),
        this.port.now(),
      );
      if (plan.problems.length) throw new Error(plan.problems.join('\n'));
      await this.port.replace(
        { ...record, memoryProposal: { id: randomUUID(), baseVersion, draft } },
        checkCurrent,
      );
      return {
        pending: true,
        next: 'The user can open Review cleanup in Project Settings → Memory to review and apply the draft.',
      };
    });
  }

  private libraryMemoryBudget(projectId: string) {
    const text = this.port.library()?.memory?.budgetText(projectId) ?? {
      global: '',
      projectLibrary: '',
    };
    return {
      global: memoryBytes(text.global),
      projectLibrary: memoryBytes(text.projectLibrary),
      libraryVersion: fileVersion(JSON.stringify(text)),
    };
  }

  private async memoryJournal(projectId: string, content: string) {
    const id = teamCleanupId(content);
    if (!id) return;
    const raw = await this.folder.readMemoryCleanup(projectId, id);
    if (!raw) throw new Error('The Project memory cleanup snapshot is missing.');
    return memoryCleanupJournal.parse(JSON.parse(raw));
  }

  private memoryState(record: ProjectRecord, content?: string) {
    const { id: projectId } = record;
    const library = this.libraryMemoryBudget(projectId);
    const usage = projectMemoryUsage(content, library);
    const global = accessOf(record).personalMemory
      ? (this.port.library()?.standingProjectMemory?.({ projectId, cwd: record.cwd }) ?? '')
      : '';
    const problems = projectMemoryProblems(usage);
    const invalid = content !== undefined && !parseTeam(content).ok;
    if (invalid) problems.push(INVALID_TEAM);
    if (global && usage.global > MEMORY_BUDGET.global)
      problems.push(
        'Global memory is over budget. Shorten it in Memory settings or turn off global sharing for this Project.',
      );
    return { library, usage, global, problems, invalid };
  }

  forStart(projectId: string) {
    return this.port.change(async () => {
      const record = this.port.leadRecord(projectId);
      const file = await this.folder.readIfPresent(projectId, 'TEAM.md');
      const { global, invalid, problems } = this.memoryState(record, file?.content);
      if (invalid) throw new Error(INVALID_TEAM);
      return { content: file?.content, global, overBudget: problems.length > 0 };
    });
  }

  forLeadContinuity(projectId: string) {
    return this.port.change(async () => {
      const record = this.port.leadRecord(projectId);
      const file = await this.folder.readIfPresent(projectId, 'TEAM.md');
      const { global, usage, problems } = this.memoryState(record, file?.content);
      const team = file && teamForAgent(file.content, true);
      const text = [team, global].filter(Boolean).join('\n\n');
      const fits = problems.length === 0 && usage.total <= MEMORY_BUDGET.total;
      return {
        text: fits ? text : 'Read the standing Project rules in read_team before acting.',
        fits,
      };
    });
  }

  state(projectId: string, draft?: ProjectMemoryDraft) {
    return this.port.change(async () => {
      const record = this.port.record(projectId);
      const file = await this.folder.readIfPresent(projectId, 'TEAM.md');
      const { usage, library, global, problems, invalid } = this.memoryState(record, file?.content);
      const journal = file && (await this.memoryJournal(projectId, file.content));
      const entries = file
        ? memoryCleanupEntries(journal?.before ?? file.content).map(({ entry }) => entry)
        : [];
      const proposal = record.memoryProposal;
      const cleanupProposal = proposal && 'draft' in proposal && !journal ? proposal : undefined;
      const proposedDraft =
        cleanupProposal && cleanupProposal.baseVersion === file?.version
          ? privateDraft(cleanupProposal.draft, entries)
          : undefined;
      const reviewed = draft ?? proposedDraft;
      const preview =
        file && reviewed && !journal
          ? planMemoryCleanup(file.content, reviewed, library, this.port.now())
          : undefined;
      return {
        file,
        usage,
        global,
        problems,
        invalid,
        preview,
        proposal:
          proposal && !('draft' in proposal)
            ? {
                id: proposal.id,
                baseVersion: proposal.baseVersion,
                layer: proposal.layer,
                text: proposal.text,
                replaces: proposal.replaces,
              }
            : undefined,
        cleanup: file && {
          version: file.version,
          libraryVersion: library.libraryVersion,
          entries,
          proposal: cleanupProposal && { id: cleanupProposal.id, draft: proposedDraft },
          appliedAt: journal?.at,
        },
      };
    });
  }

  cleanup(
    projectId: string,
    baseVersion: string,
    libraryVersion: string,
    draft: ProjectMemoryDraft,
    proposalId?: string,
  ) {
    return this.port.change(async () => {
      const record = this.port.leadRecord(projectId);
      const pending = record.memoryProposal;
      const proposal = pending && 'draft' in pending ? pending : undefined;
      const file = await this.folder.read(projectId, 'TEAM.md');
      if (teamCleanupId(file.content)) throw new Error('Memory cleanup was already applied.');
      if (
        proposalId !== undefined &&
        (proposal?.id !== proposalId || proposal.baseVersion !== baseVersion)
      )
        throw new Error('The cleanup proposal changed. Reopen Review cleanup.');
      const library = this.libraryMemoryBudget(projectId);
      if (file.version !== baseVersion || library.libraryVersion !== libraryVersion)
        throw new Error('Memory changed since the preview. Review the cleanup again.');
      const now = this.port.now();
      const plan = planMemoryCleanup(file.content, draft, library, now);
      if (plan.problems.length) throw new Error(plan.problems.join('\n'));
      const { id, next, journal } = memoryCleanupRevision(file.content, plan, now);
      await this.folder.putMemoryCleanup(projectId, id, JSON.stringify(journal));
      await this.folder.write(projectId, 'TEAM.md', next, baseVersion, () => {
        if (this.libraryMemoryBudget(projectId).libraryVersion !== libraryVersion)
          throw new Error('Library memory changed since the preview. Review the cleanup again.');
      });
      if (proposal) {
        const nextRecord = { ...record };
        delete nextRecord.memoryProposal;
        try {
          await this.port.replace(nextRecord);
        } catch (error) {
          await this.folder.restore(projectId, 'TEAM.md', file.content);
          throw error;
        }
      }
    });
  }

  undoCleanup(projectId: string, baseVersion: string) {
    return this.port.change(async () => {
      this.port.leadRecord(projectId);
      const file = await this.folder.read(projectId, 'TEAM.md');
      const journal = await this.memoryJournal(projectId, file.content);
      if (!journal) throw new Error('There is no memory cleanup to undo.');
      if (file.version !== baseVersion || file.version !== journal.afterVersion)
        throw new Error(
          'Project memory was edited after cleanup. The newer changes and historical originals are still available.',
        );
      // Undo restores the installed original, including any legacy over-budget entries.
      await this.folder.restore(projectId, 'TEAM.md', journal.before);
    });
  }

  async readForAgent(
    projectId: string,
    role: 'lead' | 'worker' | 'visitor',
    file: 'team' | 'decision' | 'history',
    name?: string,
  ) {
    this.port.record(projectId);
    const { content, version } = await this.port.change(() =>
      this.folder.read(projectId, 'TEAM.md'),
    );
    if (file === 'history') {
      const journal = role === 'visitor' ? undefined : await this.memoryJournal(projectId, content);
      const automatic =
        role === 'visitor' ? undefined : await this.folder.readIfPresent(projectId, TIDY_HISTORY);
      if (name === 'tidied' && automatic)
        return {
          path: TIDY_HISTORY,
          version: automatic.version,
          content: `Historical memory · for reference only\n\n${automatic.content}`,
        };
      if (!journal)
        return {
          path: 'Memory history',
          version,
          content:
            automatic && !name
              ? 'Historical memory · for reference only\n\n- tidied: Entries moved by automatic tidying'
              : 'No matching shared history.',
        };
      const heading = `Historical memory · ${new Date(journal.at).toISOString()} · for reference only`;
      const result = name
        ? journal.shared.find(({ id }) => id === name)?.text
        : [
            ...journal.shared.map(({ id, text }) => `- ${id}: ${memoryTitle(text)}`),
            ...(automatic ? ['- tidied: Entries moved by automatic tidying'] : []),
          ].join('\n');
      return {
        path: 'Memory history',
        version,
        content: `${heading}\n\n${result?.trim() ? result : 'No matching shared entry.'}`,
      };
    }
    if (file === 'team')
      return { path: 'TEAM.md', version, content: teamForAgent(content, role === 'lead') };
    const team = parseTeam(content);
    if (!team.ok) throw new Error('The user needs to review TEAM.md in Project Memory.');
    const matches = team.value.decisions
      .map(readMemoryEntry)
      .filter((entry) => memoryTitle(entry.text).toLowerCase() === name?.trim().toLowerCase());
    if (matches.length !== 1)
      throw new Error('Choose a unique feature decision title from read_team (file: team).');
    return { path: 'Feature decision', version, content: matches[0].text };
  }
}
