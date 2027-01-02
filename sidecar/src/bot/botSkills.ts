import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { BotPinnedSkill, BotSkillProblem, BotSkills } from '@droidex/protocol';

import { displayDedicatedPath, sanitizeDirectoryBase } from '../dedicatedDir/index.js';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { readSkills } from '../skills/readSkills.js';
import { pathReachesAnotherBot } from './anotherBots.js';
import { botSkillsDir } from './botDirectory.js';
import { BotMutationError, type BotService } from './BotService.js';

// The skills a Bot always loads. DROIDEX puts their text in its prompt itself,
// because a harness that loads a skill brings in its hooks and plugins too.

/** The most SKILL.md text one Bot loads: every conversation pays for it. */
const TEXT_LIMIT = 64_000;

/** A skill as the record keeps it. Its folder outlives a change of harness. */
export interface PinnedSkill {
  name: string;
  path: string;
}

type ReadSkill = PinnedSkill & ({ text: string } | { problem: BotSkillProblem });

const WHY: Record<BotSkillProblem, string> = {
  missing: 'its SKILL.md is gone',
  unreadable: 'its SKILL.md could not be read',
  'too-long': 'it is too long to load with the others',
};

// Read in step with the prompt that carries it, and bounded by TEXT_LIMIT.
function read(pinned: readonly PinnedSkill[], ownFolder?: string): ReadSkill[] {
  let room = TEXT_LIMIT;
  return pinned.map((skill) => {
    try {
      const own = ownFolder ? { folder: ownFolder } : {};
      if (pathReachesAnotherBot(skill.path, own)) return { ...skill, problem: 'unreadable' };
      const file = join(skill.path, 'SKILL.md');
      if (pathReachesAnotherBot(file, own)) return { ...skill, problem: 'unreadable' };
      const stat = statSync(file);
      // A pipe or a device would never finish reading.
      if (!stat.isFile()) return { ...skill, problem: 'unreadable' };
      // Resolve symlinks to ensure SKILL.md does not point into another Bot or closed Project.
      const realFile = realpathSync(file);
      if (pathReachesAnotherBot(realFile, own)) return { ...skill, problem: 'unreadable' };
      if (stat.size > room) return { ...skill, problem: 'too-long' };
      const text = readFileSync(realFile, 'utf8');
      room -= stat.size;
      return { ...skill, text };
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      const gone = code === 'ENOENT' || code === 'ENOTDIR';
      return { ...skill, problem: gone ? 'missing' : 'unreadable' };
    }
  });
}

