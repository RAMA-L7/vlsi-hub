# Phase 9 Report - Ṛta External Tool Integration

> **VLSI Hub launches Ṛta. It does not own, embed, or synchronize with it.**

## 1. BASELINE (what existed before this phase)

Phase 8 shipped multi-run experiments (255/255 tests). The prior Phase 8
recommendation was "B. Ṛta constraint integration". The Ṛta product is a
separately deployed, independently meaningful Streamlit application. The old
`docs/rta-integration.md` described a *programmatic* request/response contract
as if Ṛta were an in-process module - an implementation nobody had validated.

## 2. OBJECTIVE (revised)

**Do not integrate Ṛta internally.** VLSI Hub is the central workspace; Ṛta
remains an independent specialized product. Deliver a small, deliberate
launch-only integration:

1. **Constraint Intelligence** entry in VLSI Hub navigation.
2. A proper Ṛta landing page (capability checklist, external badge, launch
   button in a new tab).
3. **No** duplicated SDC parsing, **no** API, **no** iframe, **no**
   authentication, **no** data synchronization, **no** contextual payload.
4. URL configurable in exactly one place (`VITE_RTA_URL` override supported).
5. Documentation of the product boundary + tests for the configuration.

This cancels the deep-integration plan from the previous phase report.

## 3. IMPLEMENTATION

### 3.1 External-tool config - `src/integrations/external-tools/` (new)

- **`rta.js`** (pure, node-testable) - `DEFAULT_RTA_URL` (the deployed
  Streamlit app), identity constants, `RTA_CAPABILITIES` checklist,
  `RTA_OPEN_TARGET="_blank"`, `RTA_OPEN_REL="noopener noreferrer"`,
  and `resolveRtaUrl({ explicit, envUrl })` with precedence
  **explicit → VITE_RTA_URL → default**. Blank values are ignored so an empty
  env var never produces a dead link.
- **`index.js`** - UI-facing facade: a single `RTA` object resolved once from
  `import.meta.env.VITE_RTA_URL` (Vite browser-only; the resolver stays pure).
  No component hard-codes a URL.

### 3.2 UI - `src/ConstraintIntelligencePage.jsx` (new)

Landing page wired into the sidebar (after SDC Tools):

- Identity card - Ṛta name, "External specialized tool" badge, capability
  checklist (coverage / clock / timing checks / readiness / findings).
- Primary action - `<a href={RTA.url} target="_blank" rel="noopener noreferrer">`
  plain external navigation; the VLSI Hub workspace is never left/lost.
- Boundary card - VLSI Hub owns run intelligence, Ṛta owns constraint
  intelligence, launch-only V1, configurable URL note.

### 3.3 Version

0.8.0 → **0.9.0** (`package.json`, README badge, sidebar, changelog).

## 4. TESTS

`tests/external-tools.test.js` - **9 new tests** (full suite **264/264 pass**,
build green). Coverage: default fallback; explicit-wins; env-wins;
blank-value safety; identity constants; capability checklist shape (non-empty,
unique); new-tab safety (`_blank` + `noopener noreferrer`); the `RTA` facade
shape; URL is always a usable https URL.

## 5. EXAMPLES (verified)

```text
$ node --test tests/external-tools.test.js
✔ rta: explicit URL wins over everything
✔ rta: env URL (VITE_RTA_URL) wins over the default
✔ rta: blank values are ignored, never produce a dead link
... 9/9 pass
```

Deployment override:

```bash
VITE_RTA_URL=https://my-mirror.example/rta npm run build
# → the Constraint Intelligence page launches the mirror, nothing else changes
```

## 6. LIMITATIONS (by design)

- No context is passed to Ṛta (no run id / SDC text). A future phase can add
  URL-based import **only when Ṛta supports it**.
- VLSI Hub cannot display Ṛta results in-app (no result exchange yet). The
  reference contract in `docs/rta-integration.md §4` is explicitly deferred.
- The deprecated in-app SDC checker/generator remain as-is - a convenience,
  not a claim of constraint intelligence.

## 7. NEXT PHASE - recommendation

The launch path is live and measurable. Next candidates, in order:

1. **A. Physical-design intelligence** (congestion/CTS/routing/DRC cross-stage
   correlation - V3 module map). Now that experiments exist, physical metrics
   can be ranked/grouped the same way.
2. **C. Experiment persistence** (winner history over time) - small, valuable
   follow-on to Phase 8.
3. **E. Observability of the Ṛta launch** - track clicks to validate usage
   before any deep integration.

Recommend **A**, with **C** as a quick win alongside it.

## 8. FILES

- New: `src/integrations/external-tools/{rta,index}.js`,
  `src/ConstraintIntelligencePage.jsx`, `tests/external-tools.test.js`,
  `docs/phase-9-report.md`.
- Modified: `src/App.jsx` (nav entry, v0.9.0, changelog),
  `docs/rta-integration.md` (rewritten - external boundary),
  `docs/DESIGN.md` (product boundary), `README.md` (feature section, related
  projects, roadmap), `package.json` (0.9.0).