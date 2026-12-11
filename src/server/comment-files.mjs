import fs from 'node:fs';
import path from 'node:path';

// Local CLI input only. HTTP annotations are always literal Markdown strings.
export function resolveCommentFiles(payload) {
  if(!payload || typeof payload!=='object' || !Array.isArray(payload.highlights))throw Error('Expected an object with a highlights array');
  const highlights=payload.highlights.map(item=>{
    if(!item || typeof item!=='object')throw Error('Invalid highlight');
    const result={...item};
    const filename=item.comment_file ?? (typeof item.comment==='string' && path.isAbsolute(item.comment) ? item.comment : null);
    if(filename!==null){
      if(typeof filename!=='string'||!path.isAbsolute(filename))throw Error('Markdown file paths must be absolute');
      const stat=fs.statSync(filename);if(!stat.isFile()||stat.size>2*1024*1024)throw Error('Markdown input must be a file no larger than 2 MiB');
      result.comment=new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(filename));
    }
    delete result.comment_file;
    return result;
  });
  const result={...payload,highlights};
  if(Buffer.byteLength(JSON.stringify(result))>2*1024*1024)throw Error('Highlight payload exceeds 2 MiB');
  return result;
}
