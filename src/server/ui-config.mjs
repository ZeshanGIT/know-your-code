import {parse} from 'smol-toml';
import {isDeepStrictEqual} from 'node:util';
import {validateUiPreferences} from '../shared/ui-preferences.mjs';
const unsupported=()=>{throw Error('This UI table uses unsupported TOML formatting; edit it directly in the configuration editor.');};
function statements(raw) {
  const out=[];let start=0,quote=null,depth=0,comment=false;
  for(let i=0;i<raw.length;i++) {
    const c=raw[i];
    if(comment){if(c!=='\n')continue;comment=false;}
    else if(quote){if(quote[0]==='"'&&c==='\\'){i++;continue;}if(raw.startsWith(quote,i)){i+=quote.length-1;quote=null;}continue;}
    else if(c==='#'){comment=true;continue;}
    else if(c==='"'||c==="'"){quote=raw.startsWith(c.repeat(3),i)?c.repeat(3):c;i+=quote.length-1;continue;}
    else if(c==='['||c==='{')depth++;
    else if(c===']'||c==='}')depth--;
    if(c==='\n'&&!quote&&depth===0){out.push({start,end:i+1,text:raw.slice(start,i+1)});start=i+1;}
  }
  if(start<raw.length)out.push({start,end:raw.length,text:raw.slice(start)});
  return out;
}
function headerPath(text) {
  const marker='__review_ui_path_marker__';
  const find=(value,path=[])=>{if(value&&typeof value==='object'){if(Object.hasOwn(value,marker)&&value[marker]===true)return path;for(const [key,child]of Object.entries(value)){const result=find(child,[...path,key]);if(result)return result;}}return null;};
  return find(parse(text+'\n'+marker+' = true\n'));
}
function commentIndex(value){let quote=null;for(let i=0;i<value.length;i++){const c=value[i];if(quote){if(quote==='"'&&c==='\\'){i++;continue;}if(c===quote)quote=null;}else if(c==='"'||c==="'")quote=c;else if(c==='#')return i;}return value.length;}
export function patchUiConfig(raw,projectId,patch) {
  if(patch===undefined)throw Error("A UI preference patch is required");
  validateUiPreferences(patch);
  const original=parse(raw),target=projectId===null?['ui']:['projects',projectId,'ui'];
  if(projectId!==null&&!original.projects?.[projectId])throw Error('Project not found');
  const at=(doc)=>target.reduce((v,key)=>v?.[key],doc);
  const prior=at(original);const pending=new Map(Object.entries(patch));
  if(!pending.size)return raw;
  let path=[],found=false,inTarget=false,insertion=raw.length;const edits=[];
  for(const statement of statements(raw)) {
    const text=statement.text.trimStart();
    if(text.startsWith('[')) {
      const next=headerPath(statement.text);
      if(inTarget){insertion=statement.start;inTarget=false;}
      path=next;inTarget=isDeepStrictEqual(path,target);
      if(inTarget){if(found)unsupported();found=true;insertion=statement.end;}
      continue;
    }
    if(!inTarget)continue;
    insertion=statement.end;
    const parsed=parse(statement.text),names=Object.keys(parsed);
    if(!names.length)continue;
    if(names.length!==1)unsupported();
    const key=names[0];
    if(!pending.has(key))continue;
    const match=statement.text.match(/^(\s*(?:"(?:\\.|[^"\\])*"|'[^']*'|[A-Za-z0-9_-]+)\s*=\s*)([^\r\n]*)(\r?\n)?$/);
    if(!match)unsupported();
    const index=commentIndex(match[2]),gap=match[2].slice(0,index).match(/\s*$/)[0];
    edits.push({start:statement.start,end:statement.end,text:match[1]+JSON.stringify(pending.get(key))+gap+match[2].slice(index)+(match[3]||'')});pending.delete(key);
  }
  if(prior!==undefined&&!found)unsupported();
  const eol=raw.includes('\r\n')?'\r\n':'\n';
  if(pending.size) {
    const prefix=insertion>0&&!raw.slice(0,insertion).endsWith('\n')?eol:'';
    const header=found?'':eol+'['+target.map(key=>JSON.stringify(key)).join('.')+']'+eol;
    edits.push({start:insertion,end:insertion,text:prefix+header+[...pending].map(([key,value])=>key+' = '+JSON.stringify(value)+eol).join('')});
  }
  let result=raw;for(const edit of edits.sort((a,b)=>b.start-a.start))result=result.slice(0,edit.start)+edit.text+result.slice(edit.end);
  const expected=parse(raw);let object=expected;for(const key of target.slice(0,-1))object=object[key];object[target.at(-1)]=Object.assign(Object.create(null),prior||{},patch);
  let candidate;try{candidate=parse(result);}catch{unsupported();}
  if(!isDeepStrictEqual(candidate,expected))unsupported();
  return result;
}
