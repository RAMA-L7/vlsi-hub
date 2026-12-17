// Fixture source (docs/live-ingestion.md §12) - a deterministic in-memory
// "directory" that replays tests/fixtures/live/run-stream/stream.json. Used by
// the demo live stream and by tests so the full pipeline runs with zero network
// and zero fake timers. Purely a source implementation; the engine never knows.

export function createFixtureSource(stream) {
  const steps = (stream && stream.steps) || stream || [];
  let stepIndex = 0;
  const current = new Map();

  function materialize(index) {
    current.clear();
    const step = steps[Math.min(index, steps.length - 1)] || {};
    const files = step.files || {};
    for (const [name, content] of Object.entries(files)) current.set(name, content);
  }
  materialize(0);

  function entry(name, content) {
    const bytes = new TextEncoder().encode(content);
    return {
      key: name,
      name,
      size: bytes.byteLength,
      // Deterministic synthetic mtime: changes every step so a file with new
      // content is always re-read; a file with IDENTICAL content classifies
      // unchanged after read (honest, cheap).
      lastModified: stepIndex * 1000,
    };
  }

  return {
    type: "directory",
    get step() { return stepIndex; },
    get stepCount() { return steps.length; },
    atEnd() { return stepIndex >= steps.length - 1; },
    advance() {
      if (stepIndex < steps.length - 1) {
        stepIndex += 1;
        materialize(stepIndex);
      }
      return stepIndex;
    },
    setStep(index) {
      stepIndex = Math.min(Math.max(0, index), steps.length - 1);
      materialize(stepIndex);
      return stepIndex;
    },
    list() {
      return [...current.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([name, content]) => entry(name, content));
    },
    read(key, { start = 0, end } = {}) {
      const content = current.get(key);
      if (content === undefined) return Promise.resolve(new Uint8Array(0));
      const bytes = new TextEncoder().encode(content);
      const s = Math.max(0, start);
      const e = end === undefined ? bytes.byteLength : Math.min(end, bytes.byteLength);
      return Promise.resolve(s >= e ? new Uint8Array(0) : bytes.slice(s, e));
    },
  };
}
