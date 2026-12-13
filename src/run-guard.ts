
export interface GuardedRun {
  id: string;
  running: boolean;
  /** A card is waiting on a person before this send starts: no run exists yet, and none is lost. */
  asking?: boolean;
  starting?: boolean;
}

export interface RunGuardDeps {
  /** The chats the page holds. */
  runs: () => Iterable<GuardedRun>;
  isActive: (id: string) => Promise<boolean>;
  stop: (id: string) => Promise<unknown>;
  /** End this chat's run on screen. */
  settle: (id: string) => void;
}

export interface RunGuardTimings {
  pollMs: number;
  strikes: number;
  stopPollMs: number;
  /** Stop checks give up after this long. */
  stopGiveUpMs: number;
}

export const DEFAULT_TIMINGS: RunGuardTimings = {
  pollMs: 5_000,
  strikes: 3,
  stopPollMs: 2_000,
  stopGiveUpMs: 90_000
};

export function createRunGuard(deps: RunGuardDeps, timings: RunGuardTimings = DEFAULT_TIMINGS) {
  const strikes = new Map<string, number>();
  const stopWatches = new Map<string, ReturnType<typeof setInterval>>();
  let poll: ReturnType<typeof setInterval> | undefined;

  const find = (id: string) => {
    for (const run of deps.runs()) if (run.id === id) return run;
    return undefined;
  };

  async function checkAll() {
    for (const run of Array.from(deps.runs())) {
      if (!run.running || run.asking || run.starting) {
        strikes.delete(run.id);
        continue;
      }
      const alive = await deps.isActive(run.id).catch(() => true);
      if (alive || !run.running) {
        strikes.delete(run.id);
        continue;
      }
      const count = (strikes.get(run.id) ?? 0) + 1;
      strikes.set(run.id, count);
      if (count >= timings.strikes) {
        strikes.delete(run.id);
        deps.settle(run.id);
      }
    }
  }

  return {
    /** Start the always-on check. */
    start() {
      if (poll === undefined) poll = setInterval(() => void checkAll(), timings.pollMs);
    },

    /** Stop the always-on check (tests). */
    dispose() {
      if (poll !== undefined) clearInterval(poll);
      poll = undefined;
      for (const timer of stopWatches.values()) clearInterval(timer);
      stopWatches.clear();
    },

    /** Stop was pressed in this chat. */
    stopPressed(id: string) {
      if (stopWatches.has(id)) return;
      const startedAt = Date.now();
      let missing = 0;
      const timer = setInterval(() => {
        const run = find(id);
        if (!run || !run.running || Date.now() - startedAt > timings.stopGiveUpMs) {
          clearInterval(timer);
          stopWatches.delete(id);
          return;
        }
        void deps
          .isActive(id)
          .catch(() => true)
          .then((alive) => {
            if (!run.running) return;
            if (alive) {
              missing = 0;
              void deps.stop(id).catch(() => {});
              return;
            }
            missing += 1;
            if (missing >= 2) {
              clearInterval(timer);
              stopWatches.delete(id);
              deps.settle(id);
            }
          });
      }, timings.stopPollMs);
      stopWatches.set(id, timer);
    },

    /**
     * A new run started in this chat. The Stop watch asks after the chat, not
     * the run, so a watch left from the run before saw this one running and
     * stopped it too: Stop, then a new message within one check, and the new
     * run died two seconds in. A new run starts with no Stop pending.
     */
    runStarted(id: string) {
      const timer = stopWatches.get(id);
      if (timer !== undefined) clearInterval(timer);
      stopWatches.delete(id);
      strikes.delete(id);
    },

    /** One pass of the always-on check, for tests. */
    checkNow: checkAll
  };
}
