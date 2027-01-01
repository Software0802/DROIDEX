# DROIDEX Dev preview build

`node tools/preview/build.cjs <full commit sha> <preview number>` packages a finished
build of that commit into `release/` as `DROIDEX Dev.app`, with its own identity and
data folder. It refuses uncommitted changes outside `tools/preview`.

## Replacing an installed preview

Verify the new build (version, signature, startup), and replace only once the user
agrees. The replacement waits for the user to quit, so all they do is quit and open:

```
tools/preview/start-replace.sh "<installed .app>" "<new .app>" <version> <full commit sha> "<data folder>" "<log file>"
```

All paths are absolute. `launchd` runs `replace.sh`, which outlives the app, checks
identifier, version, commit and signature before and after the swap, puts the old app
back if that fails, and logs each step. It never starts the app.

The old app stays beside the new one as `…app.previous-<time>`, and the data folder is
copied to `<data folder>.before-<version>-<time>` first. Ask for approval to delete them
once the user has checked the new build. An older preview may not open Projects a newer
one has written to, so rolling back after using the new build means restoring that data
copy too, which drops what was done since.

The commit of any preview is recorded as `previewSource` in the app's `package.json`.

Deleting a preview removes the application only. Its data folder under
`~/Library/Application Support` and its Keychain items stay unless the user asks.
