// Progress is weighted by eligible lines, not by number of files.
export function buildFileTree(files, filter = '', sourceLabels = {}) {
 const root={children:new Map(),total:0,reviewed:0,changed:0};
 const query=filter.trim().toLowerCase();
 for (const file of files) {
  const parts=file.path.split('/'); let node=root;
  for (const [i,name] of parts.entries()) {
   const path=parts.slice(0,i+1).join('/'), isFile=i===parts.length-1;
   if (!node.children.has(name)) node.children.set(name,{name:i===0?(sourceLabels[name]||name):name,displayPath:[sourceLabels[parts[0]]||parts[0],...parts.slice(1,i+1)].join('/'),path,isFile,children:new Map(),total:0,reviewed:0,changed:0,visible:false});
   node=node.children.get(name);
   node.total+=file.total; node.reviewed+=file.human+file.agent; node.changed+=Number(file.flag);
   if(isFile){node.file=file;node.visible=!query || file.path.toLowerCase().includes(query) || node.displayPath.toLowerCase().includes(query)}
  }
 }
 function finish(node){
  node.children=[...node.children.values()].sort((a,b)=>Number(a.isFile)-Number(b.isFile)||a.name.localeCompare(b.name));
  for (const child of node.children) finish(child);
  if(!node.isFile)node.visible=node.children.some(child=>child.visible);
 }
 finish(root); return root.children.filter(node=>node.visible);
}
