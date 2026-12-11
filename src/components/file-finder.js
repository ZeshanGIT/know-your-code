// Display aliases never replace the canonical ledger path.
export function displayFilePath(file, labels={}) {
 const id=file.source_id || file.path.split('/')[0];
 const relative=file.repo_path || file.path.slice(id.length+1);
 return labels[id] && relative ? `${labels[id]}/${relative}` : file.path;
}
export function parseFileQuery(value) {
 let path=value.trim().replaceAll('\\','/').replace(/^\.\//,'');
 const colon=path.lastIndexOf(':');
 if(colon<0 || (colon===1 && /^[A-Za-z]:\//.test(path))) return {path,start:null,end:null,error:''};
 const suffix=path.slice(colon+1),match=/^(\d+)(?:-(\d+))?$/.exec(suffix);
 if(!match)return {path:'',start:null,end:null,error:'Use a line number or range, such as :67 or :67-80.'};
 const start=Number(match[1]),end=Number(match[2] || match[1]);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<1||end<start)return {path:'',start:null,end:null,error:'Enter a valid positive line range.'};
 path=path.slice(0,colon);return {path,start,end,error:''};
}
function subsequence(query,value){let at=0;for(const char of value)if(char===query[at])at++;return at===query.length;}
export function findFiles(files,query,labels={},limit=60) {
 const rawNeedle=query.trim(),needle=rawNeedle.toLocaleLowerCase(),displayCounts=new Map();
 for(const file of files){const display=displayFilePath(file,labels);displayCounts.set(display,(displayCounts.get(display)||0)+1);}
 return files.map(file=>{
  const display=displayFilePath(file,labels),canonical=file.path,repo=file.repo_path || canonical;
  const paths=[display,canonical,repo].map(value=>value.toLocaleLowerCase());
  const basename=repo.split('/').pop().toLocaleLowerCase();let rank=99;
  if(!needle)rank=8;
  else if([display,canonical,repo].includes(rawNeedle))rank=0;
  else if(repo.split('/').pop()===rawNeedle)rank=1;
  else if(paths.includes(needle))rank=2;
  else if(basename===needle)rank=3;
  else if(paths.some(value=>value.startsWith(needle)))rank=4;
  else if(basename.startsWith(needle))rank=5;
  else if(paths.some(value=>value.includes(needle)))rank=6;
  else if(paths.some(value=>subsequence(needle,value)))rank=7;
  return {file,display,rank,ambiguous:displayCounts.get(display)>1};
 }).filter(item=>item.rank<99).sort((a,b)=>a.rank-b.rank || a.display.localeCompare(b.display) || a.file.path.localeCompare(b.file.path)).slice(0,limit);
}
