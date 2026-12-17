import { useState, useRef, useEffect, useMemo, useCallback } from "react";

function colStyle(col) {
  const align = col.align || "left";
  const base = {
    boxSizing: "border-box",
    padding: "0 10px",
    textAlign: align,
    display: "flex",
    alignItems: "center",
    justifyContent: align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start",
    overflow: "hidden",
    minWidth: col.minWidth ?? 60,
  };
  if (col.width !== undefined) {
    return { ...base, width: col.width, flex: col.flex ? col.flex : "0 0 auto" };
  }
  return { ...base, flex: col.flex ?? 1 };
}

/**
 * Lightweight, dependency-free, accessible virtualized table component.
 * Renders only visible rows plus an overscan buffer so 50,000+ rows scroll smoothly.
 */
export default function VirtualTable({
  rows = [],
  columns = [],
  rowHeight = 36,
  height = 380,
  onRowClick,
  selectedKey,
  getRowKey,
  emptyMessage = "No rows to display.",
  overscan = 6,
  headerHeight = 34,
  ariaLabel = "Data table",
  style = {},
}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeCols = Array.isArray(columns) ? columns : [];
  const scrollRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(() => Math.max(rowHeight, height - headerHeight));

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const measure = () => {
      const h = Math.max(rowHeight, (el.clientHeight || height) - headerHeight);
      setViewportHeight(h);
    };
    measure();
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
    return undefined;
  }, [height, headerHeight, rowHeight]);

  const totalBodyHeight = safeRows.length * rowHeight;
  const maxScrollTop = Math.max(0, totalBodyHeight - viewportHeight);
  const effectiveScrollTop = Math.min(scrollTop, maxScrollTop);

  const startIndex = Math.max(0, Math.floor(effectiveScrollTop / rowHeight) - overscan);
  const visibleCount = Math.ceil(viewportHeight / rowHeight) + overscan * 2;
  const endIndex = Math.min(safeRows.length, startIndex + visibleCount);

  const visibleRows = useMemo(
    () => safeRows.slice(startIndex, endIndex),
    [safeRows, startIndex, endIndex]
  );

  const handleScroll = useCallback((e) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const resolveKey = useCallback(
    (row, idx) => {
      if (typeof getRowKey === "function") return getRowKey(row, idx);
      if (row && (row.id !== undefined || row.key !== undefined || row.stableKey !== undefined)) {
        return row.id ?? row.key ?? row.stableKey;
      }
      return idx;
    },
    [getRowKey]
  );

  if (safeRows.length === 0) {
    return (
      <div
        role="status"
        style={{
          border: "1px solid #e5e7eb",
          borderRadius: 8,
          background: "#f9fafb",
          color: "#9ca3af",
          fontSize: 12,
          padding: "18px 14px",
          textAlign: "center",
          ...style,
        }}
      >
        {emptyMessage}
      </div>
    );
  }

  const containerHeight = Math.min(height, headerHeight + totalBodyHeight + 2);

  return (
    <div
      ref={scrollRef}
      role="table"
      aria-label={ariaLabel}
      aria-rowcount={safeRows.length + 1}
      onScroll={handleScroll}
      style={{
        height: containerHeight,
        overflowY: "auto",
        overflowX: "auto",
        border: "1px solid #e5e7eb",
        borderRadius: 8,
        background: "#fff",
        position: "relative",
        fontSize: 11.5,
        ...style,
      }}
    >
      <div style={{ minWidth: "100%", width: "max-content" }}>
        <div role="rowgroup" style={{ position: "sticky", top: 0, zIndex: 2 }}>
          <div
            role="row"
            aria-rowindex={1}
            style={{
              display: "flex",
              alignItems: "center",
              height: headerHeight,
              background: "#f9fafb",
              borderBottom: "1px solid #e5e7eb",
              fontSize: 10,
              fontWeight: 700,
              color: "#6b7280",
              textTransform: "uppercase",
              letterSpacing: 0.5,
              boxSizing: "border-box",
            }}
          >
            {safeCols.map((col, cIdx) => (
              <div
                key={col.key || cIdx}
                role="columnheader"
                style={colStyle(col)}
                title={typeof col.label === "string" ? col.label : undefined}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {col.label ?? col.header ?? col.key}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div
          role="rowgroup"
          style={{
            position: "relative",
            height: totalBodyHeight,
            width: "100%",
          }}
        >
          {visibleRows.map((row, offset) => {
            const idx = startIndex + offset;
            const key = resolveKey(row, idx);
            const isSelected = selectedKey !== undefined && selectedKey !== null && key === selectedKey;
            const clickable = typeof onRowClick === "function";
            return (
              <div
                key={key}
                role="row"
                aria-rowindex={idx + 2}
                aria-selected={clickable ? isSelected : undefined}
                tabIndex={clickable ? 0 : undefined}
                onClick={clickable ? () => onRowClick(row, idx) : undefined}
                onKeyDown={
                  clickable
                    ? (e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onRowClick(row, idx);
                        }
                      }
                    : undefined
                }
                style={{
                  position: "absolute",
                  top: idx * rowHeight,
                  left: 0,
                  right: 0,
                  height: rowHeight,
                  display: "flex",
                  alignItems: "center",
                  boxSizing: "border-box",
                  borderBottom: "1px solid #f3f4f6",
                  background: isSelected ? "#EFF6FF" : idx % 2 === 1 ? "#fafbfc" : "#ffffff",
                  boxShadow: isSelected ? "inset 3px 0 0 #378ADD" : undefined,
                  cursor: clickable ? "pointer" : "default",
                  outline: "none",
                }}
              >
                {safeCols.map((col, cIdx) => {
                  const content =
                    typeof col.render === "function"
                      ? col.render(row, idx)
                      : row && col.key
                        ? row[col.key] ?? "-"
                        : "-";
                  return (
                    <div key={col.key || cIdx} role="cell" style={colStyle(col)}>
                      {content}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
