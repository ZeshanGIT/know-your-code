import React, {useEffect, useRef} from 'react';
import * as monaco from 'monaco-editor/editor/editor.api.js';
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker';
import {parse} from 'smol-toml';

self.MonacoEnvironment = {getWorker: () => new EditorWorker()};
monaco.languages.register({id:'review-toml'});
monaco.languages.setMonarchTokensProvider('review-toml', {tokenizer:{root:[
 [/^\s*\[\[?[^\]]+\]\]?/, 'type.identifier'], [/#.*$/, 'comment'],
 [/\b(?:true|false)\b/, 'keyword'], [/\b[+-]?(?:\d[\d_]*)(?:\.\d[\d_]*)?\b/, 'number'],
 [/"""/, {token:'string', next:'@multibasic'}], [/'''/, {token:'string', next:'@multiliteral'}],
 [/"(?:[^"\\]|\\.)*"(?=\s*=)/, 'attribute.name'], [/'[^']*'(?=\s*=)/, 'attribute.name'],
 [/"(?:[^"\\]|\\.)*"/, 'string'], [/'[^']*'/, 'string'],
 [/[\w-]+(?=\s*=)/, 'attribute.name'], [/[=\[\]{},.]/, 'delimiter']
 ], multibasic:[[/"""/, {token:'string',next:'@pop'}],[/./,'string']],multiliteral:[[/'''/, {token:'string',next:'@pop'}],[/./,'string']]}});
monaco.editor.defineTheme('review-toml-light',{base:'vs',inherit:true,rules:[{token:'attribute.name.review-toml',foreground:'24688B'}],colors:{}});
monaco.editor.defineTheme('review-toml-dark',{base:'vs-dark',inherit:true,rules:[{token:'attribute.name.review-toml',foreground:'9DCFEA'}],colors:{}});
const editorTheme=theme=>theme==='dark'?'review-toml-dark':'review-toml-light';

export default function ConfigEditor({value,onChange,theme='light'}) {
 const host=useRef(null), instance=useRef(null), change=useRef(onChange);
 change.current=onChange;
 useEffect(()=>{
  const model=monaco.editor.createModel(value,'review-toml');
  const editor=monaco.editor.create(host.current,{model,theme:editorTheme(theme),automaticLayout:true,minimap:{enabled:false},fontSize:12,scrollBeyondLastLine:false,wordWrap:'off',ariaLabel:'Service configuration TOML'});
  instance.current=editor;
  const validate=()=>{try{parse(model.getValue());monaco.editor.setModelMarkers(model,'toml',[]);}catch(e){const match=String(e.message).match(/line\s+(\d+)(?:[^\d]+column\s+(\d+))?/i);const line=Math.min(model.getLineCount(),Math.max(1,Number(e.line||match?.[1]||1)));const column=Math.min(model.getLineMaxColumn(line),Math.max(1,Number(e.column||match?.[2]||1)));monaco.editor.setModelMarkers(model,'toml',[{severity:monaco.MarkerSeverity.Error,message:String(e.message),startLineNumber:line,startColumn:column,endLineNumber:line,endColumn:Math.min(model.getLineMaxColumn(line),column+1)}]);}};
  validate();const subscription=model.onDidChangeContent(()=>{validate();change.current(model.getValue());});
  return()=>{subscription.dispose();editor.dispose();model.dispose();instance.current=null;};
 },[]);
 useEffect(()=>{const model=instance.current?.getModel();if(model&&model.getValue()!==value)model.setValue(value);},[value]);
 useEffect(()=>{monaco.editor.setTheme(editorTheme(theme));},[theme]);
 return <div ref={host} className="config-editor"/>;
}
