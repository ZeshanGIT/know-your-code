export const VISIBILITY_ORDER=['pub','pub(crate)','pub(super)','pub(in …)','private','trait-impl','inherited'];

export function visibilityKey(visibility){
 return String(visibility||'').startsWith('pub(in ')?'pub(in …)':visibility;
}

export function filterUnits(units, visibility='all'){
 if(!visibility || visibility==='all') return units;
 const byOrd=new Map(units.map(unit=>[unit.ord,unit]));
 const keep=new Set();
 for(const unit of units){
  if(visibilityKey(unit.visibility)!==visibility && unit.visibility!==visibility) continue;
  let current=unit;
  const seen=new Set();
  while(current && !seen.has(current.ord)){
   seen.add(current.ord); keep.add(current.ord);
   current=current.parent==null?null:byOrd.get(current.parent);
  }
 }
 return units.filter(unit=>keep.has(unit.ord));
}

export function groupUnits(units){
 const groups=new Map();
 for(const unit of units){
  const key=visibilityKey(unit.visibility);
  if(!groups.has(key)) groups.set(key,[]);
  groups.get(key).push(unit);
 }
 return [...groups.keys()].sort((a,b)=>{
  const ai=VISIBILITY_ORDER.indexOf(a), bi=VISIBILITY_ORDER.indexOf(b);
  return (ai<0?VISIBILITY_ORDER.length:ai)-(bi<0?VISIBILITY_ORDER.length:bi) || a.localeCompare(b);
 }).map(visibility=>({visibility,units:groups.get(visibility)}));
}

export function unitDepth(unit, units){
 const byOrd=new Map(units.map(item=>[item.ord,item]));
 let depth=0, parent=unit.parent, guard=0;
 while(parent!=null && byOrd.has(parent) && guard++<32){depth+=1; parent=byOrd.get(parent).parent}
 return depth;
}

function creditedLines(unit, eligible){
 const allow=eligible==null?null:(eligible instanceof Set?eligible:new Set(eligible));
 const lines=[];
 const seen=new Set();
 for(const value of unit?.lines||[]){
  const n=typeof value==='number'?value:Number(value);
  if(!Number.isInteger(n)||seen.has(n)) continue;
  if(allow&&!allow.has(n)) continue;
  seen.add(n);
  lines.push(n);
 }
 return lines;
}

function mergedRanges(staged, baseline, path){
 const raw=[];
 for(const item of staged||[]){
  if(!item||item.baseline!==baseline||item.path!==path) continue;
  const start=Number(item.start), end=Number(item.end);
  if(!Number.isFinite(start)||!Number.isFinite(end)) continue;
  raw.push([Math.min(start,end), Math.max(start,end)]);
 }
 raw.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
 const merged=[];
 for(const range of raw){
  const last=merged[merged.length-1];
  if(last&&range[0]<=last[1]+1) last[1]=Math.max(last[1], range[1]);
  else merged.push(range);
 }
 return merged;
}

export function signatureStage(unit, scope={}){
 const lines=creditedLines(unit, scope.eligible);
 const ranges=mergedRanges(scope.staged, scope.baseline, scope.path);
 const covered=lines.filter(n=>ranges.some(([start,end])=>start<=n&&n<=end));
 const state=unit?.state??null;
 if(!lines.length||!covered.length) return {state,coverage:'none',label:null,covered:covered.length,credited:lines.length};
 if(covered.length===lines.length) return {state,coverage:'full',label:'Staged',covered:covered.length,credited:lines.length};
 return {state,coverage:'partial',label:'Partly staged',covered:covered.length,credited:lines.length};
}
