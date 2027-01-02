# UX audit

Friction points found in the DROIDEX desktop app at commit `fddebd5`, checked against
[rules.md](design-system/rules.md) and [engineering.md](design-system/engineering.md).
Then compared with 1.8.4 and with `main` at `56aeb2f`, 50 commits later: C4 is partly fixed there and
the other 39 items still stand. See [Compared with the latest main](#compared-with-the-latest-main).

**Severity.** High: work is lost, sent or acted on against the user's intent, or a main flow
fails without saying so. Medium: the user is misled, stuck or loses a smaller piece of work,
with a way round it. Low: a rough edge.

**Evidence.** _Reproduced_ was seen happening in a running build. _Code_ was traced through
its callers but not run. See [How this was checked](#how-this-was-checked).

**Rule** names the rule in rules.md an item breaks. "None" means the rules do not cover it.

## Summary

40 items: 16 high, 16 medium, 8 low.

| # | Problem | Severity | Evidence |
| --- | --- | --- | --- |
| C1 | An unsent new-chat draft is deleted when you leave the page | High | Reproduced |
| C2 | A chat that cannot be created takes the first prompt with it | High | Reproduced |
| C3 | A question that appears while you type takes your keys as its answer | High | Reproduced |
| C4 | A message to a chat that cannot reopen fails without a reason | High | Reproduced |
| C5 | Stop starts the next queued prompt | High | Reproduced |
| C6 | Queued prompts wait for their chat to be on screen, and are lost on reload | High | Reproduced |
| C7 | Approving a plan gives full access by default | High | Reproduced |
| P1 | A queued worker that fails to start still says it is queued | High | Code |
| P2 | On a phone, "Answer" on a waiting task does nothing | High | Reproduced |
| R1 | The side pane's review buttons send your half-written message | High | Code |
| R2 | Deleting a worktree can leave its commits on no branch, unsaid | High | Reproduced |
| R3 | An unsent pull request comment is lost when you look elsewhere | High | Reproduced |
| S1 | One click deletes a whole topic of memories | High | Code |
| S2 | An automation being written is thrown away without asking | High | Reproduced |
| S3 | Importing a CSV replaces the whole sheet | High | Code |
| K1 | Enter that accepts a pinyin candidate acts in fields outside the composer | High | Reproduced |
| C8 | With a draft in the box, a turn cannot be stopped | Medium | Reproduced |
| C9 | Escape on a question throws away every answer | Medium | Reproduced |
| P3 | A paused task asks for you but gives you nothing to do | Medium | Reproduced |
| P4 | Escape or a click outside throws away a filled-in form | Medium | Reproduced |
| R4 | "Clear" drops every review note at once | Medium | Reproduced |
| R5 | A note being written vanishes when you click another line | Medium | Reproduced |
| R6 | The diff goes stale while you review, and Merge takes the newer code | Medium | Code |
| R7 | One failed refresh empties the pull request list | Medium | Reproduced |
| R8 | A commit message is lost when you click the diff to check something | Medium | Code |
| R9 | Only 50 open pull requests are listed, and nothing says so | Medium | Code |
| S4 | "Run now" can take you away from what you are writing | Medium | Code |
| S5 | One click deletes a memory for good | Medium | Code |
| S6 | A failed Droid CLI update looks like a finished one | Medium | Code |
| K2 | Escape in a settings field closes all of Settings | Medium | Reproduced |
| L1 | The automation form says "Loading models…" for good | Medium | Reproduced |
| L2 | A notice that stays covers why "Create automation" is off | Medium | Reproduced |
| C10 | On touch, Stop drops messages the agent has not read yet | Low | Code |
| P5 | When Projects cannot load there is no way to try again | Low | Code |
| P6 | Worker faces are too small to hit | Low | Reproduced |
| R10 | Branches cannot be picked while the menu fetches | Low | Code |
| S7 | Unreadable automations look like endless loading | Low | Code |
| S8 | A failed scan says there is nothing to import | Low | Code |
| S9 | Setup says "Missing" before it has looked | Low | Reproduced |
| K3 | Sidebar section headings answer to half their height | Low | Reproduced |

## Handled in other tasks

Listed so nobody fixes them twice. They were not investigated here.

| Problem                                               | Task                                                |
| ----------------------------------------------------- | --------------------------------------------------- |
| Enter during pinyin input sends the message too early | Fix Enter during pinyin input (chat composers only) |
| Attached images do not reach the agent                | Fix attached images not arriving                    |
| The needs-you box does not open                       | Fix the needs-you box not opening                   |
| The Updated button always shows                       | Check the Updated button                            |
| Antigravity quota cannot be used                      | Check Antigravity quota access                      |

## Chats

### C1. An unsent new-chat draft is deleted when you leave the page

- **Screen:** New chat.
- **What happens:** Type a prompt, open any chat or Automations, then come back. The box is
  empty, with no warning and no undo. Attached files go too. A closed new-chat tab is also left
  out of Reopen closed tab. Drafts in existing chats survive all of this.
- **Where:** `src/hooks/storeComposerDrafts.ts:42-59` drops the draft of every tile that no longer
  shows New chat; `src/features/tabs/tabStrip.ts:404` skips closed new-chat tabs.
- **Severity:** High. Reproduced, by way of a chat and by way of Automations.
- **Fix:** Keep a draft that has content when its page is left, and restore it on the next New
  chat. Remember a closed new-chat tab that holds a draft. `storeComposerDrafts.test.ts` asserts
  today's behaviour, so its tests change with it.
- **Rule:** None.

### C2. A chat that cannot be created takes the first prompt with it

- **Screen:** New chat, first send.
- **What happens:** When creating the chat fails, such as when the agent is not signed in, a toast
  gives the reason over an empty New chat page. The prompt, its skills and its files are gone.
- **Where:** `src/components/composer/submitDraftPrompt.ts:172` clears the composer before the chat
  exists; `src/hooks/useStore.tsx:1287` drops the kept copy (`pendingCompose`) on failure.
- **Severity:** High. Reproduced.
- **Fix:** On `SESSION_CREATE_FAILED`, put the pending prompt back in the composer it came from
  before dropping it.
- **Rule:** "Errors say what to do next". The prompt has to survive for there to be a next step.

### C3. A question that appears while you type takes your keys as its answer

- **Screen:** Chat composer, when the agent stops to ask a question.
- **What happens:** The question replaces the composer and takes focus mid-sentence. Letters pick
  choices and Enter submits. Typing "be careful" and Enter as a question arrived answered "Which
  database should I drop?" with "Alpha", the first choice, because the "a" picked it.
- **Where:** `src/components/AskUserInline.tsx:200-207` takes focus; `src/components/ui/Choice.tsx:80-87`
  turns a letter into a click; `src/components/AskUserInline.tsx:254` submits on Enter.
- **Severity:** High. Reproduced.
- **Fix:** When the card replaces a composer that had focus, ignore letter, number and Enter keys
  until the user pauses, or presses an arrow or Tab. Focus may still move.
- **Rule:** None.

### C4. A message to a chat that cannot reopen fails without a reason

- **Screen:** An existing chat whose agent has to be started again.
- **What happens:** The message shows as sent and the send button spins as "Starting turn", still
  spinning after 12 seconds; its fallback is 60 seconds. The error never appears. The chat is only
  marked failed in the sidebar.
- **Where:** `sidecar/src/SessionLifecycle.ts:1429` sends the error without a code;
  `src/hooks/storeEvents.ts:12-25` toasts only listed codes; `src/hooks/useStore.tsx:1500` keeps
  `phase: 'failed'` and drops the message; `src/components/PromptInput.tsx:742` is the fallback.
- **Severity:** High. Reproduced by sending that error event to the app; the sidecar half is Code.
- **In 1.8.4:** Partly fixed by pull request #1200. The reason shows as a toast and the button stops
  spinning. The toast then goes, the message still looks sent, and its text is not given back. What is
  left is Medium.
- **Fix:** Take #1200. Then mark the message as not sent, keep the reason beside it, and give the text
  back to the composer so it can be sent again.
- **Rule:** Rule 8, "Every state, every time"; "Errors say what to do next".

### C5. Stop starts the next queued prompt

- **Screen:** Chat with a running turn and a queued prompt.
- **What happens:** Press Stop to halt the agent. As soon as the turn ends the queued prompt is
  sent and the agent is working again. A failed turn does the same.
- **Where:** `src/components/composer/useQueuedPromptDelivery.ts:152-163` delivers whenever a turn
  ends, whatever ended it; `src/components/PromptInput.tsx:1870-1874` leaves the queue alone on Stop.
- **Severity:** High. Reproduced for Stop; Code for a failed turn.
- **Fix:** Hold the queue after a Stop or a failed turn and offer "Send now" on the held prompt.
- **Rule:** None.

### C6. Queued prompts wait for their chat to be on screen, and are lost on reload

- **Screen:** Queued prompts above the composer.
- **What happens:** The label says "sends after the current turn". If you switch to another chat,
  nothing is sent when the turn ends; it goes only when you come back. Reload or quit first and the
  queued prompt is gone, while ordinary drafts survive.
- **Where:** `src/components/PromptInput.tsx:1424` is the only place that delivers the queue;
  `src/hooks/useStore.tsx:798` starts it empty and `src/hooks/storePersistence.ts:54` saves drafts
  but not the queue; `src/components/composer/QueuedPrompts.tsx:26` is the label.
- **Severity:** High. Both reproduced.
- **Fix:** Save the queue with the drafts and move delivery out of the composer to one owner at the
  app level, so it runs for chats that are not shown.
- **Rule:** None.

### C7. Approving a plan gives full access by default

- **Screen:** Plan approval above the composer, and the plan row in the sidebar's activity list.
- **What happens:** The card opens with "Full access" already picked, whatever the chat was set to,
  and Enter in the comment box approves. Someone who types "change step 2 first" and presses Enter,
  as they would to reply, starts the work with full access; the comment only follows it. In the
  sidebar, "Approve plan" gives the same full access without naming it.
- **Where:** `src/components/PlanApprovalInline.tsx:44` (`useState<PlanAutonomy>('high')`) and `:112`;
  `src/components/SidebarActivityRow.tsx:104`.
- **Severity:** High. The card is reproduced; the sidebar button is Code.
- **Fix:** Start from the chat's own autonomy. Make plain Enter a new line in the comment box and
  Cmd+Enter approve, as the commit box does. In the sidebar, approve at the chat's own autonomy or
  offer only Open.
- **Rule:** None.

### C8. With a draft in the box, a turn cannot be stopped

- **Screen:** Chat composer while the agent works.
- **What happens:** Type anything and Stop turns into Send. Escape does not stop the turn either, so
  the draft has to be cut or deleted first. On touch, Stop stays beside Send.
- **Where:** `src/components/composer/ComposerSendButton.tsx:99` (`if (live && !hasContent)`);
  `src/components/PromptInput.tsx:1884` limits the second button to touch. The comment at
  `ComposerSendButton.tsx:23` says Escape stops a turn on desktop, but nothing handles it.
- **Severity:** Medium. Reproduced.
- **Fix:** Show the Stop button beside Send on desktop too.
- **Rule:** Rule 10, "Keyboard first".

### C9. Escape on a question throws away every answer

- **Screen:** The agent's question card.
- **What happens:** Fill in an answer and press Escape to leave the field. The question is
  dismissed, the agent is told so, and the answers are gone. Cancelling a pinyin candidate with
  Escape takes the same path.
- **Where:** `src/components/AskUserInline.tsx:239-244`, which runs before the card's only
  `isComposing` test, and `:112`.
- **Severity:** Medium. Reproduced with a typed answer; Code for pinyin.
- **Fix:** Ignore Escape while composing. In a field with text, let the first Escape leave the field.
- **Rule:** Rule 10, "Escape always backs out", which here skips a level.

### C10. On touch, Stop drops messages the agent has not read yet

- **Screen:** Chat composer on a phone or tablet.
- **What happens:** Send a message into a running turn, start typing another, then press Stop. The first
  message is gone if the agent had not taken it. On desktop it comes back into the draft.
- **Where:** `src/components/PromptInput.tsx:2080-2083`, against `:1870-1874` for desktop.
- **Severity:** Low. Code.
- **Fix:** Return the unread messages to the draft here too.
- **Rule:** None.

## Projects and workers

### P1. A queued worker that fails to start still says it is queued

- **Screen:** Project, Tasks panel, Up next.
- **What happens:** When DROIDEX tries to start a queued worker and cannot, because its agent
  reached its usage limit, is signed out, or the brief is not valid, the task goes on saying "Queued
  for a free slot". Neither the user nor the lead is told, and slots can be free the whole time.
- **Where:** `sidecar/src/projects/ProjectRuntime.ts:1041` calls `this.failed`, which only writes to
  the console (`sidecar/src/index.ts:100-102`); `src/features/projects/statusWords.ts:31` is the text.
- **Severity:** High. Code.
- **Fix:** Pause the worker with the reason and wake the lead with it, as other worker failures do,
  so the row says why it is not running.
- **Rule:** Rule 8, "Every state, every time"; "Errors say what to do next".

### P2. On a phone, "Answer" on a waiting task does nothing

- **Screen:** Project on a phone (Remote), Tasks tab.
- **What happens:** Tap a task under Needs you. Its card is in the Lead tab, which is not on screen,
  so nothing moves.
- **Where:** `src/features/projects/TasksHome.tsx:373-375` calls `answers.reveal` without changing
  the tab; `src/features/projects/waitingAnswers.ts:116-120` finds no card and does nothing.
- **Severity:** High. Reproduced at 390 × 844.
- **Fix:** Switch to the Lead tab, then reveal the card once it is drawn. The header's own needs-you
  button has the same gap: it switches the tab after the reveal (`src/features/projects/ProjectRoute.tsx:138-141`).
- **Rule:** Rule 8.

### P3. A paused task asks for you but gives you nothing to do

- **Screen:** Project, Tasks panel, Needs you.
- **What happens:** A paused task is listed under Needs you with the one word "Paused". Opening it
  shows no reason, no composer and no button. Only telling the lead to go on helps, and nothing
  says so.
- **Where:** `src/features/projects/taskGroups.ts:44` groups it; `src/features/projects/statusWords.ts:102`
  falls back to "Paused"; `src/features/projects/WorkerDetail.tsx:58` and `:115` leave the composer out.
- **Severity:** Medium. Reproduced.
- **Fix:** In the worker's view, say why it paused when that is known and add one "Ask the lead to
  continue" action that messages the lead.
- **Rule:** Rule 8; an [empty state](design-system/components/EmptyState.md) says what to do next.

### P4. Escape or a click outside throws away a filled-in form

- **Screen:** New project. Add MCP server, Add memory and New theme use the same dialog.
- **What happens:** Write a goal, then press Escape or click beside the dialog. It closes, and opens
  empty the next time.
- **Where:** `src/features/projects/NewProjectDialog.tsx:60` and `src/components/McpServerForm.tsx:69`
  allow dismissal whenever nothing is being sent, `src/components/ui/Dialog.tsx:184` closes on the
  click outside, and the fields live only in the dialog.
- **Severity:** Medium. Reproduced for both ways out of New project; for Add server, Escape closing
  it was reproduced.
- **Fix:** Once a field has been filled in, ignore the click outside and keep the words when the
  dialog closes, so reopening shows them.
- **Rule:** Rule 10 wants Escape to back out; it does not ask for the words to go.

### P5. When Projects cannot load there is no way to try again

- **Screen:** Project page and the sidebar's Projects section.
- **What happens:** "Couldn't load projects" and the error text, with no Retry. Only a reconnect or
  a restart asks again.
- **Where:** `src/features/projects/ProjectRoute.tsx:60-61`, `src/features/projects/SidebarProjects.tsx:327`
  and `src/features/projects/client.ts:93`.
- **Severity:** Low. Code.
- **Fix:** Add a Retry button that sends `projects.list`, as the plan error in the same panel has.
- **Rule:** "Errors say what to do next".

### P6. Worker faces are too small to hit

- **Screen:** Project, Tasks panel.
- **What happens:** Each face on a task opens its own worker, but it is a 20 × 20 target lying on a
  row that opens something else, so a near miss opens the wrong thing.
- **Where:** `src/features/projects/TasksHome.tsx:264-269`, `src/features/projects/ProjectAgentAvatar.tsx`.
- **Severity:** Low. Measured.
- **Fix:** Extend the hit area to 28 × 28 without changing the drawing.
- **Rule:** "Minimum 28×28px" for anything clickable.

## Pull requests and Git

### R1. The side pane's review buttons send your half-written message

- **Screen:** A pull request open beside a chat.
- **What happens:** With unsent words in the chat, choose Review with Droid, or Send to Droid on your
  notes. The review prompt is added below your words and the whole thing is sent at once. The labels
  say it opens a new chat. The notes are cleared as well.
- **Where:** `src/features/pull-requests/PullRequestPane.tsx:32` and `:35-41` (`send: true`);
  `src/lib/composerReset.ts:66` joins it to the draft; `src/components/PromptInput.tsx:1357-1360`
  sends it. Labels: `src/features/pull-requests/lib/prReview.ts:45`,
  `src/features/pull-requests/components/PrReviewBar.tsx:41`.
- **Severity:** High. Code.
- **Fix:** Drop `send: true` so the prompt is only drafted, as the full Pull requests page does, and
  correct the two labels.
- **Rule:** "Buttons say what happens".

### R2. Deleting a worktree can leave its commits on no branch, unsaid

- **Screen:** Settings, Worktrees, Delete; and the bin in a chat's worktree menu.
- **What happens:** An agent committed in a temporary worktree and you delete it. The dialog counts
  only uncommitted files and says "The local branch will stay unless Git confirms it is merged". A
  temporary worktree has no branch, so its commits end up on none. Ignored files such as `.env` go
  too. DROIDEX's own clean-up refuses the same worktree: "It has commits that are on no branch."
- **Where:** `src/components/WorktreesSettings.tsx:240` checks only uncommitted files;
  `src/components/WorktreeRemovalDialog.tsx:112-116` is the text;
  `src/components/environment/WorktreeMenuBody.tsx:116` checks nothing; `electron/gitWorktrees.cjs:290`
  is the test only the clean-up path uses.
- **Severity:** High. Reproduced by calling both paths on a throwaway repository; the dialog is Code.
- **Fix:** Run `getGitWorktreeCleanupSafety` before asking. Say which commits and ignored files would
  go, and leave the branch line out when there is no branch.
- **Rule:** "Destructive buttons name the thing"; the dialog names the wrong one.

### R3. An unsent pull request comment is lost when you look elsewhere

- **Screen:** Pull request, Leave a comment.
- **What happens:** Write a comment, open another page or the next pull request, and come back. The
  box is empty. If posting fails after you moved on, the text is gone too.
- **Where:** `src/features/pull-requests/components/PrDetail.tsx:198` keeps it in the page, `:212-214`
  clears it, and `:30` drops a failed post.
- **Severity:** High. Reproduced by leaving the page; Code for the failed post.
- **Fix:** Keep the text beside the line notes in the review draft and clear it only once posted.
- **Rule:** None.

### R4. "Clear" drops every review note at once

- **Screen:** Pull request, Changes, the floating notes bar.
- **What happens:** Clear sits 8px from Send to Droid. One click removes all notes with no question
  and no undo, and they are not saved anywhere.
- **Where:** `src/features/pull-requests/components/PrReviewBar.tsx:21-33`.
- **Severity:** Medium. Reproduced.
- **Fix:** Show a toast with Undo, call the button "Clear notes" and move it `space-3` away.
- **Rule:** "Keep destructive actions at least `space-3` away from frequent ones"; "Destructive
  buttons name the thing".

### R5. A note being written vanishes when you click another line

- **Screen:** Pull request, Changes.
- **What happens:** Write a note, then click the note button on another line. The first note is gone
  without a word. A note over 4,000 characters, or a note past the limit, closes as if it was saved.
- **Where:** `src/features/pull-requests/components/PrDiff.tsx:357-360` and `:376-381`;
  `src/features/pull-requests/lib/prAnnotations.ts:35-37`.
- **Severity:** Medium. Reproduced for the other line; Code for the limits.
- **Fix:** Save a note with text when its editor closes for any reason but Escape. When a limit
  refuses it, keep the editor open and say why.
- **Rule:** Rule 8 for the limits.

### R6. The diff goes stale while you review, and Merge takes the newer code

- **Screen:** Pull request, Changes.
- **What happens:** An agent pushes while the diff is open. Checks and commits refresh by themselves,
  but the diff stays old with no notice, and Merge includes the commits you have not seen.
- **Where:** `src/features/pull-requests/hooks/usePullRequestDetail.ts:228` loads the diff once;
  `electron/github.cjs:448` merges whatever is newest.
- **Severity:** Medium. Code.
- **Fix:** Note the last commit when the diff loads. When it changes, offer "New commits, refresh",
  and pass that commit to the merge with `--match-head-commit`.
- **Rule:** None.

### R7. One failed refresh empties the pull request list

- **Screen:** Pull requests.
- **What happens:** The list refreshes by itself. When one refresh fails, the rows already shown
  disappear. When GitHub's CLI gives no message, as on a timeout, the page is blank below its
  filters: no rows, no error, no Retry.
- **Where:** `src/features/pull-requests/lib/prListState.ts:61` replaces the rows and `:98` lets an
  empty message through (`??`); `src/features/pull-requests/components/PrInboxGroups.tsx:273`.
- **Severity:** Medium. Reproduced with an empty message.
- **Fix:** Keep the earlier rows when a repository fails, use the fallback text for an empty message,
  and put Retry beside it.
- **Rule:** Rule 8; "Loading, empty and error states designed, not left blank".

### R8. A commit message is lost when you click the diff to check something

- **Screen:** Review panel, Commit and Create PR.
- **What happens:** The popover closes on any click outside or on Escape, and opens empty.
- **Where:** `src/components/environment/CommitSheet.tsx:9`,
  `src/components/environment/CreatePrSheet.tsx:35-36`.
- **Severity:** Medium. Code.
- **Fix:** Keep the text in the review panel, per folder and branch, until the commit or pull request
  is made.
- **Rule:** None.

### R9. Only 50 open pull requests are listed, and nothing says so

- **Screen:** Pull requests.
- **What happens:** In a repository with more, the count stops at 50, and searching for one of the
  others says nothing matches.
- **Where:** `electron/github.cjs:309`; `src/features/pull-requests/hooks/usePullRequestList.ts:37`.
- **Severity:** Medium. Code.
- **Fix:** Ask for 51. When the extra one comes, say "Showing the first 50" with a link to GitHub.
- **Rule:** None.

### R10. Branches cannot be picked while the menu fetches

- **Screen:** Branch menu in a chat's side panel.
- **What happens:** On a slow network every branch, local ones too, is off for up to 30 seconds.
- **Where:** `src/components/environment/BranchMenuBody.tsx:157` and `:179`.
- **Severity:** Low. Code.
- **Fix:** Disable rows only while a checkout runs, as the new-chat branch menu does.
- **Rule:** None.

## Settings, memory, Library and automations

### S1. One click deletes a whole topic of memories

- **Screen:** Library, Memory; and Settings, Personalisation.
- **What happens:** The bin on a topic or workspace row, right beside the pencil, deletes every memory
  in it, hidden and retired ones too. There is no question and no undo. The topic's own page asks
  "Delete all memories?" for the same action.
- **Where:** `src/features/library/UnifiedMemoryView.tsx:497-503` and `:533-546`, button at `:793-801`;
  `src/features/library/useMemoryActions.ts:145-155`; the question is at
  `src/features/library/UnifiedMemoryDetail.tsx:178-202`.
- **Severity:** High. Code.
- **Fix:** Ask the same question here.
- **Rule:** "Keep destructive actions at least `space-3` away from frequent ones, or behind a menu".

### S2. An automation being written is thrown away without asking

- **Screen:** Automations, create or edit.
- **What happens:** Write a title and a long prompt, then open another page, press X, or click Edit on
  another row beside the panel. All of it is gone.
- **Where:** `src/features/automations/AutomationsView.tsx:85` keeps the draft in the page; `:183-200`
  and `:462-464` replace or drop it.
- **Severity:** High. Reproduced for another page and for X; Code for another row.
- **Fix:** Keep a changed draft outside the page and restore it, or ask "Discard changes?" first.
- **Rule:** None.

### S3. Importing a CSV replaces the whole sheet

- **Screen:** Library, a sheet, Import CSV…
- **What happens:** In a sheet that has content, picking a file replaces every cell and saves. Cmd+Z
  does nothing, and unlike docs, sheets have no version history.
- **Where:** `src/features/library/SheetStudioView.tsx:138`, menu item at `:212`.
- **Severity:** High. Code.
- **Fix:** When the sheet has content, ask "Replace this sheet?" and call the item "Replace with CSV…".
- **Rule:** "Buttons say what happens".

### S4. "Run now" can take you away from what you are writing

- **Screen:** Automations.
- **What happens:** Run now while another run is going waits its turn. Start writing an automation
  meanwhile, and when the run starts the app jumps to its chat and the draft is gone.
- **Where:** `src/features/automations/AutomationsView.tsx:153-161` and `:400`.
- **Severity:** Medium. Code.
- **Fix:** While the panel is open, show a toast with Open instead of moving.
- **Rule:** None.

### S5. One click deletes a memory for good

- **Screen:** Library, Memory, a topic's page.
- **What happens:** Delete sits beside Retire and acts at once, with no undo.
- **Where:** `src/features/library/UnifiedMemoryDetail.tsx:559-569`;
  `src/features/library/useMemoryActions.ts:132-143`.
- **Severity:** Medium. Code.
- **Fix:** Ask with a second click, as deleting an automation does.
- **Rule:** The same as S1.

### S6. A failed Droid CLI update looks like a finished one

- **Screen:** Settings, Setup & updates.
- **What happens:** Press Update. When it fails, the button goes from "Updating…" back to "Update" and
  nothing else happens. The other agents' rows do say "Update failed".
- **Where:** `src/App.tsx:751-754` handles only success.
- **Severity:** Medium. Code.
- **Fix:** Add an error toast with the reason and what to do.
- **Rule:** "Errors say what to do next"; rule 8.

### S7. Unreadable automations look like endless loading

- **Screen:** Automations.
- **What happens:** When the automations file cannot be read, the page stays on its skeleton. After a
  restart the list is empty, with no word that the old file was kept aside. Rare, but it reads as if
  every automation was deleted.
- **Where:** `src/features/automations/client.ts:48` and `:105-106` drop the failed reply;
  `sidecar/src/automations/automationStore.ts:78-84` writes the helpful message.
- **Severity:** Low. Code.
- **Fix:** Show the message in place of the skeleton.
- **Rule:** "Loading, empty and error states designed, not left blank".

### S8. A failed scan says there is nothing to import

- **Screen:** Import memory.
- **What happens:** When the scan fails, the large text says "No local memory files found". The error
  is a small line further down.
- **Where:** `src/features/library/MemoryImportDialog.tsx:293-298`.
- **Severity:** Low. Code.
- **Fix:** Show the error first, with Try again.
- **Rule:** Rule 8.

### S9. Setup says "Missing" before it has looked

- **Screen:** Settings, Setup & updates.
- **What happens:** Until detection finishes, an installed Droid CLI reads "Not detected on this
  machine. Missing". When signed out, the text says to sign in but the only button is Refresh status.
- **Where:** `src/components/SetupSettingsSection.tsx:63-68` and `:93-108`.
- **Severity:** Low. Code; the early text was reproduced in a build that never got an answer.
- **Fix:** Say "Checking…" until there is an answer, and add a Sign in button that opens that setup
  step.
- **Rule:** "Loading is not empty"; "Errors say what to do next".

## Keyboard and input methods

### K1. Enter that accepts a pinyin candidate acts in fields outside the composer

- **Screen:** Command palette, Import, the utility pane's search, Quick memory, sidebar rename, new
  branch names, frame names and spreadsheet cells.
- **What happens:** Enter to accept a candidate also runs the field's action: the palette opens the
  highlighted result, Quick memory saves the half-written sentence, a chat is renamed to "ni hao",
  a branch is created. Pressing Enter to keep plain letters, common when typing English with pinyin
  on, does the same.
- **Where:** Each handler lacks the `isComposing` test that others in the app have:
  `src/components/usePaletteNavigation.ts:91`, `src/features/library/UnifiedMemoryView.tsx:322`,
  `src/components/SidebarSessionRow.tsx:374`, `src/components/environment/BranchMenuBody.tsx:204`,
  `src/components/environment/StartBranchMenu.tsx:297`,
  `src/components/environment/BranchWorktreeCreateForm.tsx:81`,
  `src/features/canvas/FrameNameField.tsx:85`, `src/components/documents/SpreadsheetGrid.tsx:397`.
- **Severity:** High. Reproduced for the palette, Quick memory and rename; Code for the rest.
- **Fix:** Return early while `event.nativeEvent.isComposing`, as
  `src/components/ChatTitleMenu.tsx:58` does. Not part of the composer task.
- **Rule:** Rule 10.

### K2. Escape in a settings field closes all of Settings

- **Screen:** Settings, such as Personalisation's Quick memory.
- **What happens:** Quick memory says "Esc to close". Pressing it closes the whole of Settings and
  drops the text. Escape to cancel a pinyin candidate does the same. Unsaved edits to Profile and
  Working style on that page go the same way.
- **Where:** `src/components/SettingsPanel.tsx:230-236` closes on every Escape that reaches the window,
  even one a field has already handled (`src/features/library/UnifiedMemoryView.tsx:317-320`).
- **Severity:** Medium. Reproduced for Quick memory, both ways; Code for Profile.
- **Fix:** Skip the event when `defaultPrevented` or `isComposing`.
- **Rule:** Rule 10, "Escape always backs out", one level at a time.

### K3. Sidebar section headings answer to half their height

- **Screen:** Sidebar: Projects, Workspaces, Chats.
- **What happens:** Each heading fills a 32px row, but only its middle 16px folds the section.
- **Where:** `src/components/SidebarSectionHeading.tsx:48-54`.
- **Severity:** Low. Measured.
- **Fix:** Give the button the row's height.
- **Rule:** "Minimum 28×28px"; "No dead zones in lists and menus".

## Loading, empty and error states

### L1. The automation form says "Loading models…" for good

- **Screen:** Automations, Create automation, when Droid is not set up.
- **What happens:** Model stays on "Loading models…" (still there after 21 seconds) and Create stays
  off. Automations run on Droid, but nothing here says so, so someone who set up only Claude Code or
  Codex is stuck.
- **Where:** `src/features/automations/AutomationModelPicker.tsx:79` reads an empty list as loading.
- **Severity:** Medium. Reproduced.
- **Fix:** When Droid is not ready, say "Automations run on Droid" with a Finish setup button.
- **Rule:** Rule 8; "Loading is not empty" in EmptyState.

### L2. A notice that stays covers why "Create automation" is off

- **Screen:** Automations, Create automation.
- **What happens:** The "Finish setting up Droid" notice lies over the panel's footer. It hides the
  line saying what is missing and the top edge of the button.
- **Where:** `src/components/ui/Toaster.tsx:43-44` keeps clear of the chat composer and design boards
  only; `src/features/automations/AutomationEditor.tsx:363` is the hidden line.
- **Severity:** Medium. Reproduced at 1440 × 900.
- **Fix:** Let the panel's footer lift the stack the way the docked composer does.
- **Rule:** "Notices float", but over their pane's content, not over its controls.

## Checked and found sound

- **Light and dark.** Text contrast was measured on 22 screens in each theme: a Project, New chat, Pull
  requests, Automations, Library and all 17 Settings pages. Nothing fell below 4.5:1, leaving out
  disabled controls. The Pull requests and Automations screens were empty or loading at the time.
- **Keyboard focus.** Tab was followed through New chat, a Project, Automations, Library and three
  Settings pages, up to 60 stops each. Every stop showed its focus; the chat box shows only its caret.
- **Names.** No control on those 22 screens lacked an accessible name.
- **Confirmations.** Deleting a Project, an artifact, an archived chat, a theme, an automation, a
  secret or an MCP server asks first (Code).

## Compared with the latest main

Between `fddebd5` and `main` at `56aeb2f`, four files cited here changed. The rest are the same.

| File | Effect on this audit |
| --- | --- |
| `sidecar/src/SessionLifecycle.ts`, `src/hooks/storeEvents.ts` | C4 is partly fixed |
| `src/components/PromptInput.tsx` | Also part of C4. For C5, C6, C8, C10 and R1 only the line numbers move, down by 9 |
| `src/features/automations/AutomationModelPicker.tsx` | None. Other model lists now say why they are empty; this one still says "Loading models…" (L1) |

These were run again in a build of that `main`, with the same result: C1, C2, C3, C5 (Stop), C6, C8,
C9, R3, R4, R5, R7, S2, K1 and K2.

## How this was checked

- Code was read at commit `fddebd5`, and every item was traced to its lines there. Line numbers are
  from that commit.
- _Reproduced_ items were seen in a production build of the interface, driven by a headless browser at
  1440 × 900 against a stand-in for the agents' side and for GitHub, with made-up chats, Projects and
  pull requests. Errors were sent by the stand-in, not caused by a real agent. L1, L2 and an early look
  at Settings came from a separate copy of the app with an empty data folder.
- Pinyin was simulated through the browser's own composition events, not with a real input method.
- No personal chats, files or accounts were used.

**Not covered:** Canvas and Design, Bot, the browser and simulator panes, voice, Remote pairing,
connector sign-in, the first-run setup beyond its first screen, larger font and spacing settings, and
screen readers. Phone screens were opened only for P2.
