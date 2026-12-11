import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Dialog} from '@base-ui/react/dialog';
import {Button} from './ui/button';
import {Input} from './ui/input';
import {findFiles,parseFileQuery} from './file-finder.js';

export default function FileFinder({open,onOpenChange,files,labels,onChoose,returnFocus}) {
 const [query,setQuery]=useState(''),[active,setActive]=useState(0),[error,setError]=useState(''),[pending,setPending]=useState(false);
 const inputRef=useRef(null),resultsRef=useRef(null),generation=useRef(0);const parsed=parseFileQuery(query);
 const results=useMemo(()=>findFiles(files,parsed.path,labels),[files,parsed.path,labels]);
 useEffect(()=>{if(open){setQuery('');setActive(0);setError('');setPending(false);}},[open]);
 useEffect(()=>()=>{generation.current++;},[]);
 useEffect(()=>{resultsRef.current?.querySelector(`[id="finder-option-${active}"]`)?.scrollIntoView({block:'nearest'});},[active]);
 async function choose(item){
  if(!item||pending||parsed.error)return;
  const token=++generation.current;const isActive=()=>generation.current===token;
  setPending(true);setError('');
  try{if(await onChoose(item.file,parsed,isActive) && isActive()){generation.current++;onOpenChange(false);}}catch(e){if(isActive())setError(e.message);}
  finally{if(isActive())setPending(false);}
 }
 return <Dialog.Root open={open} onOpenChange={value=>{if(!value)generation.current++;onOpenChange(value);}}>
  <Dialog.Portal><Dialog.Backdrop className="finder-backdrop"/><Dialog.Popup className="file-finder" initialFocus={inputRef} finalFocus={returnFocus}>
   <div className="finder-heading"><Dialog.Title>Find a file</Dialog.Title><Dialog.Close render={<Button variant="ghost" size="sm"/>}>Close</Dialog.Close></div>
   <Dialog.Description className="finder-help">Search this project’s files. Add :line or :start-end to select lines.</Dialog.Description>
   <Input ref={inputRef} value={query} onChange={event=>{generation.current++;setPending(false);setQuery(event.target.value);setActive(0);setError('');}} placeholder="Filename or path:line" role="combobox" aria-label="Find a file" aria-expanded="true" aria-controls="finder-results" aria-activedescendant={results[active]?`finder-option-${active}`:undefined} aria-autocomplete="list" onKeyDown={event=>{
    if(event.key==='ArrowDown'){event.preventDefault();if(results.length)setActive(index=>Math.min(index+1,results.length-1));}
    else if(event.key==='ArrowUp'){event.preventDefault();setActive(index=>Math.max(0,index-1));}
    else if(event.key==='Enter'){event.preventDefault();choose(results[active]);}
   }}/>
   {(parsed.error||error)&&<p role="alert" className="finder-error">{parsed.error||error}</p>}
   <div ref={resultsRef} id="finder-results" className="finder-results" role="listbox" aria-label="Matching files">{results.map((item,index)=><button key={item.file.path} type="button" id={`finder-option-${index}`} role="option" aria-selected={index===active} className="finder-result" disabled={pending} onMouseEnter={()=>setActive(index)} onMouseDown={event=>event.preventDefault()} onClick={()=>choose(item)}><strong>{item.display.split('/').pop()}</strong><span>{item.display}</span>{item.ambiguous&&<span>Source: {item.file.path}</span>}</button>)}{!parsed.error&&!results.length&&<p className="finder-empty">No matching files in this project.</p>}</div>
  </Dialog.Popup></Dialog.Portal>
 </Dialog.Root>;
}
