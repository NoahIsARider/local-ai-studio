/** Serialize work that uses local model memory. */
export class InferenceQueue {
  private active = false;
  private readonly waiting: (() => void)[] = [];

  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();

    if (this.active) {
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal?.removeEventListener('abort', abort);
          resolve();
        };
        const abort = () => {
          this.waiting.splice(this.waiting.indexOf(start), 1);
          reject(signal?.reason);
        };
        this.waiting.push(start);
        signal?.addEventListener('abort', abort, { once: true });
      });
    } else {
      this.active = true;
    }

    return () => {
      const next = this.waiting.shift();
      if (next) next();
      else this.active = false;
    };
  }

  async run<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      signal?.throwIfAborted();
      const result = await operation();
      signal?.throwIfAborted();
      return result;
    } finally {
      release();
    }
  }
}
