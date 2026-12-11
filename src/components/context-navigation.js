// Navigate the current baseline's flagged paths without depending on file-tree filters.
export function contextNeighbors(paths, current) {
  const ordered = [...new Set(paths)].sort();
  if (!current) return { previous: null, next: ordered[0] || null };
  const previous = ordered.filter((path) => path < current).at(-1) || null;
  const next = ordered.find((path) => path > current) || null;
  return { previous, next };
}
