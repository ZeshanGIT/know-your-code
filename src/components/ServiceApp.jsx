import { newClientUuid } from "./annotation-helpers.js";
import React,{useEffect,useRef,useState,lazy,Suspense} from 'react';
import JsonPreview from './JsonPreview.jsx';
import {DEFAULT_SYNTAX_THEME,SYNTAX_THEMES} from '../shared/syntax-themes.mjs';
const ConfigEditor=lazy(()=>import('./ConfigEditor.jsx'));
import {parse} from 'smol-toml';
import ReviewWorkbench from './ReviewWorkbench.jsx';
import {readOpenedAt,recordOpenedAt,resolveProject,sortProjects} from './project-history.js';
import {Button} from './ui/button';
import {DropdownMenu,DropdownMenuTrigger,DropdownMenuContent,DropdownMenuRadioGroup,DropdownMenuRadioItem,DropdownMenuItem} from './ui/dropdown-menu';
import {ChevronDown} from 'lucide-react';
import {Input} from './ui/input';
import {Textarea} from './ui/textarea';
import {SheetContent,SheetTitle} from './ui/sheet';
import {Sheet as ConfigSheet} from './ui/sheet';
import '../styles/global.css';
import './service.css';

async function service(action,input=null){
 const response=await fetch('/api/service/'+action,input?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}:{});
 const body=await response.json();if(!response.ok)throw Error(body.error||'Service request failed');return body;
}
const literal=value=>Array.isArray(value)?'['+value.map(literal).join(', ')+']':value&&typeof value==='object'?'{ '+Object.entries(value).map(([k,v])=>`${JSON.stringify(k)} = ${literal(v)}`).join(', ')+' }':JSON.stringify(value);
const patterns=text=>text.split('\n').map(x=>x.trim()).filter(Boolean);
const browserStorage=()=>{try{return window.localStorage;}catch{return null;}};
const openedLabel=value=>value?`Last opened ${new Date(value).toLocaleString()}`:'Never opened';
function legacyPreferences(prefix){
 const storage=browserStorage(), result={}; if(!storage)return result;
 const read=(key)=>storage.getItem(prefix+'-'+key);
 try {
  const map={'theme':'theme','mode':'review_mode','sidebar-width':'file_sidebar_width','editor-profile':'editor_profile','reviewer':'reviewer'};
  for(const [old,key] of Object.entries(map)){const value=read(old);if(value!==null)result[key]=key==='file_sidebar_width'?Number(value):value;}
  for(const [old,key,invert] of [['focus-mode','overview_visible',true],['show-files','files_visible',false]]){const value=read(old);if(value==='true'||value==='false')result[key]=(value==='true')!==invert;}
  const toolbar=JSON.parse(read('selection-toolbar-v1')||'null');if(toolbar?.version===1&&Array.isArray(toolbar.pinned))result.toolbar_pinned=toolbar.pinned;
 }catch{} return result;
}
export default function ServiceApp(){
 const dirtyRef=useRef(false), draftBusyRef=useRef(false), routeUrl=useRef(window.location.href);
 function allowNavigation(){return !draftBusyRef.current && (!dirtyRef.current || window.confirm('Discard the unsaved annotation draft?'));}
 const [catalog,setCatalog]=useState(null),[selected,setSelected]=useState(null),[error,setError]=useState(''),[settings,setSettings]=useState(false),[creating,setCreating]=useState(false),[epoch,setEpoch]=useState(0);
 const [raw,setRaw]=useState(''),[configDigest,setConfigDigest]=useState(''),[preview,setPreview]=useState(null),[saving,setSaving]=useState(false);
 const [name,setName]=useState(''),[reviewer,setReviewer]=useState(''),[sources,setSources]=useState([{id:'source',repository:'',path:'',development_ref:'refs/heads/main',include:'**',exclude:'',line_policy:'text-v1'}]);
 const [targets,setTargets]=useState(null),[importValues,setImportValues]=useState(null),[importSelected,setImportSelected]=useState({});
 const catalogRef=useRef(null), preferenceQueue=useRef(Promise.resolve()), preferenceCount=useRef(0);
 const [preferencesSaving,setPreferencesSaving]=useState(false);
 const rawRef=useRef(''), originalRawRef=useRef(''), settingsRef=useRef(false), settingsGeneration=useRef(0), configConflictRef=useRef(false), validationVersion=useRef(0);
 const [configConflict,setConfigConflict]=useState('');
 function setEditorRaw(value){validationVersion.current++;rawRef.current=value;setRaw(value);}
 function setConflict(value){if(value)validationVersion.current++;configConflictRef.current=Boolean(value);setConfigConflict(value);}
 function setSettingsOpen(value){settingsRef.current=value;settingsGeneration.current++;setSettings(value);}
 function acceptConfig(data){originalRawRef.current=data.raw;setEditorRaw(data.raw);setConfigDigest(data.digest);setPreview(null);setConflict('');}
 async function refreshOpenConfig(){
  if(!settingsRef.current)return;
  const generation=settingsGeneration.current;
  try{
   const data=await service('config');
   if(!settingsRef.current||settingsGeneration.current!==generation)return;
   if(rawRef.current===originalRawRef.current)acceptConfig(data);
   else {setPreview(null);setConflict('Preferences changed the shared configuration while this draft was open. Copy your draft, then reload the latest configuration to reconcile your edits.');}
  }catch(e){if(settingsRef.current&&settingsGeneration.current===generation){setPreview(null);setConflict('Preferences were saved, but the configuration could not be refreshed: '+e.message+'. Copy your draft, then reload the latest configuration.');}}
 }
 async function reloadConfig(){
  if(rawRef.current!==originalRawRef.current&&!window.confirm('Replace this configuration draft with the latest saved version? Copy the draft first if you need it.'))return;
  setSaving(true);try{const data=await service('config');acceptConfig(data);}catch(e){setError(e.message);}finally{setSaving(false);}
 }
 async function copyConfigDraft(){try{await navigator.clipboard.writeText(rawRef.current);}catch{setError('Could not copy the draft. Select and copy the text in the editor.');}}
 catalogRef.current=catalog;
 async function refresh(){
  const next=await service('catalog');setCatalog(next);
  const route=resolveProject(next,window.location.search,location.origin);
  setSelected(route.id);setError(route.error);return next;
 }
 useEffect(()=>{refresh().catch(e=>setError(e.message));},[]);
 const project=catalog?.projects.find(p=>p.id===selected);
 const prefix=project?`review-tracker:${catalog.service_id}:${project.id}:${project.ledger_id}`:'';
 const syntaxTheme=project?.ui?.syntax_theme || catalog?.ui?.syntax_theme || DEFAULT_SYNTAX_THEME;
 useEffect(()=>{document.documentElement.dataset.syntaxTheme=syntaxTheme;return()=>{delete document.documentElement.dataset.syntaxTheme;};},[syntaxTheme]);
 useEffect(()=>{
  if(!project)return;
  recordOpenedAt(browserStorage(),catalog.service_id,project);
 },[prefix]);
 useEffect(()=>{if(!catalog)return;const onPop=()=>{if(!allowNavigation()){history.pushState(null,'',routeUrl.current);return;}dirtyRef.current=false;routeUrl.current=window.location.href;const route=resolveProject(catalog,location.search,location.origin);setTargets(null);setError(route.error);setSelected(route.id);setEpoch(n=>n+1);};window.addEventListener('popstate',onPop);return()=>window.removeEventListener('popstate',onPop);},[catalog]);
 function select(id){if(!allowNavigation())return;dirtyRef.current=false;setTargets(null);const url=new URL(location.href);url.search='';url.hash='';url.searchParams.set('project',id);history.pushState(null,'',url);routeUrl.current=url.href;setError('');setSelected(id);setEpoch(n=>n+1);}
 function showProjects(){if(!allowNavigation())return;dirtyRef.current=false;setTargets(null);const url=new URL(location.href);url.search='';url.hash='';history.pushState(null,'',url);routeUrl.current=url.href;setError('');setSelected(null);setEpoch(n=>n+1);}
 async function openSettings(create=false){
  setSaving(true);setError('');try{const data=await service('config');acceptConfig(data);setSettingsOpen(true);setCreating(create);setReviewer(catalogRef.current?.ui?.reviewer ?? parse(data.raw).service.reviewer ?? '');}catch(e){setError(e.message);}finally{setSaving(false);}
 }
 async function save(candidate=raw){
  if(configConflictRef.current || !allowNavigation())return;
  setSaving(true);setError('');try{const next=await service('config_save',{raw:candidate,digest:configDigest});dirtyRef.current=false;setCatalog(next);setSettingsOpen(false);setCreating(false);setEpoch(n=>n+1);if(selected&&!next.projects.some(p=>p.id===selected))showProjects();}catch(e){setError(e.message);}finally{setSaving(false);}
 }
 async function validate(){const version=validationVersion.current;setSaving(true);try{const result=await service('config_validate',{raw:rawRef.current});if(version===validationVersion.current&&!configConflictRef.current){setPreview(result);setError('');}}catch(e){if(version===validationVersion.current){setError(e.message);setPreview(null);}}finally{setSaving(false);}}
 function sourcePatch(index,patch){setSources(all=>all.map((s,i)=>i===index?{...s,...patch}:s));}
 async function createProject(){
  if(configConflictRef.current || !allowNavigation())return;
  setSaving(true);try{
   if(!name.trim())throw Error('Give this project a name.');
   parse(raw);const id=newClientUuid();
   const chosen=sources.map((source,i)=>{
    let repository=source.repository;
    if(!repository){if(!source.path.trim())throw Error('Enter a repository path on the service machine.');repository='repo_'+newClientUuid().slice(0,8);}
    return {id:source.id||`source_${i+1}`,repository,development_ref:source.development_ref,include:patterns(source.include),exclude:patterns(source.exclude),line_policy:source.line_policy,structure:source.line_policy==='rust-production-v1'?'rust':'auto'};
   });
   // Project creation appends source tables without rewriting existing TOML.
   let candidate=raw;
   for(const source of sources.filter(s=>!s.repository)){const repo=chosen[sources.indexOf(source)].repository;candidate+=`\n[repositories.${repo}]\npath = ${literal(source.path.trim())}\n`;}
   candidate+=`\n[projects.${id}]\nname = ${literal(name.trim())}\nledger_id = ${literal(newClientUuid())}\nsources = ${literal(chosen)}\n`;
   if(reviewer.trim())candidate+=`\n[projects.${id}.ui]\nreviewer = ${literal(reviewer.trim())}\n`;
   const next=await service('config_save',{raw:candidate,digest:configDigest});dirtyRef.current=false;setCatalog(next);setSettingsOpen(false);setCreating(false);setName('');select(id);
  }catch(e){setError(e.message);}finally{setSaving(false);}
 }
 async function savePreferences(patch){
  preferenceCount.current++;setPreferencesSaving(true);
  const currentProject=project;
  const run=async()=>{
   if(dirtyRef.current || draftBusyRef.current)throw Error('Finish or discard the annotation draft before changing settings.');
   const current=catalogRef.current;
   if(!currentProject || !current?.projects.some(p=>p.id===currentProject.id&&p.ledger_id===currentProject.ledger_id))throw Error('The project changed. Reopen it and try again.');
   const next=await service('preferences_save',{project_id:currentProject.id,ledger_id:currentProject.ledger_id,config_digest:current.config_digest,patch});
   catalogRef.current=next;setCatalog(next);setError('');await refreshOpenConfig();return true;
  };
  const pending=preferenceQueue.current.then(run);preferenceQueue.current=pending.catch(()=>{});
  try{return await pending;}catch(e){setError(e.message);throw e;}finally{preferenceCount.current--;setPreferencesSaving(preferenceCount.current>0);}
 }
 function showLegacyImport(){
  const scoped=legacyPreferences(prefix);
  const values=scoped;setImportValues(values);
  setImportSelected(Object.fromEntries(Object.keys(values).map(key=>[key,!Object.hasOwn(project.ui_overrides||{},key)&&!Object.hasOwn(catalog.ui_overrides||{},key)])));
 }
 // Review GETs carry identity assertions in their query, too.
 async function reviewApi(action,data={},post=false){
  const input={...data,project_id:project.id,ledger_id:project.ledger_id,config_digest:catalog.config_digest};
  const target='/api/service/projects/'+encodeURIComponent(project.id)+'/'+action;
  const res=await fetch(target+(post?'':'?'+new URLSearchParams(input)),post?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)}:{});
  const body=await res.json();if(!res.ok)throw Error(body.error||'Review request failed');return body;
 }
 const chrome=({busy,onReviewSettings})=><div className="project-controls"><Button size="sm" variant="ghost" disabled={busy} onClick={showProjects}>Projects</Button><DropdownMenu><DropdownMenuTrigger render={<Button size="sm" variant="outline" className="project-menu-trigger" disabled={busy} aria-label={`Review project: ${project?.name || ''}`} />}><span>{project?.name}</span><ChevronDown aria-hidden="true" size={14}/></DropdownMenuTrigger><DropdownMenuContent align="start" className="project-menu"><DropdownMenuRadioGroup value={selected||''} onValueChange={value=>{if(value!==selected)select(value);}}>{sortProjects(catalog.projects,browserStorage(),catalog.service_id).map(item=><DropdownMenuRadioItem key={item.id} value={item.id} className="project-menu-item">{item.name}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent></DropdownMenu><DropdownMenu><DropdownMenuTrigger render={<Button size="sm" variant="ghost" disabled={busy||saving}/>}>Settings</DropdownMenuTrigger><DropdownMenuContent align="start"><DropdownMenuItem onClick={onReviewSettings}>Review settings…</DropdownMenuItem><DropdownMenuItem onClick={()=>openSettings(false)}>Project configuration…</DropdownMenuItem></DropdownMenuContent></DropdownMenu></div>;
 if(!catalog)return <main className="service-home"><h1>Review tracker</h1><p>{error||'Loading service…'}</p><Button onClick={()=>{setError('');refresh().catch(e=>setError(e.message));}}>Retry</Button></main>;
 const profileId=project?.ui?.editor_profile||'none';
 const profile=profileId==='none'?null:catalog.profiles[profileId];
 const sourceLabels=Object.fromEntries((project?.sources||[]).map(source=>{const repository=catalog.repositories.find(repo=>repo.id===source.repository_id);const label=repository?.root?.replace(/[\\/]+$/,'').split(/[\\/]/).pop()||source.repository_id;return [source.id,label];}));
 return <>
  {error&&<div role="alert" className="service-error">{error}<Button variant="ghost" size="sm" onClick={()=>setError('')}>Dismiss</Button></div>}
  {catalog.config_error&&<div role="alert" className="service-error">Configuration needs attention: {catalog.config_error}<Button onClick={()=>openSettings(false)}>Repair configuration</Button></div>}
  {project ? <ReviewWorkbench key={project.id+':'+epoch} project={project} serviceId={catalog.service_id} configDigest={catalog.config_digest} sourceLabels={sourceLabels} transport={reviewApi} storagePrefix={prefix} navigation={chrome} editorProfile={profile} onEditorTargets={setTargets} preferencesSaving={preferencesSaving} onPreferencesSave={savePreferences} onDraftDirty={value=>{dirtyRef.current=value;}} onDraftBusy={value=>{draftBusyRef.current=value;}}/> : <main className="service-home"><header className="catalog-header"><div><h1>Projects</h1><p>Choose a project to continue reviewing.</p></div><div className="catalog-actions"><Button onClick={()=>openSettings(true)}>Create project</Button><Button variant="outline" onClick={()=>openSettings(false)}>Configuration</Button></div></header>{catalog.projects.length?<ul className="project-list">{sortProjects(catalog.projects,browserStorage(),catalog.service_id).map(item=><li key={item.id}><button type="button" className="project-entry" onClick={()=>select(item.id)}><span className="project-entry-main"><strong>{item.name}</strong><span className="project-sources">{item.sources.map(source=><span key={source.id}><span>{source.repository_id}</span><span>{source.include?.length?source.include.join(', '):'All paths'}{source.exclude?.length?` (excluding ${source.exclude.join(', ')})`:''}</span></span>)}</span></span><span className="project-opened">{openedLabel(readOpenedAt(browserStorage(),catalog.service_id,item))}</span></button></li>)}</ul>:<p className="catalog-empty">No projects yet. Create one to choose a repository and review scope.</p>}</main>}
  <ConfigSheet open={settings} onOpenChange={setSettingsOpen}><SheetContent side="right" className="service-settings"><SheetTitle>{creating?'Create review project':'Service settings'}</SheetTitle>
   <div className="settings-actions"><Button variant={creating?'default':'outline'} onClick={()=>setCreating(true)}>New project</Button><Button variant={!creating?'default':'outline'} onClick={()=>setCreating(false)}>Configuration</Button></div>
   {error&&<p role="alert">{error}</p>}
   {creating&&configConflict&&<div className="config-conflict" role="alert"><p>{configConflict}</p><div className="settings-actions"><Button variant="outline" onClick={copyConfigDraft}>Copy draft</Button><Button variant="outline" disabled={saving} onClick={reloadConfig}>Reload latest configuration</Button></div></div>}
   {creating?<div className="project-form"><label>Project name<Input value={name} onChange={e=>setName(e.target.value)} placeholder="Product or review scope"/></label><label>Reviewer<Input value={reviewer} onChange={e=>setReviewer(e.target.value)}/></label>
    {sources.map((source,index)=><fieldset key={index}><legend>Repository source {index+1}</legend><label>Repository<select value={source.repository} onChange={e=>{const repo=catalog.repositories.find(r=>r.id===e.target.value);sourcePatch(index,{repository:e.target.value,development_ref:repo?.development_ref||source.development_ref});}}><option value="">Add repository path…</option>{catalog.repositories.map(r=><option key={r.id} value={r.id}>{r.id}</option>)}</select></label>{!source.repository&&<label>Path on service machine<Input value={source.path} onChange={e=>sourcePatch(index,{path:e.target.value})} placeholder="/path/to/git-repository"/></label>}<label>Development ref<Input value={source.development_ref} onChange={e=>sourcePatch(index,{development_ref:e.target.value})}/></label><label>Include paths (one glob per line)<Textarea rows={3} value={source.include} onChange={e=>sourcePatch(index,{include:e.target.value})}/></label><label>Exclude paths<Textarea rows={2} value={source.exclude} onChange={e=>sourcePatch(index,{exclude:e.target.value})}/></label><label>Line policy<select value={source.line_policy} onChange={e=>sourcePatch(index,{line_policy:e.target.value})}><option value="text-v1">Non-empty text lines</option><option value="rust-production-v1">Rust production lines</option></select></label>{sources.length>1&&<Button variant="ghost" onClick={()=>setSources(s=>s.filter((_,i)=>i!==index))}>Remove source</Button>}</fieldset>)}
    <Button variant="outline" onClick={()=>setSources(s=>[...s,{id:newClientUuid(),repository:'',path:'',development_ref:'refs/heads/main',include:'**',exclude:'',line_policy:'text-v1'}])}>Add another repository</Button><Button disabled={saving||Boolean(configConflict)} onClick={createProject}>Create project</Button><p>Configuration is saved now. Start the baseline separately after checking its repository commits.</p></div>:<>
   <section className="editor-settings"><h2>Code highlighting</h2><label>Syntax theme<select value={syntaxTheme} disabled={!project||preferencesSaving} onChange={e=>{savePreferences({syntax_theme:e.target.value}).catch(()=>{});}}>{SYNTAX_THEMES.map(({id,label})=><option key={id} value={id}>{label}</option>)}</select></label><p>{project?'Saved for this project. The page light or dark mode is a separate setting.':'Choose a project to set its theme, or edit the shared [ui] default in the configuration.'}</p></section>
    {configConflict&&<div className="config-conflict" role="alert"><p>{configConflict}</p><div className="settings-actions"><Button variant="outline" onClick={copyConfigDraft}>Copy draft</Button><Button variant="outline" disabled={saving} onClick={reloadConfig}>Reload latest configuration</Button></div></div>}<p>This TOML file is shared with your agents. Edits preserve comments and use conflict detection. Review-scope changes apply through a new baseline preview.</p><Suspense fallback={<div className="config-editor-loading">Loading configuration editor…</div>}><ConfigEditor value={raw} theme={project?.ui?.theme||catalog.ui?.theme} onChange={value=>{setEditorRaw(value);setPreview(null);}}/></Suspense><div className="settings-actions"><Button variant="outline" disabled={saving} onClick={validate}>Validate & preview</Button><Button disabled={saving||preferencesSaving||!preview||Boolean(configConflict)} onClick={()=>save()}>Save configuration</Button></div>
    {preview&&<p role="status">Valid: {preview.projects.length} projects, {preview.repositories.length} repositories. Saving does not mark code reviewed.</p>}
   </>}
   {project&&<section className="editor-settings"><h2>External editor</h2><p>The editor opens on this browser’s computer. Live line numbers are approximate when the checkout differs from the baseline.</p><label>Editor profile<select value={profileId} onChange={e=>{savePreferences({editor_profile:e.target.value}).catch(()=>{});}}><option value="none">No external editor</option>{Object.entries(catalog.profiles).filter(([id,p])=>id!=='none'&&p.editor!=='none').map(([id,p])=><option key={id} value={id}>{p.label}</option>)}</select></label><p>Configure checkout roots per repository and the review worktree root in the service TOML. Missing mappings disable only that editor action.</p>{profile&&<JsonPreview value={profile}/>}{targets&&<div className="editor-preview"><h3>Current file targets</h3><p>Repository: {targets.file?.repository_id} / {targets.file?.repo_path}</p><p>Baseline commit: {targets.file?.commit_id}</p><JsonPreview value={{live:targets.live,baseline:targets.baseline}}/>{targets.liveUrl&&<a href={targets.liveUrl}>Test live file in editor (line may differ)</a>}{targets.baselineUrl&&<a href={targets.baselineUrl}>Open review worktree in editor</a>}{!targets.liveUrl&&!targets.baselineUrl&&<p>No matching editor mapping is selected. Reading and review remain available.</p>}</div>}<div className="legacy-import"><Button variant="outline" onClick={showLegacyImport}>Review browser preferences for import</Button>{importValues&&<div><p>Choose values to save to this project. Current shared values are shown for comparison; selecting one replaces it.</p>{Object.keys(importValues).length===0?<p>No browser preferences found.</p>:Object.entries(importValues).map(([key,value])=><label className="legacy-import-row" key={key}><input type="checkbox" checked={Boolean(importSelected[key])} onChange={e=>setImportSelected(current=>({...current,[key]:e.target.checked}))}/><span><strong>{key}</strong><br/>Browser: {JSON.stringify(value)}<br/>Shared: {JSON.stringify(project.ui?.[key])}</span></label>)}<Button disabled={!Object.values(importSelected).some(Boolean)} onClick={async()=>{try{await savePreferences(Object.fromEntries(Object.entries(importValues).filter(([key])=>importSelected[key])));setImportValues(null);}catch{}}}>Import selected preferences</Button></div>}</div></section>}
  </SheetContent></ConfigSheet>
 </>;
}
