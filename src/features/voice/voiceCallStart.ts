/** A call may open only if its pending microphone handoff still belongs to it. */
export function startWhenReleased(wait: () => Promise<void>, start: () => void): () => void {
  let current = true;
  void wait().then(() => {
    if (current) start();
  });
  return () => {
    current = false;
  };
}
