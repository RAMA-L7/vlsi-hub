// Real silicon bootstrap (src/bootstrapDemo.js) - delegates ensureDemoData()
// to ensureRealDataSeeded() so the app boots with real open-source Efabless
// Caravel Sky130 data instead of synthetic fixtures.

import { ensureRealDataSeeded, seedRealCaravelProject } from "./realData/caravelBootstrap.js";

export { seedRealCaravelProject, ensureRealDataSeeded };

/** Seed real Caravel Sky130 data when the workspace is uninitialized. */
export function ensureDemoData() {
  return ensureRealDataSeeded();
}
