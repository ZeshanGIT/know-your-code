// All rectangles use viewport coordinates; returned coordinates are reader-relative.
export function placeSelectionBar(reader, anchor, bar, { gap = 8, anchorFraction = 0.5, viewportWidth = globalThis.innerWidth || reader?.right || 0, viewportLeft = 0, viewportRight = viewportWidth, dock = false } = {}) {
  const margin = 8;
  if (!reader) return { mode: "dock" };
  const maxWidth = Math.max(0, viewportRight - viewportLeft - 2 * margin);
  const maxHeight = Math.max(0, reader.height - 2 * margin);
  if (!maxWidth || !maxHeight) return { mode: "dock" };
  const width = Math.min(bar.width, maxWidth);
  const height = Math.min(bar.height, maxHeight);
  const fraction = Number.isFinite(anchorFraction) ? anchorFraction : 0.5;
  const left = Math.min(viewportRight - width - margin, Math.max(viewportLeft + margin, viewportWidth * fraction - width / 2)) - reader.left;
  const preferredTop = (dock || !anchor) ? reader.height - height - margin : anchor.bottom - reader.top + gap;
  const top = Math.min(Math.max(margin, preferredTop), reader.height - height - margin);
  const edge = !anchor ? null : anchor.bottom <= reader.top ? "top" : anchor.top >= reader.bottom ? "bottom" : null;
  return { mode: edge ? "edge" : "anchored", ...(edge ? { edge } : {}), left, top, maxWidth, maxHeight };
}

// Center is expressed in layout-viewport coordinates, while clipping respects
// the visible viewport. Snap only within 14 CSS pixels of the midpoint.
export function toolbarFractionAt(center, width, viewportWidth, viewportLeft = 0, viewportRight = viewportWidth) {
  const middle = viewportWidth / 2;
  const target = Math.abs(center - middle) <= 14 ? middle : center;
  const half = Math.min(width, Math.max(0, viewportRight - viewportLeft - 16)) / 2;
  const clamped = Math.min(viewportRight - 8 - half, Math.max(viewportLeft + 8 + half, target));
  return Math.min(0.999999, Math.max(0.000001, clamped / viewportWidth));
}

export function selectionIdentity({
  service, project, ledger, baseline, revision, path, mode, start, end,
  units, eligible, configDigest, actor, note,
}) {
  return JSON.stringify({
    service: service || null,
    project: project || null,
    ledger: ledger || null,
    baseline,
    revision,
    path,
    mode,
    start,
    end,
    units: [...(units || [])].sort((a, b) => a - b),
    eligible: [...(eligible || [])].sort((a, b) => a - b),
    configDigest,
    actor,
    note,
  });
}

// Editor navigation targets the active selected endpoint, never a bounding union.
export function selectionEditorLine({ mode, anchor, start, end, selected = [], units = [], eligible = [] }) {
  if (mode !== "signatures") {
    return anchor?.mode === "lines" && start <= anchor.value && anchor.value <= end
      ? anchor.value : start;
  }
  const ordinal = anchor?.mode === "signatures" && selected.includes(anchor.value)
    ? anchor.value : selected[selected.length - 1];
  const unit = units.find((item) => item.ord === ordinal);
  const allowed = new Set(eligible);
  return unit?.lines?.filter((line) => allowed.has(line)).sort((a, b) => a - b)[0];
}
