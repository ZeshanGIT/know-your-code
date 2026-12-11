export function newClientUuid(cryptoProvider = globalThis.crypto) {
  if (cryptoProvider?.randomUUID) return cryptoProvider.randomUUID();
  if (!cryptoProvider?.getRandomValues) throw new Error("Secure random IDs are unavailable in this browser.");
  const bytes = cryptoProvider.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(v => v.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
// Stable across retries and browser reloads; the original draft is never changed.
export function legacyAnnotationId(storagePrefix, draft) {
  const input = JSON.stringify([storagePrefix, draft.id, draft.baseline ?? draft.snapshot, draft.path, draft.start, draft.end, draft.commit]);
  let a = 2166136261, b = 2246822519;
  for (let i = 0; i < input.length; i++) {
    a = Math.imul(a ^ input.charCodeAt(i), 16777619);
    b = Math.imul(b ^ input.charCodeAt(i), 3266489917);
  }
  return `legacy_${(a >>> 0).toString(16)}_${(b >>> 0).toString(16)}`;
}
export function annotationRanges(record) {
  return (record.ranges || []).map(([a,b]) => a === b ? `${a}` : `${a}–${b}`).join(', ');
}

export function readLegacyDraftSources(storage, prefix) {
  const sources=[];
  const add=(name,raw,rowsRaw=raw)=>{
    if(raw===null || raw===undefined)return;
    let rows=[];try { const value=JSON.parse(rowsRaw); if(Array.isArray(value))rows=value.filter(row=>row && typeof row==='object' && typeof row.path==='string' && Number.isInteger(row.start) && Number.isInteger(row.end) && (row.comment===undefined || typeof row.comment==='string')); } catch {}
    sources.push({name,raw,rows});
  };
  try {
    add(`${prefix}-comments`,storage.getItem(`${prefix}-comments`));
    add(`${prefix}-legacy-unresolved-drafts`,storage.getItem(`${prefix}-legacy-unresolved-drafts`));
  } catch {}
  return sources;
}

export function annotationSelectionValid({mode, start, end, lineCount, signatureValid}) {
  if (mode === 'signatures') return Boolean(signatureValid);
  const a=Number(start), b=Number(end);
  return start !== '' && end !== '' && Number.isInteger(a) && Number.isInteger(b) && a >= 1 && b >= a && b <= lineCount;
}
