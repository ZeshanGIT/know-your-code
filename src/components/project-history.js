// Recency belongs to this browser, service and ledger; it never selects a project.
const key=(service,project)=>`review-tracker:${service}:${project.id}:${project.ledger_id}:opened-at`;
export function readOpenedAt(storage,service,project){
 try{const value=Number(storage?.getItem(key(service,project)));return Number.isSafeInteger(value)&&value>0&&value<=8640000000000000?value:null;}catch{return null;}
}
export function recordOpenedAt(storage,service,project,now=Date.now()){
 try{if(Number.isSafeInteger(now)&&now>0)storage?.setItem(key(service,project),String(now));}catch{}
}
export function sortProjects(projects,storage,service){
 return [...projects].sort((a,b)=>{
  const aa=readOpenedAt(storage,service,a),bb=readOpenedAt(storage,service,b);
  if(aa!==bb)return (bb||0)-(aa||0);
  return a.name.localeCompare(b.name,undefined,{sensitivity:'base'})||a.id.localeCompare(b.id);
 });
}
export function resolveProject(catalog,search,origin){
 const query=new URLSearchParams(search),explicit=query.get('project'),incoming=query.has('baseline');
 if(query.has('project')&&!explicit)return {id:null,error:'The linked project does not exist. Open a configured project from the service.'};
 if(query.has('highlight')&&!explicit)return {id:null,error:'Saved highlight links require an explicit project.'};
 if(incoming&&!explicit)return {id:null,error:'Review links require an explicit project. Open the correct project and create a fresh link.'};
 const id=explicit||null;
 const project=catalog.projects.find(p=>p.id===id);
 if(id&&!project)return {id:null,error:'The linked project does not exist. Open a configured project from the service.'};
 if(explicit&&(incoming||query.has('highlight')||query.has('ledger'))&&query.get('ledger')!==project.ledger_id)return {id:null,error:'This link refers to a different review ledger.'};
 return {id,error:''};
}
