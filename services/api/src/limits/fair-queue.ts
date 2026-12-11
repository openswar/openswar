// SPDX-License-Identifier: AGPL-3.0-or-later
// Fair queuing of inference requests on one API replica (E5).
//
// `capacity` requests run at once. The rest wait, grouped by workspace; when a slot frees,
// the waiting workspace with the fewest requests running goes next (ties in round-robin
// order), so one busy workspace cannot starve the others. Within a workspace, first come,
// first served. A request that waits longer than `maxWaitMs`, or arrives when its workspace
// already has `maxQueuedPerGroup` waiting, is turned away.

export class QueueRejectedError extends Error {
  constructor(
    readonly reason: "full" | "timeout" | "aborted",
    message: string,
  ) {
    super(message);
    this.name = "QueueRejectedError";
  }
}

export interface FairQueueOptions {
  /** Requests running at once on this replica. */
  capacity: number;
  /** Longest wait before a request is turned away. */
  maxWaitMs: number;
  /** Waiting requests per group; more are turned away at once. */
  maxQueuedPerGroup: number;
}

interface Waiter {
  group: string;
  grant: (release: () => void) => void;
  reject: (error: QueueRejectedError) => void;
  timer: NodeJS.Timeout;
}

export interface QueueStats {
  capacity: number;
  running: number;
  waiting: number;
  groups: { group: string; running: number; waiting: number }[];
}

export class FairQueue {
  private readonly running = new Map<string, number>();
  private readonly waiting = new Map<string, Waiter[]>();
  /** Groups with waiters, in round-robin order. */
  private ring: string[] = [];
  private total = 0;

  constructor(readonly options: FairQueueOptions) {}

  /**
   * Waits for a slot and resolves with its release function (safe to call twice).
   * Rejects with QueueRejectedError when the group's backlog is full, the wait times out,
   * or `signal` aborts.
   */
  acquire(group: string, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new QueueRejectedError("aborted", "The request was cancelled."));
    }
    if (this.hasRoom()) {
      return Promise.resolve(this.start(group));
    }
    const queue = this.waiting.get(group) ?? [];
    if (queue.length >= this.options.maxQueuedPerGroup) {
      return Promise.reject(
        new QueueRejectedError(
          "full",
          `This workspace already has ${queue.length} requests waiting for capacity.`,
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        group,
        grant: resolve,
        reject,
        timer: setTimeout(() => {
          this.remove(waiter);
          reject(
            new QueueRejectedError(
              "timeout",
              `No capacity became free within ${Math.round(this.options.maxWaitMs / 1000)} seconds.`,
            ),
          );
        }, this.options.maxWaitMs),
      };
      waiter.timer.unref?.();
      signal?.addEventListener(
        "abort",
        () => {
          if (this.remove(waiter)) {
            clearTimeout(waiter.timer);
            reject(new QueueRejectedError("aborted", "The request was cancelled."));
          }
        },
        { once: true },
      );
      queue.push(waiter);
      if (!this.waiting.has(group)) {
        this.waiting.set(group, queue);
        this.ring.push(group);
      }
      this.drain();
    });
  }

  /** Whether a request arriving now would start without waiting. */
  hasRoom(): boolean {
    return this.total < this.options.capacity && !this.ring.length;
  }

  stats(): QueueStats {
    const groups = new Set([...this.running.keys(), ...this.waiting.keys()]);
    return {
      capacity: this.options.capacity,
      running: this.total,
      waiting: [...this.waiting.values()].reduce((n, q) => n + q.length, 0),
      groups: [...groups]
        .map((group) => ({
          group,
          running: this.running.get(group) ?? 0,
          waiting: this.waiting.get(group)?.length ?? 0,
        }))
        .sort((a, b) => b.running + b.waiting - (a.running + a.waiting)),
    };
  }

  private start(group: string): () => void {
    this.total++;
    this.running.set(group, (this.running.get(group) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.total--;
      const n = (this.running.get(group) ?? 1) - 1;
      if (n > 0) this.running.set(group, n);
      else this.running.delete(group);
      this.drain();
    };
  }

  private drain() {
    while (this.total < this.options.capacity && this.ring.length) {
      // The group with the fewest running; the earliest in the ring on ties.
      let pick = 0;
      for (let i = 1; i < this.ring.length; i++) {
        const g = this.ring[i] as string;
        if ((this.running.get(g) ?? 0) < (this.running.get(this.ring[pick] as string) ?? 0)) {
          pick = i;
        }
      }
      const group = this.ring[pick] as string;
      const queue = this.waiting.get(group) as Waiter[];
      const waiter = queue.shift() as Waiter;
      // Served groups go to the back of the ring.
      this.ring.splice(pick, 1);
      if (queue.length) this.ring.push(group);
      else this.waiting.delete(group);
      clearTimeout(waiter.timer);
      waiter.grant(this.start(group));
    }
  }

  private remove(waiter: Waiter): boolean {
    const queue = this.waiting.get(waiter.group);
    const i = queue?.indexOf(waiter) ?? -1;
    if (!queue || i < 0) return false;
    queue.splice(i, 1);
    if (!queue.length) {
      this.waiting.delete(waiter.group);
      this.ring = this.ring.filter((g) => g !== waiter.group);
    }
    return true;
  }
}
