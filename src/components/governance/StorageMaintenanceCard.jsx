// Compact Storage & Retention maintenance widget using getStorageStats() and
// pruneOrphanedBlobs() from src/storage/index.js.

import { useCallback, useEffect, useState } from "react";
import { HardDrive, Trash2, RefreshCw } from "lucide-react";
import { getStorageStats, pruneOrphanedBlobs } from "../../storage/index.js";

function fmtBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function StorageMaintenanceCard({ refreshKey = 0 }) {
  const [stats, setStats] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  const loadStats = useCallback(async () => {
    try {
      const s = await getStorageStats();
      setStats(s);
    } catch {
      // Storage stats are best-effort in UI
    }
  }, []);

  useEffect(() => {
    loadStats();
  }, [loadStats, refreshKey]);

  const handlePrune = async () => {
    setBusy(true);
    setNote(null);
    try {
      const res = await pruneOrphanedBlobs();
      await loadStats();
      setNote(
        res.deletedBlobs > 0
          ? `Pruned ${res.deletedBlobs} orphaned blob(s), reclaimed ${fmtBytes(res.reclaimedBytes)}.`
          : "No orphaned blobs found."
      );
    } catch (e) {
      setNote(e && e.message ? String(e.message) : "Prune failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ background: "var(--bg-card)", borderRadius: 12, border: "1px solid var(--border-color)", padding: "14px 18px", marginTop: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 8 }}>
        <HardDrive size={13} color="var(--text-muted)" />
        <span style={{ fontSize: 11, fontWeight: 700, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.8 }}>
          Storage &amp; Retention
        </span>
        <button onClick={loadStats} title="Refresh stats"
          style={{ marginLeft: "auto", border: "none", background: "none", cursor: "pointer", color: "var(--text-faint)", padding: 2 }}>
          <RefreshCw size={11} />
        </button>
      </div>

      {stats ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6, marginBottom: 10 }}>
          <div style={{ background: "var(--bg-subtle)", borderRadius: 7, padding: "6px 8px", textAlign: "center" }}>
            <div style={{ fontSize: 9, color: "var(--text-faint)", fontWeight: 700, textTransform: "uppercase" }}>Artifacts</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text-primary)", fontFamily: "monospace" }}>{stats.artifactCount}</div>
          </div>
          <div style={{ background: "var(--bg-subtle)", borderRadius: 7, padding: "6px 8px", textAlign: "center" }}>
            <div style={{ fontSize: 9, color: "var(--text-faint)", fontWeight: 700, textTransform: "uppercase" }}>Blobs</div>
            <div style={{ fontSize: 14, fontWeight: 700, color: "var(--text-primary)", fontFamily: "monospace" }}>
              {stats.blobCount}
              {stats.orphanedBlobCount > 0 && (
                <span style={{ fontSize: 9.5, color: "#633806", marginLeft: 3 }}>({stats.orphanedBlobCount})</span>
              )}
            </div>
          </div>
          <div style={{ background: "var(--bg-subtle)", borderRadius: 7, padding: "6px 8px", textAlign: "center" }}>
            <div style={{ fontSize: 9, color: "var(--text-faint)", fontWeight: 700, textTransform: "uppercase" }}>Size</div>
            <div style={{ fontSize: 13, fontWeight: 700, color: "var(--text-primary)", fontFamily: "monospace" }}>{fmtBytes(stats.sizeBytes)}</div>
          </div>
        </div>
      ) : (
        <div style={{ fontSize: 11, color: "var(--text-faint)", marginBottom: 8 }}>Loading storage stats...</div>
      )}

      <button onClick={handlePrune} disabled={busy}
        style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, padding: "6px 10px", borderRadius: 8, border: "1px solid var(--btn-secondary-border)", background: "var(--btn-secondary-bg)", color: "var(--btn-secondary-fg)", fontSize: 11, fontWeight: 600, cursor: busy ? "default" : "pointer" }}>
        <Trash2 size={12} /> {busy ? "Pruning..." : "Prune Orphaned Blobs"}
      </button>

      {note && (
        <div style={{ fontSize: 10.5, color: "var(--text-muted)", marginTop: 6, lineHeight: 1.4 }}>{note}</div>
      )}
    </div>
  );
}
