# Walk-through of the multi-Bot feature

Isolated: the built sidecar and page (`scripts/lib.mjs`), a stand-in Codex
(`scripts/fake-codex.mjs`), its own HOME, sandboxed to localhost with no
keychain. No real model or account was used, so what a model actually writes,
and the Claude, Droid and ACP harnesses, were not walked.

## Passed

- New Bot; role edit; pinned skill; Permissions and Folders; a scheduled task
  that fired once, only in its own chat; memory tidy with Undo; pause, resume,
  remove; switching Bots; all kept across a restart.
- Upgrade: a save written by a `56ffb3efd` sidecar (`scripts/seed-old.mjs`)
  keeps its chat, memory and role, stays Full access / Any folder, with tidying
  and asking off.
- Asking: refused by the sidecar while off; answered while on; the answering
  chat got the asked Bot's role and pinned skill, none of its memory or
  conversation; permission is the lower of the two; a step needing approval is
  declined with no card; cancel from either side; switch off, pause, remove and
  restart each end a waiting question; no extra chat in sidebar, search or
  unread, and no answering chat left in any save.
- Probed from inside the answering chat: its Bot tools are all refused, and
  nothing of the asked Bot comes back. An answer cannot set off a second
  question, and a fourth open question is refused.
- Light, dark, 900 px; Cancel by keyboard.

Read from code only, not walked: that the answering chat's writable folders
match the asked Bot's own.

There is no "archive" for a Bot in the plan or the design; pause and remove
were walked instead.

## Fixed on the way

- The page dropped `tidy` and `asksBots` from live snapshot changes, so the two
  switches did not move until a reload.

## Known issues (none loses or mixes data)

- At Supervised, Auto-accept and Auto, `memory_save` and `memory_forget` ask for
  approval, so an unattended tidy-up waits on a card. Earlier than this change.
- A tidy-up with fewer than 4 notes only updates "Last tidied". Intended.
- The asked Bot's list row counts help cards as unread but previews its last
  chat message.
- The answering chat declares Home's Bot and browser tools. Bot tool calls are
  refused; the browser follows the chat's permission level.
- The answer is the text after the last tool call, at most its last 4,000
  characters.
- Each question leaves a hidden chat transcript behind.
- Harness transcript files stay readable; this is not a disk sandbox.
- Claude folder memory is now off in every Bot chat.
