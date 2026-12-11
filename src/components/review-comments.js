export function relativePath(path){return path}
export function formatComments(comments,pathFormatter=relativePath){
 return comments.map((entry,i)=>`${i+1}. ${pathFormatter(entry.path)}:${entry.start}${entry.end===entry.start?'':`-${entry.end}`}\n   Baseline ${entry.baseline??entry.snapshot}${entry.commit?' · '+entry.commit.slice(0,12):''}${entry.comment?.trim()?`\n\n${entry.comment.trim()}`:''}`).join('\n\n---\n\n');
}
