# Projects

A Project is a goal the user gives DROIDEX, worked by a small team of agents:
a lead that plans and workers that carry out its tasks. One task can have
several worker runs, such as a builder, a tester and a reviewer. The lead
coordinates their work and verifies when the task is finished.

## Where a Project lives

Every Project is one record in `projects/records.json` under the DROIDEX profile
folder, and one folder beside it, `projects/<id>/`. The sidecar's
`ProjectService` is the only writer of both. The sidecar opens Projects at
startup so pending wakes can resume.

The record holds what DROIDEX tracks at run time: the name, the goal in the
user's words, the working folder and its integration branch, the lead's harness and model, each task's
state and title from `PLAN.md`, its workers with their display titles and chats,
timed and pull-request wakes, and what waits on the user. The folder holds what
the agents read and write:

| File                                       | Written by            | Holds                                                                   |
| ------------------------------------------ | --------------------- | ----------------------------------------------------------------------- |
| `TEAM.md`                                  | the user and the lead | Rules, decisions and routing that carry across tasks                    |
| `PLAN.md`                                  | the lead              | The goal and its tasks                                                  |
| `LEAD.md`                                  | DROIDEX only          | The lead's view of the record, rewritten whenever what it shows changes |
| `tasks/T<n>/BRIEF.md`                      | the lead              | The latest worker brief for the task                                    |
| `tasks/T<n>/HANDOFF.md`                    | the worker            | The latest worker handoff for the task                                  |
| `tasks/T<n>/workers/<workerId>/BRIEF.md`   | the lead              | The assignment for a specific worker, such as `W2`                      |
| `tasks/T<n>/workers/<workerId>/HANDOFF.md` | the worker            | What that worker did and where to pick up                               |
| `notes/<name>.md`                          | anyone                | Free text; names use lowercase letters, digits and dashes               |

Any other path is refused, which also keeps a request from leaving the folder.

## Lead private memory

The lead's long-term memory is not in that folder. Each Project has
`~/.droidex/project/<name>/FirstMateMemory.md`, or
`~/.droidex/profiles/dev/project/<name>/FirstMateMemory.md` in DROIDEX Dev, and
only its current lead session receives it, when the session opens. Members, Bots
and other chats never do, and `firstMateGuard.ts` refuses a tool call that
reaches the folder. The folder follows the Project's name and goes with the
Project when the user deletes it.

The file holds at most 2,000 Unicode characters. A longer save is refused whole.
A file edited by hand past the limit is not sent: the lead keeps the last valid
version and the Memory page shows the problem. When a lead segment reaches three
days or 15 compactions, DROIDEX saves a private handoff, opens a fresh session and
asks the lead to review this memory.

Lead instructions written before this stay in `TEAM.md` until the user migrates
the Project on its Memory page. The migration runs one Project at a time, resumes
after an interruption, and keeps a backup. Undo puts the old instructions back and
keeps shared edits made since. It stops if the private memory itself was edited;
Export private backup saves a copy instead.

## Editing a file

A file is read with its version, a short hash of its content. An edit names
the version it was made from and is refused if the file changed since; a new
file is written without a version and is refused if it already exists. Two
editors therefore never overwrite each other: the second reads again and redoes
its edit.

Every file but a note is checked against its grammar before it is written. A
refusal lists every problem with the line and what to write instead, because
the agent that wrote the file reads the refusal and fixes the file itself.
`LEAD.md` cannot be written at all. Writing `PLAN.md` also sets the record's
task list and titles (a task already known keeps its state) and rewrites `LEAD.md`.
When a Project opens, its task titles are read from `PLAN.md`.
Editing a task brief or handoff through `project.file.write` also updates the
matching copy when it mirrors a worker's file.

## The file formats

Each file opens with a fixed heading, then `key: value` lines. A value may run
over the following lines; a continuation line that could be read as a key is
indented by two spaces. A list field is `- ` lines, or the word `none` when it
is empty. Unknown keys and text outside a field are refused.

`PLAN.md` has a `goal:` line and one or more task sections, with no upper
limit. Done tasks stay in the plan, and the lead adds tasks whenever the user
brings more work, so a Project can run for days. `update_plan` keeps every task
and field it does not mention; `remove` drops a task nobody started. Each task
names its owner role, an order (its place in the list), the tasks it depends on,
a check for when it is done and its assumptions. A task may review another. It
may name a `harness`, as every plan up to 1.8.4 did. That counts as the user's
choice: the task's workers run there and wait while its allowance is spent,
unless a start names something else. A model, Droid login and effort that 1.8.4
saved for the task's worker are kept with it:

```markdown
# PLAN

goal: Ship the release notes for 1.8

## T1: Draft the notes

owner: writer
order: 1
done when: docs/releases/v1.8.0.md lists every merged PR
assumptions:

- the changelog is current

## T2: Review the draft

owner: reviewer
order: 2
depends on: T1
reviews: T1
done when: every review comment is answered
assumptions: none
```

