import { canonicalPath } from '../filesystemPaths.js';
import type { BotLogin, ProjectView, ProviderKind } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { Visitor } from '../projects/projectAccess.js';
import type { ProjectRuntime } from '../projects/ProjectRuntime.js';
import { gateAsk, type ProjectService } from '../projects/ProjectService.js';
import type { BotToolHandler } from './botMcpServer.js';
import { isLoginEnabled } from './botRoles.js';
import { labelForLogin } from './botRouter.js';
import type { HomeToolContext } from './botTools.js';
import { FolderGrantError } from './childFolder.js';

// The user's Projects, for Home to read, start and steer. A Project's own lead
// plans it and runs its workers; Home talks to the lead, as the user can.

/** The Projects of this DROIDEX, once they are open. */
export interface OpenProjects {
  projects: ProjectService;
  runtime: ProjectRuntime;
}

interface LeadInput {
  harness: ProviderKind;
  model?: string;
}

interface ProjectStartInput {
  name: string;
  goal: string;
  folder: string;
  lead: LeadInput;
}

interface ProjectSendInput {
  projectId: string;
  text: string;
  waitingId?: string;
}

interface ProjectUpdateInput {
  projectId: string;
  name?: string;
  lead?: LeadInput;
  archived?: boolean;
}

export function projectToolHandlers(
  context: HomeToolContext,
  itemTurn: (requireRuntime?: () => void) => () => void,
): Record<string, BotToolHandler> {
  return {
    project_read: (input) => readProjects(context, input.projectId as string | undefined),
    project_start: (input, requireRuntime) =>
      startProject(context, input as unknown as ProjectStartInput, itemTurn(requireRuntime)),
    project_send: (input, requireRuntime) =>
      sendToProject(context, input as unknown as ProjectSendInput, itemTurn(requireRuntime)),
    project_update: (input, requireRuntime) =>
      updateProject(context, input as unknown as ProjectUpdateInput, itemTurn(requireRuntime)),
  };
}

function openProjects({ host, requireCurrent }: HomeToolContext): OpenProjects {
  requireCurrent();
  const open = host?.projects();
  if (!open) throw new Error('Projects are not open.');
  return open;
}

const visitorOf = ({ service }: HomeToolContext): Visitor => ({
  by: 'bot',
  botId: service.peek(({ botId }) => botId),
});

/** Asked again after every wait. A Project the user keeps from this Bot answers like one that is gone. */
function requireReach(context: HomeToolContext, projectId: string, needs: 'read' | 'message') {
  const reach = openProjects(context).projects.reach(projectId, visitorOf(context));
  if (reach === 'none') throw new Error('That Project no longer exists.');
  if (needs === 'message' && reach !== 'message')
    throw new Error(
      'The user lets you read this Project, not message or change it. Ask them to allow it in its settings, under Access.',
    );
}

async function readProjects(context: HomeToolContext, projectId: string | undefined) {
  const { projects } = openProjects(context);
  if (projectId === undefined) {
    const seen = projects
      .list()
      .filter(({ id }) => projects.reach(id, visitorOf(context)) !== 'none');
    return { projects: seen.map(summary) };
  }
  requireReach(context, projectId, 'read');
  // Who else may reach it is the user's to know.
  const project = { ...projects.read(projectId) };
  delete project.access;
  const lead = project.lead.appSessionId;
  const plan = await projects
    .plan(projectId)
    .catch((error: unknown) => `It could not be read: ${errMsg(error)}`);
  const leadSaid = lead === undefined ? '' : await context.host?.leadSaid(lead);
  requireReach(context, projectId, 'read');
  return { project: { ...project, waiting: waitsForUser(project) }, plan, leadSaid };
}

async function startProject(
  context: HomeToolContext,
  { name, goal, folder, lead }: ProjectStartInput,
  requireTurn: () => void,
) {
  requireTurn();
  const { projects } = openProjects(context);
  // Checked before the folder is opened to Bot, so a refusal leaves nothing changed.
  requireLogin(context, { provider: lead.harness });
  const cwd = await enterFolder(context, folder, requireTurn);
  const { id } = await projects.create(
    { name, goal, cwd, lead: chosenLead(context, lead) },
    requireTurn,
  );
  // A new Project is closed to the Bot that starts it too. This is the one place
  // to open it to that Bot instead, with `projects.setAccess`.
  // The goal is what starts the lead.
  await projects.queueWake(id, { kind: 'bot', text: goal });
  if (projects.reach(id, visitorOf(context)) === 'none') return { projectId: id, next: CLOSED };
  await context.news?.follow(id, `You started it: ${name}`);
  return { projectId: id, next: STARTED };
}

