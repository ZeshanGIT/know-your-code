export const TOOLBAR_ACTIONS = ["human", "stage", "annotation", "open-review", "copy", "open-live", "deferred", "pending"];
export const DEFAULT_PINNED = ["human", "stage", "annotation", "open-review"];
export const toolbarPreferenceKey = (prefix) => `${prefix}-selection-toolbar-v1`;

export function normalizeToolbarPreferences(value) {
  if (!value || value.version !== 1 || !Array.isArray(value.pinned)) return [...DEFAULT_PINNED];
  return [...new Set(value.pinned.filter((id) => TOOLBAR_ACTIONS.includes(id)))];
}
export function loadToolbarPreferences(storage, prefix) {
  try { return normalizeToolbarPreferences(JSON.parse(storage.getItem(toolbarPreferenceKey(prefix)))); }
  catch { return [...DEFAULT_PINNED]; }
}
export function saveToolbarPreferences(storage, prefix, pinned) {
  try { storage.setItem(toolbarPreferenceKey(prefix), JSON.stringify({ version: 1, pinned: normalizeToolbarPreferences({ version: 1, pinned }) })); return true; }
  catch { return false; }
}
export function moveToolbarAction(pinned, id, direction) {
  const result = [...pinned];
  const index = result.indexOf(id);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= result.length || Math.abs(direction) !== 1) return result;
  [result[index], result[next]] = [result[next], result[index]];
  return result;
}
