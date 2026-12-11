// Bounded module-local LRU; raw source strings remain exact Map keys.
export function createWeightedCache({maxEntries,maxBytes,maxEntryBytes}) {
 const namespaces=new Map(),lru=new Map();let weight=0;
 function remove(entry){
  lru.delete(entry);weight-=entry.weight;
  const bucket=namespaces.get(entry.namespace);bucket.delete(entry.source);
  if(!bucket.size)namespaces.delete(entry.namespace);
 }
 function getOrCreate(namespace,source,produce,estimate){
  const existing=namespaces.get(namespace)?.get(source);
  if(existing){lru.delete(existing);lru.set(existing,true);return existing.value;}
  const value=produce();const size=estimate(source,value,namespace);
  if(!Number.isFinite(size)||size<0||size>maxEntryBytes||size>maxBytes||maxEntries<1)return value;
  while(lru.size>=maxEntries||weight+size>maxBytes)remove(lru.keys().next().value);
  let bucket=namespaces.get(namespace);if(!bucket){bucket=new Map();namespaces.set(namespace,bucket);}
  const entry={namespace,source,value,weight:size};bucket.set(source,entry);lru.set(entry,true);weight+=size;
  return value;
 }
 return {getOrCreate,get size(){return lru.size;},get weight(){return weight;}};
}

// Conservative retained-size estimate, not an exact JavaScript heap measurement.
export function estimateTokens(source,value,namespace='') {
 let size=128+2*(source.length+namespace.length);
 for(const item of value){
  if(Array.isArray(item)){
   size+=32;
   for(const token of item)size+=96+2*(token.text.length+token.classes.length);
  }else size+=96+2*(item.text.length+item.classes.length);
 }
 return size;
}