const STARTED =
  'Its lead plans it and starts the workers. You hear when it stops or asks, so do not poll it.';
const CLOSED =
  'Its lead plans it and starts the workers. A new Project is closed to you: you do not see it or hear of it until the user opens it to you in its settings, under Access. Tell them so.';

/** What Bot starts for the user works where its own agents may. */
export async function enterFolder(
  { children }: HomeToolContext,
  folder: string,
  requireTurn: () => void,
): Promise<string> {
  if (!children) throw new Error('Folders cannot be opened here.');
  const cwd = canonicalPath(folder);
  try {
    await children.enterFolder(cwd, requireTurn);
  } catch (error) {
    if (error instanceof FolderGrantError)
      throw new Error(`${error.message} Ask them to open it in DROIDEX first.`);
    throw error;
  }
  requireTurn();
  return cwd;
}

/** And on what the user lets Bot use. */
export function requireLogin({ service }: HomeToolContext, login: BotLogin): void {
  if (service.peek(({ delegation }) => isLoginEnabled(login, delegation))) return;
  throw new Error(
    `The user does not let you use ${labelForLogin(login, true)}. Choose another account, or ask them to turn it on for you.`,
  );
}

/** Which harnesses the workers of this lead take is the Project's. */
function chosenLead(context: HomeToolContext, { harness: provider, model }: LeadInput) {
  requireLogin(context, { provider });
  return { provider, ...(model !== undefined && { modelId: model }) };
}

/** Bot's words to the lead, or its answer to something the Project waits on. */
async function sendToProject(
  context: HomeToolContext,
  { projectId, text, waitingId }: ProjectSendInput,
  requireTurn: () => void,
) {
  requireTurn();
  requireReach(context, projectId, 'message');
  const { projects, runtime } = openProjects(context);
  const { waiting } = projects.leadRecord(projectId);
  const item = waiting.find(({ id }) => id === waitingId);
  if (waitingId === undefined)
    await projects.queueWake(projectId, { kind: 'bot', text }, () => {
      requireReach(context, projectId, 'message');
    });
  else if (!item) throw new Error('That is no longer waiting. Read the Project again.');
  else if (item.kind === 'gate')
    throw new Error('Only the user approves this, in the Project. Tell them it waits for them.');
  else if (item.kind === 'failure' && (item.choices || item.options.includes(text))) {
    await runtime.answerFailure(projectId, item.id, text, 'bot');
    if (item.options.includes(text)) runtime.recordAnswer(projectId, item.text, `${text} (Bot)`);
  } else await projects.answer(projectId, item.id, text, 'bot');
  await context.news?.follow(projectId, 'You messaged its lead.');
  return { projectId, delivery: waitingId === undefined ? 'sent' : 'answered' };
}

async function updateProject(
  context: HomeToolContext,
  { projectId, name, lead, archived }: ProjectUpdateInput,
  requireTurn: () => void,
) {
  const requireChange = () => {
    requireTurn();
    requireReach(context, projectId, 'message');
  };
  requireChange();
  const { projects, runtime } = openProjects(context);
  if (lead) requireLogin(context, { provider: lead.harness });
  if (name !== undefined) await projects.rename(projectId, name);
  requireChange();
  if (lead) await runtime.setLead(projectId, chosenLead(context, lead));
  requireChange();
  if (archived !== undefined) await runtime.archive(projectId, archived);
  requireChange();
  return { project: summary(projects.read(projectId)) };
}

/** What Home may answer with its id. The user's approvals it only hears of. */
const waitsForUser = ({ waiting }: ProjectView) =>
  waiting.map(({ id, kind, text, options }) =>
    kind === 'gate' ? { kind, text: gateAsk(text) } : { waitingId: id, kind, text, options },
  );

function summary(project: ProjectView) {
  const { id, name, goal, cwd, updatedAt, archivedAt } = project;
  const tasks: Partial<Record<ProjectView['tasks'][number]['state'], number>> = {};
  for (const { state } of project.tasks) tasks[state] = (tasks[state] ?? 0) + 1;
  return {
    projectId: id,
    name,
    goal,
    folder: cwd,
    tasks,
    waitsForUser: waitsForUser(project),
    updated: new Date(updatedAt).toISOString(),
    ...(archivedAt === undefined ? {} : { archived: true }),
  };
}
