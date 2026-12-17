// Flows store (docs/run-model.md §3). A flow is the ordered stage sequence of
// a block. Stage records carry baselineRunId / targetRunId refs that the
// baseline + QoR target stores also mirror (see baselines.js, targets.js).

import { withStore, storeGet, storeGetAllIndex, storePut, storeDelete } from "./db.js";
import { newId } from "./ids.js";
import { StorageError, ERROR_CODES } from "./errors.js";

export const STAGE_KINDS = ["rtl", "synthesis", "floorplan", "placement", "cts", "routing", "sta", "signoff"];

function now() {
  return new Date().toISOString();
}

export async function getFlowForBlock(blockId) {
  const flows = await withStore("flows", "readonly", (s) => storeGetAllIndex(s, "blockId", blockId));
  return flows[0] || null;
}

/** Get or create the flow for a block, ensuring `kind` appears in its stages. */
export async function ensureFlowStage(blockId, kind) {
  let flow = await getFlowForBlock(blockId);
  if (!flow) {
    flow = {
      id: newId("flow"),
      blockId,
      stages: [],
      createdAt: now(),
    };
  }
  if (!flow.stages.some((s) => s.kind === kind)) {
    flow.stages = [
      ...flow.stages,
      {
        id: newId("stage"),
        flowId: flow.id,
        kind,
        order: flow.stages.length,
        baselineRunId: undefined,
        targetRunId: undefined,
      },
    ];
  }
  await withStore("flows", "readwrite", (s) => storePut(s, flow));
  return flow;
}

export async function getFlow(id) {
  const record = await withStore("flows", "readonly", (s) => storeGet(s, id));
  if (!record) throw new StorageError(ERROR_CODES.NOT_FOUND, `Flow not found: ${id}`, { operation: "getFlow" });
  return record;
}

export async function listFlowsByBlock(blockId) {
  return withStore("flows", "readonly", (s) => storeGetAllIndex(s, "blockId", blockId));
}

export async function updateFlow(flow) {
  if (!flow || !flow.id) throw new StorageError(ERROR_CODES.VALIDATION, "flow.id is required", { operation: "updateFlow" });
  await withStore("flows", "readwrite", (s) => storePut(s, flow));
  return flow;
}

export async function deleteFlow(id) {
  return withStore("flows", "readwrite", (s) => storeDelete(s, id));
}

/** Set Stage.baselineRunId on the block's flow (used by baselines.js). */
export async function setStageBaseline(blockId, kind, runId) {
  const flow = await ensureFlowStage(blockId, kind);
  flow.stages = flow.stages.map((s) => (s.kind === kind ? { ...s, baselineRunId: runId } : s));
  return updateFlow(flow);
}

export async function clearStageBaseline(blockId, kind) {
  const flow = await getFlowForBlock(blockId);
  if (!flow) return null;
  flow.stages = flow.stages.map((s) => (s.kind === kind ? { ...s, baselineRunId: undefined } : s));
  return updateFlow(flow);
}