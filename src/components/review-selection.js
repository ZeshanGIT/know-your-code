// Summarize only eligible lines; signature unions can be discontiguous or overlap.
export function reviewSelection({mode,start,end,units,selected,eligible,lineCount}) {
 const allowed=new Set(eligible||[]);
 if(mode==='signatures') {
  const chosen=(selected||[]).map(ord=>(units||[]).find(unit=>unit.ord===ord));
  if(!chosen.length||chosen.some(unit=>!unit)) return {valid:false,count:0,signatureCount:0};
  const credited=chosen.map(unit=>(unit.lines||[]).filter(n=>allowed.has(n)));
  const count=new Set(credited.flat()).size;
  return {valid:credited.every(lines=>lines.length>0),count,signatureCount:chosen.length};
 }
 const a=Number(start),b=Number(end);
 if(start===''||end===''||!Number.isInteger(a)||!Number.isInteger(b)||a<1||b<a||b>lineCount) return {valid:false,count:0};
 const count=[...allowed].filter(n=>a<=n&&n<=b).length;
 return {valid:count>0,count,start:a,end:b};
}

// Generic pending resets review and the exact staging coverage atomically.
export function pendingMarkOptions(isGeneric,kind) {
 return isGeneric && kind==='pending' ? {clear_staging:true} : {};
}
export function pendingMarkMessage(result) {
 const message=`Returned ${result.marked} eligible lines to pending`;
 return result.unstaged_lines>0 ? `${message}; ${result.unstaged_lines} lines removed from staging` : message;
}
