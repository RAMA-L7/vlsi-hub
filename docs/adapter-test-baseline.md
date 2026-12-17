# Adapter Test Baseline

> Baseline captured before the Adapter & Parser Reliability phase. Do not update with "passing" results after fixes - this file records the *starting* state. The phase report lives in the final implementation report.

Captured: v0.7.0 prototype, single-file `src/App.jsx` (2,579 lines).

---

## Test infrastructure

- No test framework existed. A standalone Node harness was used to exercise the extracted parser functions (`parseLogText`, `parseTimingRpt`, `parseSDC`) against realistic inputs.
- No `test`, `lint`, or `type-check` scripts exist in `package.json`.

---

## Baseline results

### Unit/parser harness

| Suite | Passed | Failed |
|---|---|---|
| Log / timing / SDC behavioral tests | 25 | **2** |

Failures:

```text
FAIL: Genus error    - Genus log "Error   [ELAB-405]  msg" → 0 entries extracted
FAIL: Genus warning  - Genus log "Warning [OPT-110]  msg" → 0 entries extracted
```

### Tool-format probe (additional failures)

| Tool | Errors found | Warnings found | Notes |
|---|---|---|---|
| ICC2 | 1 | 1 | OK - but warning code `[PREF-231]` left inside message (not extracted) |
| Innovus | 1 | **0** | `**WARN:` lines silently dropped; `**ERROR: (CODE)` code not extracted |
| DC (multi) | 1 | 1 | Code `(OPT-007)` left inside message (trailing code not extracted) |
| PT (log) | 1 | 1 | OK |
| Genus | **0** | **0** | Complete miss |

### Timing report probes

| Case | Result |
|---|---|
| `Path 1: VIOLATED  Setup` headers | **1 of 2 paths parsed** (split regex only matches bare `Path 1`) |
| Paths without `Path N` headers | **1 of 3 paths parsed** |
| Header stats `WNS (VIOLATED) -0.321` | **WNS = 0** (regex requires `=`/`:`; `(VIOLATED)` qualifier breaks it) |

### Log stats probes

| Case | Result |
|---|---|
| `WNS (ns) -0.321` (DC report-style) | **not parsed** (same `=`/`:` requirement) |
| `Total cell count : 45231`, `Design area : 12450` | parsed OK |
| `WNS = -1.23` | parsed OK |

---

## Build status

```text
npm run build   → PASS (vite build)
  index-CXerJK5O.js   676.33 kB  (gzip 186.03 kB)
  warning: chunk > 500 kB (no code-splitting)
```

## Lint / type-check

```text
None configured. Not run.
```

## Contract mismatches (vs docs/adapters.md + docs/run-model.md)

| Contract requirement | Status |
|---|---|
| Adapters with `detect(input)` / `parse(input)` | **ABSENT** - parsers are ad-hoc functions, no adapter abstraction |
| `parse` never throws on malformed input | Not guaranteed (no try/catch, no warnings channel) |
| Tool detection as confidence probe | Not implemented (boolean `text.includes`) |
| Normalized metrics (`qor.*` / `physical.*` / `timing.*` / `signoff.*`) | **ABSENT** - flat `stats` object with tool-specific keys |
| No fabricated metrics | Partial - header `WNS` misparse silently returns `0` |
| `Issue.stableKey` | **ABSENT** |
| `TimingPath.stableKey` | **ABSENT** |
| Issue `toolCode` preserved | Partial - codes often left inside message text |
| SDC → Ṛta boundary | `parseSDC` lives in `App.jsx` with full rule logic; not under `integrations/`, unmarked |
| Source evidence preserved | Partial - `line_number` kept, no artifact/source refs |

## Known bugs carried into this phase (from v0.7.0 audit)

1. Genus `Error [CODE] msg` (no colon) - zero entries extracted
2. Innovus `**WARN:` keyword missed
3. Innovus `**ERROR: (CODE)` code not extracted (`()` vs `[]`)
4. DC trailing `(CODE)` in message not extracted
5. ICC2 `[CODE]` warning code left in message
6. Timing path split misses `Path 1: VIOLATED` headers
7. Header stats `WNS (VIOLATED) -0.321` → 0
8. `Path Type: max` reported as `max`, not normalized to `setup`
9. No stable keys for issues or timing paths