// Fix hints for known EDA message codes (moved out of the UI layer so parsed
// issues are self-contained and testable). Keys are the canonical codes used
// in docs/adapters.md §5.

export const FIX_HINTS = {
  "ELAB-302": "Cell reference not found. Check set_link_library includes all required .db files. Verify the referenced module is in your RTL source list.",
  "ELAB-405": "Design/module reference not found in the current scope. Verify the referenced module exists in your RTL source list and is not excluded by conditional compilation.",
  "OPT-001": "Setup timing constraint not met. Try compile_ultra -retime, check set_max_delay on false paths, and verify clock uncertainty values in your SDC.",
  "OPT-110": "High fanout net detected. Add buffer tree using insert_buffer or set set_max_fanout constraint. Common on reset/enable/clock-enable nets.",
  "TIM-104": "Hold violation. Insert DELAY_X1/X2 cells on short paths. Use set_multicycle_path for known multi-cycle paths. Do NOT loosen hold constraints.",
  "UID-95": "Undriven net. Run check_design -summary to find all undriven nets. Check RTL for missing port connections or incomplete always blocks.",
  "GEN-001": "Unresolved module. Verify HDL source list and set_hdl_search_path includes all directories.",
  "GEN-042": "Latch inferred - likely missing else branch in combinational always block. Use always_ff with synchronous reset to avoid latches.",
  "DRC-001": "DRC failure. Review metal spacing/width rules. Run signoff DRC with the correct rule deck for your process node.",
  "ROUTE-01": "Unrouted nets. Check for congestion hotspots and routing blockages. Adjust cell density or add routing channels.",
};