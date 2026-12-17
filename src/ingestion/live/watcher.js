// Watcher (docs/live-ingestion.md §1, §2) - pure ESM, no browser APIs.
//
// Polls a `source` abstraction ({ list, read }) on an interval and hands each
// snapshot to the session, which owns tracking/parsing/merging/persistence.
// Polls are explicit and awaitable so tests can drive them synchronously with a
// fake clock; the timer loop is only used in the browser.

export function createWatcher({ session, source, intervalMs = 1500, nowMs = Date.now }) {
  let timer = null;
  let running = false;
  const state = { pollCount: 0, lastPollAt: null, lastChangedAt: null, changes: [] };

  /** Run exactly one observation cycle. Deterministic for tests. */
  async function poll() {
    state.pollCount += 1;
    state.lastPollAt = nowMs();
    const snapshot = await source.list();
    const result = await session.processSnapshot(snapshot, nowMs());
    state.changes = result.changes || [];
    const anyReal = state.changes.some((c) => c.kind && c.kind !== "unchanged");
    if (anyReal) state.lastChangedAt = nowMs();
    return result;
  }

  function start() {
    if (running) return;
    running = true;
    const loop = async () => {
      if (!running) return;
      try {
        await poll();
      } catch (err) {
        session.onWatchError(err);
      }
      if (running) timer = setTimeout(loop, intervalMs);
    };
    timer = setTimeout(loop, 0);
  }

  function stop() {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return {
    poll,
    start,
    stop,
    get running() {
      return running;
    },
    state,
    source,
  };
}
