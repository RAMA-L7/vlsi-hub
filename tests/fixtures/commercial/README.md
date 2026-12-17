# Real Commercial EDA Test Corpus (`tests/fixtures/commercial`)

These files are real tool-emitted reports and logs sourced from public academic-PDK repositories on GitHub strictly for regression testing `src/adapters/*` and multi-artifact `ingestRun` in `tests/real-commercial.test.js`. They are **not** loaded into the browser workspace UI.

## Provenance

- **`dc/`** (`qor.rpt`, `timing.rpt`, `power.rpt`): Synopsys Design Compiler W-2024.09 on SAED32 (`Nisarg-Adhvaryu/Synchronous_FIFO_RTL_to_GDSII`).
- **`primetime/`** (`caravel_min_timing.rpt` - trimmed to first 20 full `Startpoint:` paths to keep git lean): Synopsys PrimeTime T-2022.03-SP3 on Caravel (`kanndil/PathView`).
- **`genus/`** (`qor.rpt`, `timing.rpt`, `power.rpt`) & **`innovus/`** (`summary.rpt`, `timing_setup_ss.rpt`, `power_tt.rpt`, `verify_drc.rpt`, `verify_antenna.rpt`, `innovus.log`): Cadence Genus 21.14 / Innovus 21.15 on GPDK045 systolic array (`SreeHarshaMS/int8-systolic-array`).
- **`tempus/`** (`signoff.summary`) & **`calibre/`** (`drc_baseline.summary`, `drc_fixed.summary`): Cadence Tempus `signoffTimeDesign` and Siemens Calibre DRC summaries on FreePDK45 (`TrSonHien/Hearing-Aid-ASIC-Backend-Implementation`).
