# DROIDEX Dev preview build

`node tools/preview/build.cjs <full commit sha> <preview number>` packages a finished
build of that commit into `release/` as `DROIDEX Dev.app`, with its own identity and
data folder. It refuses uncommitted changes outside `tools/preview`.

## Replacing an installed preview

Keep one installed copy. Verify the new build (version, signature, startup), then ask
for approval to delete the previous one. Do not park it in a second folder. To roll
back, package the previous commit again; the commit is recorded as `previewSource`
in the app's `package.json`.

Deleting a preview removes the application only. Its data folder under
`~/Library/Application Support` and its Keychain items stay unless the user asks.
