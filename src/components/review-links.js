// Repeated file/lines pairs encode an ordered list of ranges across files.
export function parseReviewLink(search) {
 const params=new URLSearchParams(search), files=params.getAll('file'), groups=params.getAll('lines'), notes=params.getAll('note'), baseline=params.get('baseline');
 if(!files.length&&!groups.length&&!baseline) return null;
 if(!files.length || files.length!==groups.length || (notes.length && notes.length!==files.length) || !/^[1-9]\d*$/.test(baseline || '')) throw Error('Review link requires matching file and line entries and a baseline.');
 const targets=[];
 files.forEach((file,i)=>{
  if(!file)throw Error('Review link requires a file path.');
  groups[i].split(',').forEach(part=>{
   const match=/^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part.trim());
   if(!match)throw Error('Invalid line range in review link.');
   const start=Number(match[1]),end=Number(match[2] || match[1]);
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start)throw Error('Invalid line range in review link.');
   const target={file,start,end};if(notes[i])target.comment=notes[i];targets.push(target);
  });
 });
 return {baseline:Number(baseline),targets};
}
export function createReviewLink(base,file,baseline,ranges,identity=null){
 const url=new URL(base);url.search='';url.hash='';if(identity)for(const[k,v]of Object.entries(identity))if(v!=null)url.searchParams.set(k,String(v));url.searchParams.set('baseline',String(baseline));url.searchParams.set('file',file);url.searchParams.set('lines',ranges.map(([a,b])=>a===b?String(a):`${a}-${b}`).join(','));return url.toString();
}
export function storedHighlightLink(base, project, ledger, id) {
 const url=new URL(base);url.search='';url.hash='';
 url.searchParams.set('project',project);url.searchParams.set('ledger',ledger);url.searchParams.set('highlight',id);
 return url.toString();
}
export function storedHighlightTargets(record,project,baseline) {
 if(record.project_id!==project.id||record.ledger_id!==project.ledger_id)throw Error('This highlight set belongs to a different project or ledger.');
 if(!baseline||record.baseline!==baseline.id||record.commit_id!==baseline.commit_id)throw Error('This highlight set belongs to an earlier baseline. Its original locations are preserved; request a current link.');
 const targets=(record.highlights||[]).map(item=>{
  const end=item.end??item.start;
  if(typeof item.file!=='string'||!Number.isSafeInteger(item.start)||!Number.isSafeInteger(end)||item.start<1||end<item.start)throw Error('Stored highlight contains an invalid range.');
  return {...item,end};
 });
 return {baseline:record.baseline,targets,deleted:record.deleted||[],id:record.id||record.highlight_id};
}
