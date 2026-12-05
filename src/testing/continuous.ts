// Continuous run trigger (FR-12, extension-driven per owner decision). No vscode imports.
// After the first run, every relevant trigger (a project re-listed after a save) causes a rerun.
// Triggers during a rerun are coalesced into one more rerun after it; nothing runs after stop().
export class ContinuousTrigger {
  private running = false;
  private pending = false;
  private stopped = false;
  private readonly rerun: () => Promise<void>;
  private readonly onError: (e: unknown) => void;
  /** Number of reruns started (for tests and the output channel). */
  reruns = 0;

  constructor(rerun: () => Promise<void>, onError: (e: unknown) => void = () => {}) {
    this.rerun = rerun;
    this.onError = onError;
  }

  trigger(): void {
    if (this.stopped) return;
    if (this.running) {
      this.pending = true;
      return;
    }
    void this.loop();
  }

  private async loop(): Promise<void> {
    this.running = true;
    try {
      do {
        this.pending = false;
        if (this.stopped) break;
        this.reruns++;
        try {
          await this.rerun();
        } catch (e) {
          this.onError(e);
        }
      } while (this.pending && !this.stopped);
    } finally {
      this.running = false;
    }
  }

  stop(): void {
    this.stopped = true;
    this.pending = false;
  }

  get active(): boolean {
    return this.running;
  }
}
