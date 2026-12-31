# Privacy Mode and keychain prompts

With **Settings → Privacy & diagnostics → Privacy Mode** on, DROIDEX defers
decrypting saved keys with no site connections, an empty list of outside
agents, and disabled [Remote](remote.md) settings with no public profile.
Opening the relevant settings or using a saved key can still request access.
Enabled Remote, connected sites and outside agents need their saved state at
startup to resume.

Turning off Remote or resetting pairing leaves a published profile in place.
The laptop checks for changes to profile totals about a minute after launch
and then every ten minutes. Once the relay reports no profile or you unpublish it,
the pairing link alone won't trigger a keychain read on the next launch.

## After upgrading

DROIDEX saves a local hint beside each idle encrypted file. It contains a
digest of the encrypted bytes and a flag for whether a profile check may be
needed. The first launch after an upgrade may read older files to establish
these hints. A missing hint or a changed file also requires a fresh check.
An older Remote identity may need a relay lookup to establish whether it has
a public profile. An unavailable relay leaves that question open.

## If a prompt appears

- [Electron's safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)
  uses the system's credential protection. On macOS, [Keychain access rules](https://developer.apple.com/library/archive/technotes/tn2206/_index.html)
  can depend on the app's signing identity. Switching builds or signing
  identities can cause macOS to ask again.
- The OS, browser storage, provider CLIs and third-party tools can request
  access independently. Privacy Mode cannot suppress their prompts. Check the
  requesting app and item before [granting access](https://support.apple.com/guide/keychain-access/if-youre-asked-for-access-to-your-keychain-kyca1243/mac).
- If you decline an unlock, affected connections may stay offline. Privacy
  Mode stops automatic unlock retries for these stores during that run.
  Open **Settings → Remote** or **Settings → Passwords & keys** to retry.
