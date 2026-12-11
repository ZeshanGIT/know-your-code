// Editor paths are client destinations; they never change review identity.
export function editorCollision(profile, file, files=[]) {
  if(!profile || !file || profile.path_case==='sensitive')return null;
  const folded=value=>value.normalize('NFC').toLowerCase();
  const peers=files.filter(other=>other.repository_id===file.repository_id && other.repo_path && folded(other.repo_path)===folded(file.repo_path||'') && other.repo_path!==file.repo_path);
  return peers.length ? 'Editor links are disabled: these source paths collide on a case-insensitive client filesystem.' : null;
}
export function editorUrl(profile, target, line=null) {
  if(!profile || profile.editor==='none' || !target)return null;
  const root=target.root==='review' ? profile.review_root : target.root==='snapshot' ? profile.snapshot_root : profile.checkout_roots?.[target.repository_id];
  if(!root)return null;
  const segments=['review','snapshot'].includes(target.root) ? (target.relative_segments || target.path?.split('/')) : target.repo_path?.split('/');
  if(!segments?.length || segments.some(x=>!x||x==='.'||x==='..'||/[\\\0-\x1f]/.test(x)))return null;
  let raw=root.replace(/[\\/]+$/,'').replaceAll('\\','/')+'/'+segments.join('/');
  if(profile.platform==='windows-drive') {
    if(!/^[A-Za-z]:\//.test(raw))return null;
    if(segments.some(x=>/[<>:"|?*]/.test(x)||/[ .]$/.test(x)||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(x)))return null;
    raw='/'+raw;
  }else if(!raw.startsWith('/'))return null;
  const encoded=raw.split('/').map((s,i)=>profile.platform==='windows-drive'&&i===1?s:encodeURIComponent(s)).join('/');
  const suffix=Number.isSafeInteger(line)&&line>0?':'+line+(profile.editor==='vscode'?':1':''):'';
  return `${profile.editor}://file${encoded}${suffix}`;
}
export function sourceLines(content) {
  const lines=content.split('\n');if(lines.at(-1)==='')lines.pop();return lines;
}
