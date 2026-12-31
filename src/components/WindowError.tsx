import { Button } from './ui/Button';

// Replaces the app when part of it fails. It ships with the first load, since
// code that has not loaded cannot say so.
export function WindowError() {
  return (
    <div
      role="alert"
      data-electron-drag-region
      className="flex h-screen flex-col items-center justify-center bg-bg text-center"
    >
      <h1 className="text-prose font-semibold text-primary">Part of DROIDEX could not load</h1>
      <p className="mb-4 mt-1 text-body text-muted">Reload the window to continue.</p>
      <Button
        variant="primary"
        autoFocus
        onClick={() => {
          window.location.reload();
        }}
      >
        Reload window
      </Button>
    </div>
  );
}
