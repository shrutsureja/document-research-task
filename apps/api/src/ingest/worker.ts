import { claimNextVersion, requeueInterruptedVersions } from "../data/ingest-queue";
import { processVersion, type IngestDeps } from "./pipeline";

/**
 * The in-process ingestion worker: one version at a time, oldest first. Uploads call
 * wake(); a slow poll also picks up anything queued. One app instance is assumed
 * (PLAN.md), which is what makes startup recovery safe.
 */
const POLL_MS = 5000;

export class IngestWorker {
  private running = false;
  private loop: Promise<void> | undefined;
  private wakeUp: (() => void) | undefined;

  constructor(private readonly deps: IngestDeps) {}

  /** Requeues versions interrupted by a restart, then starts the loop. */
  async start(): Promise<void> {
    const requeued = await requeueInterruptedVersions();
    if (requeued > 0) this.deps.log.warn({ requeued }, "requeued versions interrupted by a restart");
    this.running = true;
    this.loop = this.run();
  }

  wake(): void {
    this.wakeUp?.();
  }

  /** Stops after the current version finishes. */
  async stop(): Promise<void> {
    this.running = false;
    this.wake();
    await this.loop;
  }

  /** Processes everything queued now, then returns. For tests and scripts. */
  async drain(): Promise<number> {
    let n = 0;
    for (let job = await claimNextVersion(); job; job = await claimNextVersion()) {
      await processVersion(job.userId, job.versionId, this.deps);
      n++;
    }
    return n;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        const job = await claimNextVersion();
        if (job) {
          await processVersion(job.userId, job.versionId, this.deps);
          continue;
        }
      } catch (err: unknown) {
        this.deps.log.error({ err }, "ingestion worker error");
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, POLL_MS);
        this.wakeUp = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.wakeUp = undefined;
    }
  }
}