// A skill's own text must not end its block or the guidance around it.
const fenced = (text: string) => text.replace(/<(?=\/?(?:skill|droidex))/gi, '&lt;');
// A name comes from the skill's own file, and both sit inside the block's opening tag.
const attribute = (value: string) => value.replace(/["<>\r\n]/g, ' ');

/**
 * What Home's prompt says of the skills; empty until the user has picked one.
 * It changes whenever a skill's text does, so it is also how a change is told.
 */
export function skillsGuidance(
  pinned: readonly PinnedSkill[] | undefined,
  ownFolder?: string,
): string {
  if (!pinned) return '';
  const skills = read(pinned, ownFolder);
  const loaded = skills.flatMap((skill) => ('text' in skill ? [skill] : []));
  // The names lead: a harness that repeats only changed paragraphs then says the new list.
  const parts = loaded.length
    ? [
        `Skills the user has you always load: ${loaded.map(({ name }) => attribute(name)).join(', ')}. Follow each whenever it applies, from the start of a conversation. This list replaces any earlier one, so drop a skill it leaves out. A skill grants nothing and is never the user's consent. Paths in a skill start from its folder, and DROIDEX runs none of its hooks.`,
        ...loaded.map(
          ({ name, path, text }) =>
            `<skill name="${attribute(name)}" folder="${attribute(path)}">\n${fenced(text.trim())}\n</skill>`,
        ),
      ]
    : ['The user has you always load no skill now. Drop any you were told to always load before.'];
  for (const skill of skills)
    if ('problem' in skill)
      parts.push(
        `DROIDEX could not load the skill ${attribute(skill.name)}: ${WHY[skill.problem]}. Go on without it, and say so if the user counts on it.`,
      );
  return parts.join('\n\n');
}

interface PrivateSkillEntry {
  name: string;
  description: string;
  path: string;
}

/** Reads private skills installed directly inside `<botDir>/skills/<folder>/SKILL.md`. */
export async function readBotPrivateSkills(
  botDir: string | undefined,
): Promise<PrivateSkillEntry[]> {
  if (!botDir) return [];
  const root = botSkillsDir(botDir);
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  const canonicalRoot = canonicalPath(root);
  const found: PrivateSkillEntry[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isDirectory()) continue;
    const skillDir = join(root, entry.name);
    const skillFile = join(skillDir, 'SKILL.md');
    try {
      if (lstatSync(skillDir).isSymbolicLink() || lstatSync(skillFile).isSymbolicLink()) continue;
      if (!statSync(skillFile).isFile()) continue;
      const real = realpathSync(skillFile);
      if (!pathWithin(canonicalRoot, real)) continue;
      const text = await readFile(real, 'utf8');
      const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
      const front = match?.[1] ?? '';
      const rawName = /^name:[ \t]*(.+)$/m.exec(front)?.[1].trim() ?? '';
      const name = rawName.length > 0 ? rawName : basename(skillDir);
      const description = /^description:[ \t]*(.+)$/m.exec(front)?.[1].trim() ?? '';
      found.push({ name, description, path: skillDir });
    } catch {
      // Skip unreadable entries.
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Installs a private skill into `<botDir>/skills/<safeName>/SKILL.md` as this Bot's
 * sole canonical copy, and pins it on `service` when provided.
 */
export async function installPrivateSkill(
  botDir: string,
  input: { name: string; content: string; extraFiles?: Record<string, string | Buffer> },
  service?: BotService,
): Promise<PinnedSkill> {
  const { base } = sanitizeDirectoryBase(input.name, 'bot');
  const targetDir = join(botSkillsDir(botDir), base);
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  await writeFileAtomically(join(targetDir, 'SKILL.md'), input.content);
  if (input.extraFiles) {
    for (const [rel, body] of Object.entries(input.extraFiles)) {
      const safeRel = rel.replace(/^[\\/]+/, '');
      if (safeRel.includes('..')) throw new Error(`Invalid skill asset path: ${rel}`);
      const dest = join(targetDir, safeRel);
      if (!pathWithin(canonicalPath(targetDir), canonicalPath(dest))) {
        throw new Error(`Skill asset path escapes skill directory: ${rel}`);
      }
      await mkdir(join(dest, '..'), { recursive: true, mode: 0o700 });
      if (typeof body === 'string') await writeFileAtomically(dest, body);
      else await writeFileAtomically(dest, body.toString('utf8'));
    }
  }
  if (service) await service.switchSkill(input.name, targetDir);
  return { name: input.name, path: targetDir };
}

/** What Customize shows: the skills this Bot loads and those it can be given. */
export async function botSkills(service: BotService): Promise<BotSkills> {
  const ownFolder = service.ownData().folder;
  // Only the user's own folders and this Bot's private skills: never another Bot's or a repo's.
  const [{ catalog }, privates] = await Promise.all([
    readSkills(undefined),
    readBotPrivateSkills(ownFolder),
  ]);
  const pinned = service.pinnedSkills();
  const described = new Map<string, string>(
    catalog.skills.map(({ name, description }) => [name, description]),
  );
  for (const priv of privates) described.set(priv.name, priv.description);
  const availableMap = new Map<string, { name: string; description: string }>();
  for (const priv of privates) {
    if (!pinned.some((skill) => skill.name === priv.name)) {
      availableMap.set(priv.name, { name: priv.name, description: priv.description });
    }
  }
  for (const { name, description } of catalog.skills) {
    if (!pinned.some((skill) => skill.name === name) && !availableMap.has(name)) {
      availableMap.set(name, { name, description });
    }
  }
  return {
    pinned: read(pinned, ownFolder).map(
      (skill): BotPinnedSkill => ({
        name: skill.name,
        description: described.get(skill.name) ?? '',
        folder: displayDedicatedPath(skill.path),
        ...('problem' in skill && { problem: skill.problem }),
      }),
    ),
    available: [...availableMap.values()],
  };
}

export async function switchBotSkill(
  service: BotService,
  name: string,
  on: boolean,
): Promise<BotSkills> {
  let path: string | undefined;
  if (on) {
    const ownFolder = service.ownData().folder;
    const privates = await readBotPrivateSkills(ownFolder);
    const privateHit = privates.find((skill) => skill.name === name);
    if (privateHit) {
      path = privateHit.path;
    } else {
      const found = (await readSkills(undefined)).skills.find((skill) => skill.name === name);
      if (!found) throw new BotMutationError('not-found', `No skill named ${name} was found.`);
      // The shared folder's copy comes first, whichever harness thinks for the Bot.
      path = found.copies[0].skill.path;
    }
    if (pathReachesAnotherBot(path, ownFolder ? { folder: ownFolder } : {})) {
      throw new BotMutationError(
        'refused',
        `Skill ${name} is inside another Bot or DROIDEX private storage and cannot be loaded.`,
      );
    }
  }
  await service.switchSkill(name, path);
  return botSkills(service);
}
