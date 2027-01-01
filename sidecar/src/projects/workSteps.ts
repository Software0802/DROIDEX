import type { WorkKind } from '@droidex/protocol';

/*
 * How a lead splits work, and what each kind of step is told. The text comes from
 * Infinitary v0.8.24 (src/core/personal/sequencesSkill.ts), Copyright (c) 2026
 * Infinitary Labs, Inc., MIT; see NOTICE. It is adapted to DROIDEX's tools and names.
 * Splitting stays guidance: nothing here runs steps.
 */

const PLAN_STEP = `A read-only step. Research the code and the field, then propose the plan you would build. Save it whole with library_add as a doc, and put its questions and pieces in your report's decisions and left.
Its questions are the decisions only the user can make: ones where they give something up whichever answer they choose. Each option says what a person gets with it that the other answers do not give, and what it costs. An answer that gets a person nothing your plan does not already give is not an option; when that leaves one answer, state it as a fact, and say in one line why you ruled the other out. A decision the code, the user's words or the project's rules settle is yours: make it and say so.
Number every question the user can answer now and put your own answer beside each; hold a question that hangs on another's answer for the next revision; where their words allow two readings, ask which one, with an example of each. List every assumption you made.
The plan gives the next step a checkable picture of done, names what stays untouched, and names what is out of scope.
Before the plan is final, record whether the build is one change or separate pieces, with one reason. Split only when each piece is an outcome of its own worth merging separately, a safe place to stop once its prerequisites are in, with its own checks and a benefit you can name (smaller review, isolated risk, parallel work, the user's control at a gate); never separate a change from its checks, never cut along files or layers, and never cut a bounded piece into smaller ones. Each piece gets a real title, outcome, checks and the pieces it truly needs; list order is not a dependency.`;

const ANSWER_STEP = `A read-only step. The first sentence of your report answers the question as asked. Separate fact from inference; the user's premise is not fact. "Not established" follows the answer, naming missing or conflicting evidence, never replacing it.`;

const STEP_LINES: Partial<Record<WorkKind, string>> = {
  plan: PLAN_STEP,
  retrieval: ANSWER_STEP,
  research: ANSWER_STEP,
  reproduce: `A read-only step. Reproduce it as reported, in a clean setup, and put the failing check in the report. Open your report with "reproduced: yes" or "reproduced: no". Separate what you established from what you inferred; a guess in the user's report is one candidate, not the answer.`,
  fix: `The smallest root-cause fix; it adds the failing check and makes it pass. Find the cause from what the running code shows, not from a hunch; hiding the failure behind a guard does not fix it. Use a test as the failing check when one is cheap and honest, otherwise the nearest real check, and show it in the report failing before the change and passing after, on the surface where the bug was reported. If a second attempt fails the same check, write down what both attempts assumed and question it before trying a third time.`,
};

/** Whether this kind of work leaves commits another task can build on. */
export const shipsChange = (kind: WorkKind | undefined) =>
  kind === 'implement' || kind === 'fix' || kind === 'chore';

/** What a worker's brief says about its kind of step. */
export const stepLine = (kind: WorkKind, basis: boolean) =>
  STEP_LINES[kind] ??
  (kind === 'implement' && basis ? 'The simplest change that meets the accepted plan.' : undefined);

export const SPLITTING_GUIDE = `How to split work:
- An ask that takes one step is that step alone: one task, one worker. One plain fix or change that touches no work already under way starts at once that way.
- An ask that takes more than one step gets a task per step. Each step is one kind (plan, retrieval, research, reproduce, implement, fix); start each later step when its turn comes. Validate inside implement/fix, never as its own step. An effect, not code, is an operation: declare operation. Code chores remain changes.
- Steps with no dependency on each other run in parallel; a step that builds on another waits for it (depends_on) and names it as its basis. List order is not a dependency.
- Skip the plan only when you can name one place the change touches, no rule, state transition, or meaning changes, and the result is checkable by looking. Declare why in skipped_plan_because.
- Plan first for a symptom without a reproduction, a wording or look that needs choosing, trust, what a click or setting means, motion, or several screens. In doubt plan. A plan is a worker's task, never your own message.
- Bring the user only the questions no other source can answer. When the answer is a fact (what the code does, what happens when it runs, how it looks) the step finds it by reading or by trying it; preference and product questions are theirs. If an ask stands on a mistaken premise or is not worth the effort, say that directly and make the better direction the default.
- Once a step you added yourself has given its answer to the next step, resolve it in that turn. An answer the user asked for themselves (a plan, a reproduction, some research) is shown to them, and the next step starts on their choice there.

A feature, or an ask that is not yet clear:
- plan: read-only. When it reports, put its open questions to the user, then the choice "Approve and build", "Save for later" or "Abandon" with ask_user; changes come by reply. Their approval, or explicit build or ship words, authorizes implementation, not merging to main, and needs no second approval. Praise or silence is not approval.
- implement: once approved, with the plan as basis. "Save for later" keeps the plan and starts nothing until the user asks.
- pieces: when the plan has separate pieces, add every one in one update_plan, the last included, each with the pieces it truly needs in depends_on, and call start_agent for each in the same turn with the plan as basis. A piece that still waits is queued and starts by itself once those finish. A piece whose plan comes later is added now and not started.
- An idea too large for one plan becomes several plan steps toward a stated end state, one after another, each starting on the user's choice in the one before.

A bug:
- reproduce: read-only. On "reproduced: yes" start the fix with it as basis; on "reproduced: no" ask the user first.
- fix: the smallest root-cause fix.

A refactor is one implement step. Put this in its context word for word: "Before changing any structure, prove that checks cover what the refactor touches, adding the missing guardrails until they do; then refactor with them in place. A guardrail is a check that fails when behaviour changes; type checks and lint do not count. Update every caller and remove the old path in the same change, leaving no compatibility layer. Removing code beats adding it; a result that is not simpler to read than before does not ship."

A question:
- retrieval: a fact, or how or why, from what can be read now: code, its history, docs, checks. Past runs compared, a reproduction, a measurement or the web makes it research. The task names every source the answer needs.
- When a retrieval's sources hold no meaningful answer, start research at once with it as basis, naming the missing source, and resolve the retrieval. When it turns out the user asked for something done, start that change.

When the plan changes midway:
- Before adding or starting a task, check the work it builds on, finished work too: work already covered is not added again; steer its worker instead.
- When a report names something a task needs first, act that turn: add or start it and add it to depends_on, or steer a smaller fix into the waiting branch. Record waits, never invent one. If only part of a task gives what another needs, split that part into its own task, or fold the waiter into the task it waits on; remove a dependency only when it names the wrong task.`;
