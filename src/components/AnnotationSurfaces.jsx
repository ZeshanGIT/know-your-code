import {useRustSyntax} from './use-rust-syntax.js';
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Dialog} from '@base-ui/react/dialog';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Button} from './ui/button';
import {Textarea} from './ui/textarea';
import {Input} from './ui/input';
import {annotationRanges, legacyAnnotationId, readLegacyDraftSources} from './annotation-helpers.js';
import {annotationCodeTokens, annotationFileLanguage} from './annotation-code.js';

function CodePreview({source, language, fileLanguage}) {
  useRustSyntax();
  const tokens = annotationCodeTokens(source, language, fileLanguage);
  return <pre className="annotation-code" tabIndex={0}><code>{tokens.map((token,index)=><span className={token.classes || undefined} key={index}>{token.text}</span>)}</code></pre>;
}
export function AnnotationMarkdown({text, fileLanguage}) {
  return <div className="annotation-markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={{
    pre: ({children}) => {
      const code = React.Children.toArray(children)[0];
      const language = code?.props?.className?.match(/(?:^|\s)language-([^\s]+)/)?.[1];
      return <CodePreview source={String(code?.props?.children ?? '')} language={language} fileLanguage={fileLanguage}/>;
    },
  }}>{text}</ReactMarkdown></div>;
}
export function FocusDialog({open, onClose, title, children}) {
  return <Dialog.Root open={open} onOpenChange={v=>{if(!v)onClose();}}><Dialog.Portal><Dialog.Backdrop className="focus-dialog-backdrop"/><Dialog.Popup className="focus-dialog"><header><Dialog.Title>{title}</Dialog.Title><Dialog.Close render={<Button variant="ghost" size="sm"/>}>Close</Dialog.Close></header><div className="focus-dialog-body">{children}</div></Dialog.Popup></Dialog.Portal></Dialog.Root>;
}
export function AnnotationComposer({draft, setDraft, onCancel, onSave, busy, editorRef, currentBaseline, currentPath}) {
  const input = useRef(null);
  useEffect(()=>{if(draft)input.current?.focus();},[draft?.client_id]);
  if(!draft)return null;
  return <section className="annotation-composer" role="dialog" aria-label="Add annotation" onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();if(!busy)onCancel();}}}>
    <strong>Annotation</strong><small>{draft.path} · baseline {draft.baseline} · lines {draft.ranges.map(([a,b])=>a===b?a:`${a}–${b}`).join(', ')}</small>
    <Textarea disabled={busy} ref={input} aria-label="Annotation" rows={4} value={draft.comment} onChange={e=>setDraft({...draft,comment:e.target.value})} placeholder="Write an annotation" />
    {draft.error && <p role="alert">{draft.error}</p>}
    {currentBaseline?.id===draft.baseline && currentPath===draft.path && currentBaseline?.revision!==draft.revision && <Button variant="outline" onClick={()=>setDraft({...draft,revision:currentBaseline.revision,error:""})}>Use latest review state</Button>}
    <div className="annotation-actions"><Button variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button><Button disabled={busy || !draft.comment.trim()} onClick={onSave}>Save annotation</Button></div>
  </section>;
}
export function AnnotationList({records,baseline,busy,onJump,onUpdate,onRemove,legacy,storagePrefix,onImport,onEditDirty,onCopy,onCopyLink,currentPath,currentLanguage}) {
  const [edit,setEdit]=useState(null), [editError,setEditError]=useState(""), [receipts,setReceipts]=useState({});
  const sources=readLegacyDraftSources(window.localStorage,storagePrefix);
  async function importDraft(draft,source) { const id=legacyAnnotationId(storagePrefix,draft); try {const r=await onImport(draft,id);setReceipts(x=>({...x,[id]:r?.deleted?'Previously imported and removed':`Imported: ${r?.id || id}`}));} catch(e){setReceipts(x=>({...x,[id]:e.message}));} }
  return <><p>Annotations do not change review status.</p><div className="annotation-actions"><Button variant="outline" disabled={!records.length} onClick={()=>onCopy(records.map(item=>`## ${item.path} · baseline ${item.baseline} · lines ${annotationRanges(item)}\nCommit: ${item.commit_id}\nAuthor: ${item.actor}\n\n${item.comment}${item.excerpt ? `\n\n${item.excerpt}` : ""}`).join("\n\n"),"Annotations copied")}>Copy annotations</Button><Button variant="outline" disabled={busy || !records.some(item=>item.baseline===baseline)} onClick={()=>onCopyLink(records.filter(item=>item.baseline===baseline).flatMap(item=>item.ranges.map(([start,end])=>({file:item.path,start,end,comment:item.comment}))))}>Copy current baseline review link</Button></div><p>Earlier baseline annotations keep their original evidence and are excluded from current review links.</p>{records.length===0 && <p>No saved annotations.</p>}{records.map(item=><article className="annotation-record" key={item.id}>
    <strong>{item.path} · lines {annotationRanges(item)}</strong><small>Baseline {item.baseline} · {item.actor} · <span title={item.commit_id}>{item.commit_id?.slice(0,12)}</span>{item.baseline!==baseline?' · historical':''}</small>
    {item.baseline!==baseline && item.excerpt && <CodePreview source={item.excerpt} fileLanguage={annotationFileLanguage(item.path,currentPath,currentLanguage)}/> }
    {edit?.id===item.id ? <><Textarea disabled={busy} aria-label="Edit annotation" value={edit.comment} onChange={e=>{setEdit({...edit,comment:e.target.value});onEditDirty(e.target.value!==edit.originalComment);}}/>{editError && <p role="alert">{editError}</p>}<div className="annotation-actions"><Button variant="outline" disabled={busy} onClick={()=>{if(edit.comment!==edit.originalComment&&!window.confirm('Discard changes to this annotation?'))return;setEdit(null);onEditDirty(false);}}>Cancel</Button><Button disabled={busy||!edit.comment.trim()} onClick={async()=>{const result=await onUpdate(edit.original,edit.comment);if(result===true){setEdit(null);setEditError("");onEditDirty(false);}else setEditError(result || "Could not save annotation.");}}>Save</Button></div></> : <><AnnotationMarkdown text={item.comment} fileLanguage={annotationFileLanguage(item.path,currentPath,currentLanguage)}/><div className="annotation-actions">{item.baseline===baseline && item.ranges.map(([start,end])=><Button key={`${start}-${end}`} variant="outline" onClick={()=>{if(edit && edit.comment!==edit.originalComment && !window.confirm("Discard changes to this annotation?"))return;onEditDirty(false);onJump({...item,ranges:[[start,end]]});}}>Go to {start===end ? `line ${start}` : `lines ${start}–${end}`}</Button>)}<Button variant="outline" disabled={busy} onClick={()=>{if(edit && edit.comment!==edit.originalComment && !window.confirm("Discard changes to this annotation?"))return;onEditDirty(false);setEditError("");setEdit({id:item.id,comment:item.comment,originalComment:item.comment,original:{...item}});}}>Edit</Button><Button variant="outline" disabled={busy} onClick={()=>{if(edit && edit.comment!==edit.originalComment && !window.confirm("Discard changes to the annotation being edited?"))return;if(window.confirm('Remove this annotation?')){setEdit(null);onEditDirty(false);onRemove(item);}}}>Remove</Button></div></>}
  </article>)}
  <details><summary>Import local drafts ({sources.reduce((n,source)=>n+source.rows.length,0)})</summary><p>Import each draft explicitly. Copies across sources share an import receipt; original browser data stays unchanged.</p>{sources.length===0 && <p>No local draft data found.</p>}{sources.map(source=><section key={source.name}><details><summary>{source.name} ({source.rows.length})</summary><Textarea aria-label={`Original data ${source.name}`} rows={6} readOnly value={source.raw}/><Button variant="outline" onClick={()=>onCopy(source.raw, "Local draft data copied")}>Copy original data</Button></details>{source.rows.map((d,i)=>{const id=legacyAnnotationId(storagePrefix,d);return <article className="annotation-record" key={`${id}-${i}`}><strong>{d.path}:{d.start}–{d.end}</strong><small>Baseline {d.baseline ?? d.snapshot} · commit {d.commit || 'missing'}</small><p>{d.comment || '(empty comment)'}</p><Button variant="outline" disabled={busy} onClick={()=>importDraft(d,source.name)}>Import local draft</Button>{receipts[id] && <p role="status">{receipts[id]}</p>}</article>})}</section>)}</details></>;
}
export function ReviewSettings({actor,setActor,note,setNote,onActorBlur,onActorFocus}) {return <><label>Recorded by<Input value={actor} onFocus={onActorFocus} onChange={e=>setActor(e.target.value)} onBlur={onActorBlur}/></label><label>Review note (optional)<Textarea value={note} onChange={e=>setNote(e.target.value)}/></label><p>This note is attached to review and staging actions.</p></>;}