`TEAM.md` has exactly the sections `## Rules`, `## Decisions` and `## Routing`,
each a list of `- ` lines with nothing under it when empty. A routing entry reads `- <kind of task>: <harness>, <harness>`,
preferred first, each harness once. DROIDEX keeps that section so older files
load, and picks models by [work level](#choosing-the-model) instead. A new
Project starts with the three sections empty.

`tasks/T<n>/BRIEF.md` opens with `# T<n>: <title>` and has `goal`, `your words`,
`task`, `done when`, `context`, `already decided`, `may touch`, `needs a yes` and
`when done`, with `none` where there is nothing; `ports` is optional. DROIDEX
includes the report and naming instructions in the `when done` field.

`tasks/T<n>/HANDOFF.md` opens with `# T<n> handoff` and has a `status` (working,
done, blocked, needs input or stopped) and `updated`; a handoff that needs input
has a `question`. It may also carry `check`, `summary`, `changed`, `decisions`,
`tried and dropped`, `left` and `gotchas`.

`LEAD.md` opens with `# LEAD: <name>` and shows the status, the goal, the integration branch when there is one, each
planned task with its state and handoff path, what waits on the user
and the next wake. A question the lead asked shows its `waiting_id`. It reminds
the lead to use titles when writing for the user.

## Splitting work

The lead's splitting instructions come from
[Infinitary](https://github.com/infinitary-labs/infinitary-apps) v0.8.24 (MIT,
see `NOTICE`), in `sidecar/src/projects/workSteps.ts`. In short: an ask that
takes one step is one task; a feature or an unclear ask gets a read-only plan
first, and the user approves it; separate pieces must each be worth merging on
their own and are never cut along files or layers; a bug is reproduced, then
fixed. The model judges all of that.

DROIDEX enforces what can be checked:

- Every new worker names its `kind`: plan, research, reproduce, review,
  implement, fix, chore, operation or retrieval.
- Every new task declares `depends_on`, `[]` for none, and a cycle is refused.
- A task whose dependencies are not all resolved queues. It starts by itself
  once they are, on a branch cut from the updated integration branch.
- `basis` names a finished task this one builds on. Its summary, handoff and
  saved documents go into the brief. A basis that is not finished is ignored.

## Choosing the model

The levels, their order and the waiting also follow Infinitary. Each piece of
work has a level, settled by the first of these that applies: a model the user
named, the strongest models because the user asked for them, a redo, the level
the lead declared, and otherwise the kind of work.

| Level     | Shown as  | Work that lands there                                | Then tries        |
| --------- | --------- | ---------------------------------------------------- | ----------------- |
| `premium` | On demand | only what the user asks for                          | high, medium, low |
| `high`    | Hard      | plan, research, reproduce, review, implement and fix | on demand, medium |
| `medium`  | Normal    | operation; implement and fix on a finished basis     | high, low         |
| `low`     | Simple    | retrieval and chore                                  | normal, simple, hard |

Simple work first uses an allowance that would otherwise expire within 12 hours; Hard work starts with the strongest level and favors more remaining allowance. Other work keeps the existing allowance forecast order. Allowances at or below 10% are used last, and the lead’s allowance is reserved except for Simple work close to a weekly or monthly reset. Simple work uses low effort, Normal uses medium, and Hard uses the highest supported effort up to xhigh. Queued tasks follow the plan order, then arrival time. Only models that a signed-in harness reports now take part. The
levels and their models are one file for every Project, `projects/dispatch.json`;
it also holds the switch for the review step, which is off to begin with.

The starting levels follow Infinitary's list as of 31 December 2026: the
`STARTER_SLOTS` built into it at commit `a8187d155`, with the providers named in
`infinitary-starters.json` of `infinitary-labs/homebrew-tap` (commit
`b98250fff`) replaced by the rows there. It lists only an older version of the models marked
*, which take the level of that version.

| Level     | Starting models                                                          |
| --------- | ------------------------------------------------------------------------ |
| `premium` | GPT-6.3 Astra\*, Claude Fable 5.2                                        |
| `high`    | GPT-6.2 Sol, Claude Opus 5.6\*, Gemini 4 Carbon, Antigravity Claude Opus 5.5 |
| `medium`  | GPT-6.1 Terra, Claude Sonnet 5.6\*, Gemini 4 Neon, Antigravity Claude Sonnet 5.5, Grok 4.7 |
| `low`     | GPT-6 Luna, Claude Haiku 5.5, Gemini 4 Hydrogen                          |

When a harness reports another version of one of these, its newest one takes the
place, so a new release needs no update and an older CLI still gets work. Once
the user sets the levels, their choices stay. A version that was not reported
when they last set them joins the level of the one before it, and a model they
took out stays out.

When every model a level reaches has spent its allowance, nothing starts. The
user gets one card per level with up to two models that have room, and the
choice to wait. The answer covers later starts at that level until the
allowance resets, when the lead is told which work can start.

When a worker runs out of allowance, DROIDEX checks other harnesses with a
known allowance. A running worker stops before its replacement starts in the
same checkout and branch, with its uncommitted files. A queued worker is
checked when its turn comes. DROIDEX refreshes a stale handoff before a
running worker moves. Work assigned to a named model or harness asks before
changing, and work waits if no eligible harness has allowance.

After a crash, DROIDEX retries the worker once on the same model. A second
crash tries one level above the model that actually ran, in the same checkout.
The lead decides how to continue if there is no stronger eligible model.
For unsatisfactory work, the lead can redo it on the same worker with
`start_agent`, `worker` and `rework`, then use `escalate_from` if that redo
still falls short. The user can request a stronger model immediately.
Escalation is limited to two steps, and separate attempts keep their branches.

### A Project's own models and notifications

Under General in its settings the user can name a model, with or without a
reasoning level, for a Project's workers, for its reviewers and for its design
workers. The lead's is
its chat's own. `models` in the record holds them; a role that names none is
placed as above.

A Project's model applies to workers started from then on, only when nothing
more specific names where to run: a model or harness in the start, a harness the
task's `PLAN.md` entry names, a request for the strongest models, or a redo. The
work keeps its level, and the level sets the effort when the setting names none.

Nothing is swapped silently. When its allowance is spent the user gets the card,
whose other choice covers only work this setting stopped. A model that is not
signed in, is gone, or may not review that builder refuses the start and tells
the lead it is the setting. Changing a role's model drops the stops and cards the
old one caused and tells the lead to start those tasks again.

`notify` narrows the user's notification settings for this Project; it never
widens them. Absent, every reply of the lead notifies. `needs` keeps approvals,
questions and failures, `done` adds each task the lead resolves, and `off` says
nothing.

### Fields for the interface

These are in each Project of `projects.snapshot`, defined in
`packages/protocol/src/wire/projects.ts`. Every one is absent when it does not
apply, as in Projects from an earlier version. Times are epoch milliseconds. The
`…Why` texts are finished English sentences; branch on the typed field beside
them. The current screens read only `waiting`.

| Field                              | Meaning and values                                                                                                                                              |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tasks[].dependsOn`                | Ids of the tasks this one builds on.                                                                                                                              |
| `tasks[].waitsFor`                 | Those of them that are not finished. Absent when nothing holds the task.                                                                                          |
| `tasks[].basis`                    | Explicit spec documents (`artifact`) or design canvases (`canvas`) the task was started from. Absent when no basis was recorded.                                  |
| `tasks[].design`                   | A design task: `workerId` draws it, `canvasId` once it has a canvas, `approvedAt` while the user's approval holds.                                                |
| `workers[].harness`, `.modelId`    | Who does the work.                                                                                                                                                |
| `workers[].route`                  | Why, saved when the worker was placed. Absent on workers from an earlier version.                                                                                 |
| `route.kind`                       | `plan`, `research`, `reproduce`, `review`, `implement`, `fix`, `chore`, `operation` or `retrieval`.                                                               |
| `route.level`                      | `premium`, `high`, `medium` or `low`. `WORK_LEVEL_LABELS` has their names: On demand, Hard, Normal, Simple.                                                       |
| `route.levelBy`, `.levelWhy`       | What set the level: `kind`, `lead` (the lead judged it), `strongest-asked` or `named-model` (the user), `redo`.                                                   |
| `route.model`                      | The model's display name.                                                                                                                                         |
| `route.modelBy`, `.modelWhy`       | `level` (from its level), `other-level` (its level had none free), `unplaced` (no signed-in model is in a level), `named-model`, `named-harness`, `stop-choice` (picked on a spent-allowance card), `moved` (the user moved a stopped worker). |
| `route.servedLevel`                | With `other-level`: the level the model came from.                                                                                                                |
| `route.allowance`                  | `state`, `left` (percent) and `resetsAt`. States: `room`, `conserve` (may run out before its reset), `near-floor` (10% or less), `spent`, `extra-usage`, `unknown`. |
| `route.others[]`                   | The models that lost: `model`, `harness`, `allowance`, `why`.                                                                                                     |
| `route.unplaced`                   | How many signed-in models are in no level.                                                                                                                        |
| `route.redo`                       | `of` is the worker it replaces; `count` is 1 for the first redo and 2 for the last allowed.                                                                       |
| `route.basis`, `.skippedPlan`      | The finished task it rests on; why the lead built it without a plan.                                                                                              |
| `stoppedStarts[]`                  | Tasks a spent allowance keeps from starting: `tasks`, `level`, `harness`, `resetsAt`. Its `id` is that of the waiting item.                                       |
| `stoppedStarts[].decision`         | `asking` (the card is open), `wait`, or `run` with the `harness` and `model` the user picked.                                                                     |
| `waiting[].choices`                | What each of `options` does, in the same order. Absent when the reply goes to the lead.                                                                           |
| `waiting[].choices[].kind`         | `run` on another `harness` and `model` (`lead: true` when it moves the lead), `wait` until `until`, or `keep-paused`.                                             |

Answer a choice with `project.answer`, sending its `label` as `answer`.
`project.dispatch.read` returns `dispatch`: `levels` (each level's models as
`harness/model`, with the new versions the harnesses report), `own` (the user
changed them) and `review` (the review step).
`project.dispatch.set` takes `levels`, `null` to go back to the starting ones,
and `review`. No screen sends either yet.

## Running and resolving tasks

The lead uses `start_agent` to give each new worker its own ID, Git worktree
and branch. Pass `title` to give the worker a display name on one line of up to
80 characters; two to four words read best. With no title, a new worker takes
its task's `PLAN.md` title and a restarted worker keeps its current title on restart.
Use plain words that make sense on a button for both plan and worker titles.
For example, use “Add auth tests” in place of “T2 tests” or “tester”.
Pass `effort` to set the reasoning level; without it the work level sets it.
`start_agent` refuses a level the model does not list, and `check_limits` with a
harness lists each model's levels.
For a review, pass `review_of` with the builder's worker ID on the same task,
such as `W1`; the builder's own harness is left out. The reviewer gets a fresh
worktree and branch at the builder's branch head. Builders commit their changes before
reporting done. Reviewers work read-only and report their findings without
committing or pushing. For fixes, pass `worker` with the builder's ID to restart
the paused or done builder in its existing worktree.

Use `list_agents` to find a task's workers. Pass `worker` to tools such as
`message_agent`, `read_handoff` or `set_wake` when more than one worker or
branch matches.

In chat replies, `notify_user` updates, `ask_user` questions and options,
`request_gate` explanations, worker reports, `resolve_task` summaries, and
Library titles and notes, name each task by its title and each worker by its
own title or its task's title. Keep task and worker IDs and role names in
tool arguments and file paths. Copy exact commands and paths when required.

The lead makes the engineering calls itself: it fixes the bugs a review
confirms, decides when to re-review, picks workers and opens the pull request
the goal implies. A review loop ends when a review confirms no bug worth
fixing; when rounds keep finding new ones, the lead changes the approach and
says so. `ask_user` is for what the goal leaves open and only the user can
settle: scope, taste, or cost beyond the plan.

Workers run at medium autonomy, except on Claude Code: its medium is auto mode,
whose model checker refuses every shell command while it is rate-limited, so a
Claude Code worker runs at full access. Actions that need review still become
Project gates. Droid at medium, and Devin in its smart mode, run the commands
their own model calls safe, so a Droid or Devin worker's session is set to ask
first. Codex workers send every request to DROIDEX, never to Codex's own
reviewer model. The sidecar refuses to change a worker's autonomy because at
full access Codex stops asking about gated steps.

**Bypass permissions** in a Project's General settings is on for every Project,
including one made before the setting existed, and only the user can change it.
While it is on, DROIDEX allows a worker step that passes the gate check, once
and without waking the lead, whatever the lead's autonomy and with Unattended
mode on or off. A worker's composer shows the setting read-only. A change
reaches a working member with its next step.

These steps always wait for the user:

- merging or pushing to the default branch, and force pushes
- publishing and deploying, including a script, package script or task whose
  name says deploy, publish or release
- deleting outside the worker's own worktree
- changing a file outside the worker's folders, with a file tool or with a
  command that names the file, such as `cp`, `tee` or `>`
- payments, messages outside the team and sign-in commands
- `request_gate` steps, unreadable actions, plan reviews, app access and
  persistent sandbox grants

What the user has forbidden, such as merging, deleting or using the network, is
refused on every harness until the user lifts it, including a merge into the
integration branch and a deletion in the worker's own worktree. While something
is forbidden a Codex worker asks before each step, from its next turn, because
its sandbox would let a local deletion through. A step that may or may not break
the rule, such as `npm test`, runs; with the setting off it waits for the user
when a harness asks about it.

The check reads what a step says it does. It cannot see what a script does once
it runs, a command run on another machine, or a click in the browser, and it
does not hold reads outside the worktree. Those rest on the worker's
instructions to ask first.

When the user turns the setting off, worker requests that pass the gate check go
to the Project lead at any autonomy level. The lead inspects the untrusted
action and its working directory in the wake, checks them against the task and
the user's instructions, and uses `answer_agent` to allow it once or deny it.
Each request gets a separate decision. A busy lead takes the request on its next
wake. The worker's chat shows the wait and outcome. A stopped worker, a replaced
lead or a turn ending without a decision cancels the review. Turning the setting
back on leaves a request the lead already has with the lead. A Claude Code
worker asks only about gated steps, so the setting changes little for it.

The lead cannot answer its own permission requests. DROIDEX keeps the existing
rules for its own tools and for a single command the user already approved. The
gate check only covers requests a harness sends to DROIDEX. Operating system
dialogs and external sign-ins stay with the user.

**Unattended mode** in a Project's General settings starts off. While it is on,
the Project waits up to 24 hours for a known usage reset and continues on the
same harness. The app prevents idle sleep while the Project is working or
scheduled to resume after a reset. Idle projects and projects waiting only for
the user let the computer sleep.

Routine worker steps follow **Bypass permissions**. The sidecar declines a change
outside allowed folders at once and holds the other steps above for the user.
Those requests do not stop independent tasks. The switch and activity carry
across restarts. General settings show recent reports, what the lead approved
and what is waiting.

A pull request merge can pass the gate check
only when GitHub confirms a base other than `main`, `master` or the repository's
default branch and no other effect of the command needs a gate. With **Bypass
permissions** off DROIDEX checks the base before asking the lead and again before
allowing the merge. A failed lookup leaves the decision with the user.

Member worktrees with the public push identity policy installed use local
merges. After the PR checks pass, fetch the current integration tip and the
checked PR head. Start at that integration tip in the member worktree, run
`git merge --no-ff --signoff <checked-head>`, and verify the merge author's,
committer's and signer's addresses use GitHub noreply. Push with
`git push <remote> HEAD:<integration-branch>`. GitHub can mark the PR merged
once its head is reachable from the integration branch.

DROIDEX refuses GitHub merge commands and API calls it recognizes from these
members, since commits created on GitHub can expose the account email. Merging
into `main` still requires approval, and GitHub-created commits there carry
the same risk. Direct access to GitHub outside the member command gate is
controlled by the repository's rules.

There is no Project-wide limit on how many workers can run at once. Independent
workers can start in parallel; `list_agents` reports `limit: null`. A worker may
still queue while its task has unresolved dependencies or when a real resource
constraint prevents it from starting. Task order applies until a worker has
started the task. Use `interrupt_agent` with `mode: "end"` to end a running
worker or cancel a queued worker.

A worker writes a short report message. DROIDEX adds the task ID and status
for the lead and folds the report to six lines. A `needs input` report carries
a `needs: <question>` line. Detail belongs in the worker's `HANDOFF.md`.
A `done` or `stopped` report
finishes the worker's run, releases its slot and ports, and wakes the lead.
A restarted worker can read its prior handoff with `read_team` and
`file: "handoff"`.

Each sent report also samples the worker's checkout for the panel's file count
(`changedFiles`). It counts paths that differ from the worktree's creation
commit, including committed, uncommitted and untracked changes. Ignored
untracked files are excluded. A worker started before the creation commit was
recorded has no count. Zero is published
when no paths differ from the base. If the checkout is missing or Git fails or
times out, the new report clears the count. Silent handoff updates leave it
alone. The count stays with the latest report through pause, queue, restart and
move.

The worker panel's **Changes** list and file diffs read from the worker's
worktree while it exists. Automatic cleanup first preserves the exact Git range
in the repository, so the changes and handoff remain available afterward. A handoff's
`changed` items link to matching diffs, including paths with spaces and paths
wrapped in backticks.

A task is done in one of three ways, and each can unblock or hold later tasks.

- The lead marks it done with `resolve_task`. At least one worker has run, all
  active workers have finished or ended, and any open decisions are cleared; the
  lead verifies the plan's done-when check and records a one-line summary.
- DROIDEX marks it done itself once its workers have all finished or stopped and
  its pull request has merged into the Project branch with at least one check,
  none failing or running, and nothing the workers committed left outside it.
  The same dependency, condition and open-item checks apply. It reads GitHub when
  the last worker reports, when DROIDEX starts and every three minutes. The task
  shows as not accepted until the user chooses **Mark accepted**. A design task
  is left to the lead, because its approval is rechecked only there.
- The lead closes a task that will not be made with `resolve_task` and
  `cancelled`. It needs no worker. It leaves Up next for Done as Cancelled, and
  tasks that depend on it do not start until the lead changes their dependencies.

## Screens before code

For new, redesigned or multi-screen UI the lead starts a task with `design:
true` and `kind: plan`, and names it in `depends_on` of the tasks that build on
it. A change of a line or two needs no design.

The design worker's chat opens on a canvas, with the Design chat's brief and
tools. The user opens the design from the task, edits it or writes to the worker
beside it, and presses **Approve design**. Only that command,
`project.design.approve`, writes an approval: no lead or worker tool does, at any
autonomy. Approving needs every frame built, and saves a picture of each one and
a document of their sizes and source to the Library.

Until then every task that depends on the design task, directly or through other
tasks, stays queued, and the design task cannot be resolved. A later change to
any frame removes the approval. Builders already running are not stopped; the
lead is told. A builder starts with the saved files' paths and is asked to report
a screen-by-screen comparison.

The gate follows `depends_on`, so a build task that does not name the design task
is not held.

The app pictures a frame for `canvas_view` only while a window is open. With no
board on screen, the window draws the asked-for frame off screen.

## Waking the lead

Everything that wakes a Project's lead goes through one `ProjectWakeQueue`: the
user's message, a worker's report, a time wake, a limit reset (stored as a time
wake) and a pull request wake. The record holds them: `wakes` are the ones the
lead set (at most five, none more than 24 hours ahead, one per pull request) and
`inbox` is what waits for a lead turn. The queue only schedules and delivers
what `ProjectService` has saved, so a restart picks up where it stopped.

- Wakes that arrive within half a second, or while the lead is mid-turn, reach
  it in one turn. A wake is never delivered into a running turn.
- One timer, for the earliest time wake, runs while a Project has one. A wake
  that came due while DROIDEX was closed fires when it opens.
- A pull request wake polls `gh pr view` every three minutes while it exists.
  The first poll of a pull request only records the checks and review decision
  it sees. The wake then fires once, and clears, when checks that had not passed
  pass, when one fails, when the review decision changes, or when the pull
  request is merged or closed. A missing or signed-out `gh` is reported once instead of on every poll.
- The same poll runs while a task whose workers have all finished is not yet
  done, to notice its pull request merging.
- A Project with nothing to wait for has no timer, no poll and makes no model
  call.

A wake is delivered at least once. If DROIDEX stops after the lead took a wake
and before that was recorded, the wake is delivered again.

Quitting DROIDEX, updating it or a crash cuts running turns off. At the next
launch the lead and each worker that were mid-turn carry on by themselves. The
lead is woken for a worker that is still on its task and did not: one whose
chat could not reopen, or whose turn had ended without a report. A worker that
waits on the user or on its limit reset is left to that. The Tasks panel says
"Working" only while a worker's turn runs, and "Idle" otherwise.

## In the Tasks panel

The panel opens with the goal, the integration branch and a task search, then
lists the tasks under Needs you, In progress, Up next and Done; each group
folds. A task's row shows its workers and where it stands, and what it made
hangs under it: its pull requests (or else its count of changed files) and its
outputs. Clicking a task that waits on you also puts its question in view in the
lead's chat.

Opening a task shows how it goes: the brief, the build, the review, the pull
request and the lead's check, then what it made and the handoffs its workers
left. Each step comes from what is recorded: a task with no reviewer says no
review was arranged. The pull request's conflicts and review decision are read
from GitHub when the task is opened. The task named above a lead's update opens
the same view.

Above the tasks, Outputs holds the latest things the Project saved to the
Library, and Show all opens the rest on a page of the panel, under the task each
came from. The team's own files (handoffs, evidence, files collected from a
worker's checkout) are left out. Opening one shows it in the panel; Open full
size shows it over the Project, where it can be edited, and closing it leads back
to the panel.

A worker's page opens with its to-do list, which follows the agent's own list
and stays after it is done. A worker that has listed nothing reads "No steps
yet".

## What a task reads

A Project's documents and memory sit in three layers, shown on the panel's
Context tab.

| Layer                       | Holds                                                         | Who reads it                                       |
| --------------------------- | ------------------------------------------------------------- | -------------------------------------------------- |
| Every task starts with      | How to look up the Project's rules, memory, plan and notes    | Every worker, in its first message after its brief |
| Opened when a task needs it | `PLAN.md` and the other notes                                 | A worker that opens one with `read_team`           |
| Kept inside one task        | Each task's briefs and handoffs                               | That task's workers and the lead                   |

Instructions are `TEAM.md`'s Rules and memory is its Decisions, which a worker
looks up with `read_team`; the goal is
already a field of every brief. The user changes the goal on the Memory page of
the Project's settings, which tells the lead and records any restriction the new
words carry. The user edits instructions, adds and forgets
memory, adds notes, edits their own, and pins a note to keep it at the top of the list.
`pinnedNotes` in the record names the pinned ones.

`sidecar/src/projects/projectStartPack.ts` builds the first layer once, for both
the worker's message and the Context tab, so the page shows the text that is
sent. Its size is an estimate: a Chinese, Japanese or Korean character counts
as one token and every four other characters as one. It covers what the Project
adds, not the agent's own system prompt or the repository's `AGENTS.md`. Past
20k the page warns; nothing is cut.

`read_team` opens `plan`, `team`, `brief`, `handoff` or one `note` by name;
`notes` lists them by title, author and size; `all` returns the brief first, so
a long answer never cuts it.

## Tidying memory

The user picks how often under Memory in the Project's settings: every day,
every three days, every week or never, and can ask for one at once. A new
Project starts weekly. One from before this never tidies by itself.

When one is due DROIDEX wakes the lead, which answers with one `tidy_memory`
call: merge lines, shorten one, drop one, or move it to
`notes/from-memory.md`, which only the lead and the user can read. The call applies
whole or not at all, so a lead that fails, stops or never answers leaves memory
as it was. `projectTidy.ts` refuses it unless DROIDEX asked within the last day
and the user has not changed memory since, when it names a line the team did not
write on its own, takes out more than half of those lines (two are always
allowed) or would leave memory empty. A line the user added, edited by hand,
brought back or asked the lead to remember is theirs. Instructions, notes and
which notes are pinned are never touched.

A turn that only tidies raises no notification. It does when it fails, when the
lead posts an update or asks something, or when it also carries other news.

A scheduled tidy-up runs only once twenty lines are new since the last, waits an
hour while the Project is at work or its lead has stopped, and moves its next
time on as it asks, so a restart asks once. An archived Project does not tidy.
What a tidy-up or the lead's `remember` takes out is listed on the Memory page,
where it can be brought back, and the last tidy-up can be undone. `tidy` in the
record holds all of it.

## Who can reach a Project

A new Project the user makes is closed. Its chats, `TEAM.md` and other files, its Library
outputs and its team memory are read by its own agents and by the user, and by
nobody else: not another Project, not a Bot, not an ordinary chat. An id of a
closed Project gets the same answer as an id that does not exist. The user opens
it under Access in its settings, to one other Project or one Bot at a time.

A Project a Bot starts for the user with `project_start` is open to every Bot,
to read and message, also to Bots added later; other Projects and ordinary chats
are kept out as usual. Turning one Bot off under Access lasts: the record keeps
it in `closedBots`, beside `otherBots`, which is what an unnamed Bot reaches.
Projects that already exist are not changed.

| Grant                | Another Project's lead                         | A Bot                                                              |
| -------------------- | ---------------------------------------------- | ------------------------------------------------------------------ |
| No access            | Is not told that it exists                     | Is not told that it exists                                         |
| Can read             | Reads it with `read_project`, and its Library  | Reads it with `project_read`, hears its news, and reads its Library |
| Can read and message | Also writes to its lead with `message_project` | Also writes to its lead, renames it, changes its lead, archives it |

A grant never lets anyone change its Library files or team memory. The tools ask
at every call, and again after each wait, so taking a grant back ends it at
once, also for a call that is under way. `reachOf` in `projectAccess.ts` is the
one place that decides.

An ordinary chat reads a Project's file when the user attaches it with `@`.
Switches on the same page say what the Project itself reads: the user's own
preferences, the memory chats in the same folder share, and Library files that
belong to no Project and no Bot. All three are on to begin with, and it adds to
none of them. Projects saved while the last one started off were switched on
once; what the user turns off afterwards stays off.

## The Project's files in the Library

A file a worker saves with `library_add` is a Library file of the Project, under
its name and its task's title. The task page and the Library page open that one
file, so a new version shows in both, and the Library filters by Project. The
lead and each worker list what their Project may read with `artifact_search`
without a query and open one with `artifact_read`: the Project's own files,
those of no Project while the switch is on, and those of Projects the user
opened to it. The rest is left out, titles and counts included. Archiving keeps
the files as they are. Deleting keeps them for the user and closes them to every
agent.

Archiving changes no grant, though an archived Project takes no messages. After
a Project is deleted nobody but the user reaches what it left, whoever could
before: `projects/access.json` keeps which chats were its own. Projects from
before grants were kept stay open, to read and message, to DROIDEX's own Bot.

This closes DROIDEX's tools. An agent that runs commands can still open files on
this computer, and Projects in one repository share its branches.

## Branch and folders

Environment in the Project's settings holds two things, both checked by the
sidecar.

New tasks start from the Project branch, or from another local or `origin`
branch chosen there (`baseBranch`, a full ref). Pull requests still merge into
the Project branch. A chosen branch that no longer exists stops the start with
an error; nothing else is used in its place. Tasks already started keep their
worktree.

A task's agent edits its own worktree, the system temporary folders, its task's
folder and the notes in the Project folder, and the folders added there
(`extraFolders`, canonical paths). A file edit anywhere else, judged by the real
path behind links and `..`, waits on a card that names the file, and an approval
covers that one step. This changed for Projects made earlier, whose tasks could
edit anywhere without asking. An added folder that has moved or been removed
stops new starts until the user takes it off the list or puts it back. A task
already working keeps the list it started with until it next starts, or DROIDEX
restarts.

The list holds file-editing tools. DROIDEX does not see what a command writes,
it holds neither the lead's chat nor a harness that edits without asking
(Devin), and it is not a sandbox.

## In the sidebar

The sidebar lists Projects under two headings, Pinned and Projects. Pinned
holds the pinned ones and is hidden while there are none. The Projects fold
survives a restart; the Pinned one does not. New project sits beside the
Projects heading, outside the fold. Archived Projects, pinned or not, fold away
under Archived, closed by default. A Project's worker chats stay in its Tasks
panel.

Each Project has an icon and a colour, picked in New project or its settings.
One that has none yet wears a pair that follows from its id; nothing is written
for it. A row ends with one thing, the first that holds: Paused, the number
waiting on the user, a dot for an unread reply from the lead, a spinner while it
works, or a mark that Auto-fix is watching a pull request.

A saved Project this version cannot read keeps its row, marked Can't open. Its
page says why and where the data still is; DROIDEX never changes that data. The
notice after an import lists these Projects too.

Each Project row has the same menu as the open Project's "…" button: a "…"
button on hover or keyboard focus, or a right-click on the row. It pins or
unpins the Project, marks the lead's replies read or unread, and opens the
settings (its name, icon and colour, and who can reach it), the project folder,
Archive (Unarchive on an archived row) and Delete. Archive, Unarchive and Delete
ask first. Archiving or deleting a
Project stops its lead and workers. Archiving also drops the wakes and messages
the lead has not read yet; the plan, notes and chats stay. Once a Project leaves
its row, focus moves to the next row, else the previous one, else New project.

## Bridge commands

`projects.list` answers with a `projects.snapshot`. `project.create`,
`project.read`, `project.rename`, `project.look.set` (pin, icon and colour),
`project.lead.set`, `project.access.set`, `project.preferences.set` (a role's
model, when it notifies, the branch new tasks start from, or an added folder),
`project.design.approve`, `project.archive` and `project.delete`
answer
with `project.result`; `project.files.list` with `project.files.result`;
`project.dispatch.read` and `project.dispatch.set` with the work levels in
`project.result`; `project.environment.read` with `project.environment.result`, the
branches, folders and task worktrees as they are now; `project.plan.read` with `project.plan.result`, PLAN.md parsed or null before
the first plan; `project.worker.plan.read` with `project.worker.plan.result`, a
worker's newest to-do list read from its stored chat, for one older than the
history the window holds; and `project.file.read` and `project.file.write` with
`project.file.result`; `project.context.read` with `project.context.result`, the
three layers, their exact text, estimates and the memory tidy-up;
`project.usage.read` with `project.usage.result`, the tokens the Project's own
chats used by harness, model and task, as
[the usage ledger](usage.md#project-usage) counted them; and
`project.context.change` (pin a note, add or edit one, set the instructions,
remember, forget or restore a line, set or undo a tidy-up) with
`project.result`. `project.message` queues the user's message for the
lead's next wake. `project.answer` answers a "Waiting on you" item. Approve or
Deny goes straight to the worker that asked for approval. DROIDEX carries out
the selected choice on a failure. Any other answer goes to the lead in the
user's words and closes the item, except a failure without choices, which
stays until the lead settles it. Words on the
lead's own failure let that lead carry on in its chat. A worker's failure also
leaves once its stopped run no longer holds the task: that worker ran again, a
later worker took the task on, or the task is done. A question from `ask_user`
that the user answers in chat leaves when the lead calls `close_question` with
its `waiting_id`. A gate that holds a worker's
own permission prompt carries that prompt's `requestId`, so the app shows the
prompt once, as the gate. An explicit gate from `request_gate` carries its
optional `command` separately for the approval card and keeps the same command
line in `text`. The command leaves the view when the gate does. Both answer with
`project.result`.

`project.tell` sends the user's words to every worker at work in one Project,
past the lead, and answers with who got them in `told`: `sent`, `maybe` (it may
have landed, so it is never sent again) or `failed`. Sending the same
`messageId` again reaches only those that failed, and a `retry` the sidecar no
longer remembers the first send of is refused. The lead's chat keeps a row of
what was sent, and the lead is not woken. These words do not add a Project
restriction. Every
command but the list carries a `requestId`: the same request sent again gets its
first reply rather than running twice, and a reused id with other arguments is
refused. Each change to a record publishes a new `projects.snapshot`.

Creating a Project needs a name, a goal and an absolute path to a folder that
exists. When that folder is in a Git repository, DROIDEX creates the branch
`integration/<project-name>` (numbered `-2`, `-3`... past a name already taken)
from the folder's current commit, and a worktree for it at
`<repo>/.worktrees/integration-<project-name>/<repo>`, the place worker
worktrees go. The chosen folder inside that worktree becomes the Project's
working folder, so the lead runs there and workers branch from it. A folder the
commit does not hold (ignored or never committed) is used as it is. Creates run
one at a time, so two never pick the same branch. `LEAD.md` names the branch:
the lead pushes it to origin before the first pull request, workers open their
pull requests against it (their brief names it) and merge them there, and only
its final merge into main involves the user.
If a Project repository has a remote named `fork`, a new builder defaults to
the latest commit on the Project's integration branch there. DROIDEX fetches
that branch without moving the lead's checkout. If the fetch fails, the sidecar
logs the fallback and uses the last fetched commit or the local integration
branch, then the Project checkout if neither ref exists. When network access is
restricted, DROIDEX uses the same local refs without fetching. A starting branch
explicitly set in Project settings takes
precedence. Projects without a `fork` remote use the existing `origin`
fast-forward flow.

### Prepare DROIDEX dependencies for new members on macOS

Keep a trusted dependency seed in a fixed local directory on the same volume
as the worktrees. The seed needs the root and `sidecar` manifests, lockfiles and
installed `node_modules`, including the Electron distribution under
`node_modules/electron/dist`. Use the Node version and architecture that members
will use to run tests. Set the seed once for the Project's own checkout.

```sh
node tools/pin-member-dependencies.mjs /absolute/path/to/seed
git config --local extensions.worktreeConfig true
git config --worktree droidex.dependencySeed /absolute/path/to/seed
```

Run the Git commands from the Project's checkout. Use a new seed directory when
refreshing the packages or Node version. DROIDEX compares the four package files
and checks Node's major version, native ABI, OS and architecture before cloning.
Both dependency paths resolve into the member's own copy. The sidecar logs why
it skipped preparation if a seed is missing or incompatible, Electron is
incomplete, or available disk space is below 3 GiB. The member can still start.
This preparation uses local files and skips checkout hooks, with no package
installation or download. To disable it, run
`git config --worktree --unset droidex.dependencySeed` in the Project checkout.

Another model on the lead's harness carries on in the lead's chat.
Another harness takes over at once in a new chat, woken from LEAD.md, TEAM.md
and PLAN.md. The conversation shows the earlier chat above a divider that names
the new lead, and words typed while that chat opens move into its composer.
Deleting one removes its record and folder. Its branches, worktrees and pull
requests stay; its chats stay in the history for the user, and no agent lists or
reads them.

## Preview and clean up merged tasks

Open **Project details → Cleanup → Run preview** to see task branches, worktrees,
and known task resources. The preview shows why an item is eligible or retained.
In **Project settings → General**, **Automatically clean up merged tasks** is
off by default. Confirm once to authorize eligible resources in that Project.
Turn it off to revoke permission for future cleanup. If you authorized cleanup
before it included remote branches, turn it off and confirm again to include them.

DROIDEX uses the integration branch's configured remote, a remote named `fork`,
or the sole configured remote. It checks the merged PR's repository, source
commit, and current integration or main tip. An open PR, unpublished work,
borrowed dependencies, and unverifiable ownership keep the resource in place.
A fresh target commit must be available locally to verify the changes in a
read-only preview. Authorized sweeps fetch missing target commits.

Automatic cleanup covers worktrees made for a recorded assignment and temporary
resources created in its dedicated cleanup directory. Existing dependencies and
output outside that directory appear as retained where recognized. Test launchers
can stop instances they still own through their launch handle.

For a merged GitHub task branch, DROIDEX checks open pull requests that use it as
their source or target and tells Git to delete only the verified tip. It checks
pull requests again after the push and tries to restore the original commit if
it finds an affected pull request or cannot verify the result. Restoration only
creates an absent branch. The task records the repository, branch, original
commit, and cleanup outcome.

## The Projects beta

Earlier releases shipped a Projects beta in which one chat led threads it
started. It is gone, with its tools and its screen. Its data is left where it
was and never read: `projects.json` and `project-files/` in the profile folder.

- The beta's lead chats are ordinary chats.
- The beta's thread chats are archived once, on the first launch of this
  release, from the list of thread ids the beta's window kept. They stay
  restorable from Archived. The migration is deleted two releases after it
  ships.
- Prompts the beta wrote into chats, such as reports, wakes and a thread's
  opening brief, show as quiet notices rather than as the user's words.
- The beta's `thread_spawn` tool is now `session_start`, which starts a plain
  chat and reports nowhere. See [Session tools](session-tools.md).
