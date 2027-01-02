# DROIDEX Dev preview build

`node tools/preview/build.cjs <full commit sha> <preview number>` packages a finished
build of that commit into `release/` as `DROIDEX Dev.app`, with its own identity and
data folder. It refuses uncommitted changes outside `tools/preview`.

## Replacing an installed preview

Download the Actions artifact for the reviewed fork run. In the downloaded folder,
run `shasum -a 256 -c SHA256SUMS` and compare `source_commit` in `BUILD-INFO.txt`
with the reviewed integration commit. Unzip `candidate.zip` and verify that the
app's ASAR contains the same `previewSource`, then verify its version and signature:

```sh
ditto -x -k candidate.zip .
sha='<reviewed full commit SHA>'
grep -a -q "\"previewSource\": *\"$sha\"" 'DROIDEX Dev.app/Contents/Resources/app.asar' && echo 'Commit matches'
plutil -extract CFBundleShortVersionString raw -o - 'DROIDEX Dev.app/Contents/Info.plist'
codesign --verify --deep --strict 'DROIDEX Dev.app'
```

The artifact expires after seven days; it is not encrypted. Its BUILD-INFO.txt
records the run, source, ZIP hash and cloud checks. Verify the ZIP hash against
both SHA256SUMS and BUILD-INFO.txt; the full scan is not repeated offline.

The installed preview.12 uses fork commit `f682351da47241873a20b6726c430639805589d4`.
The cloud workflow currently builds preview.0 for rehearsal only.

Replace only once the user agrees. The replacement waits for the user to quit, so
all they do is quit and open:

```
tools/preview/start-replace.sh "<installed .app>" "<new .app>" <version> <full commit sha> "<data folder>" "<log file>"
```

All paths are absolute. `launchd` runs `replace.sh`, which outlives the app and logs
each step. It checks identifier, version, commit and signature of the new build first
and of the installed app after the swap, and puts the old app back if that fails. It
never starts the app.

Only the installed path holds a `Contents` folder: macOS may open the newest version of
an identifier wherever it lies, so the staged and the old copy keep theirs as
`Contents.off`. The replacement waits until no copy with this identifier is running,
hidden test copies included, so check for those before asking the user to quit. The data
folder is then copied to `<data folder>.before-<version>-<time>` before the swap. If the
app is opened during that copy, the replacement stops with the old app in place, marks
the partial copy `.not-clean`, and has to be started again.

The old app stays beside the new one as `…app.previous-<time>`; rename its
`Contents.off` back to `Contents` to open it. Ask for approval to delete it and the data
copy once the user has checked the new build. An older preview may not open Projects a
newer one has written to, so rolling back after using the new build means restoring that
data copy too, which drops what was done since.

The commit of any preview is recorded as `previewSource` in the app's `package.json`.

Deleting a preview removes the application only. Its data folder under
`~/Library/Application Support` and its Keychain items stay unless the user asks.
