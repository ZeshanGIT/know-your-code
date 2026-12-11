import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { BlockList, isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'smol-toml';
import { validateUiPreferences, effectiveUiPreferences } from '../shared/ui-preferences.mjs';
import { patchUiConfig } from './ui-config.mjs';

export const protocol = 2;
export const digest = value => crypto.createHash('sha256').update(value).digest('hex');
function locateHome() {
  if (process.env.REVIEW_TRACKER_HOME) return path.resolve(process.env.REVIEW_TRACKER_HOME);
  let dir=path.dirname(fileURLToPath(import.meta.url));
  for(let i=0;i<8;i++){if(fs.existsSync(path.join(dir,'service_engine.py')))return dir;const parent=path.dirname(dir);if(parent===dir)break;dir=parent;}
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
}
export const installationRoot = locateHome();
const ids = /^[A-Za-z0-9_-]{1,100}$/;
const fail = message => { throw new Error(message); };
const strings = (value, name, fallback=[]) => {
  const selected=value ?? fallback;
  if (!Array.isArray(selected) || selected.some(x=>typeof x!=='string')) fail(`${name} must be an array of strings`);
  return selected;
};
const keys = (value, allowed, name) => {
  if (!value || typeof value!=='object' || Array.isArray(value)) fail(`${name} must be a table`);
  for (const k of Object.keys(value)) if (!allowed.includes(k)) fail(`Unknown setting ${name}.${k}`);
};
const absolute = (value, base) => {
  if (typeof value!=='string' || !value || value.includes('\0')) fail('A filesystem path is required');
  return path.resolve(base, value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value);
};
function git(root, args, optional=false) {
  const result=spawnSync('git',['-C',root,...args],{encoding:'utf8',maxBuffer:1024*1024});
  if (result.status!==0 && !optional) fail(`Git validation failed for configured repository: ${result.stderr?.trim() || 'Git unavailable'}`);
  return result;
}
function ref(root, value, name) {
  if (typeof value!=='string' || !value.startsWith('refs/') || git(root,['check-ref-format',value],true).status!==0) fail(`${name}: use a fully qualified Git ref`);
  if (git(root,['symbolic-ref','-q',value],true).status===0) fail(`${name}: symbolic refs are unsupported`);
  return value;
}
export function defaultConfigPath() {
  const base=process.env.XDG_CONFIG_HOME || (process.platform==='win32' ? process.env.APPDATA : path.join(os.homedir(),'.config'));
  return path.join(base,'review-tracker','config.toml');
}
export function configPath() { return path.resolve(process.env.REVIEW_TRACKER_CONFIG || defaultConfigPath()); }
export function validateConfig(raw, filename=configPath()) {
  let document; try { document=parse(raw); } catch(e) { fail(`Invalid TOML: ${e.message}`); }
  keys(document,['version','service','repositories','projects','editor_profiles','extensions','ui'],'config');
  const uiOverrides=validateUiPreferences(document.ui ?? {});
  if (document.version!==2) fail('Unsupported configuration version; expected version = 2');
  const service=document.service;
  keys(service,['id','data_dir','snapshots','worktrees','bind','port','reviewer','default_project','allowed_hosts','allowed_client_cidrs','public_base_url'],'service');
  if (!ids.test(service.id || '')) fail('service.id must be a stable identifier');
  const base=path.dirname(path.resolve(filename));
  const data=absolute(service.data_dir || path.join(os.homedir(),'.local/share/review-tracker',service.id),base);
  const snapshots=absolute(service.snapshots || path.join(data,'snapshots'),base);
  const worktrees=absolute(service.worktrees || path.join(data,'review-worktrees'),base);
  if(/[\0-\x1f]/.test(worktrees))fail('Invalid review worktree root');
  const bind=service.bind || '127.0.0.1'; if (!isIP(bind)) fail('service.bind must be an IP address');
  const port=service.port ?? 4331; if (!Number.isInteger(port)||port<1||port>65535) fail('service.port must be 1–65535');
  const allowedHosts=strings(service.allowed_hosts,'service.allowed_hosts',['localhost','127.0.0.1','[::1]']);
  for(const host of allowedHosts) if (!host || /[\s/\\:@?#]/.test(host.replace(/^\[::1\]$/,'localhost'))) fail('Allowed hosts must be hostnames without scheme or port');
  const cidrs=strings(service.allowed_client_cidrs,'service.allowed_client_cidrs',['127.0.0.0/8','::1/128']);
  const blocks=new BlockList();
  for(const cidr of cidrs) { const [ip,bits,...extra]=cidr.split('/'); const family=isIP(ip); if(!family||extra.length||!/^\d+$/.test(bits||'')) fail(`Invalid client CIDR: ${cidr}`); try {blocks.addSubnet(ip,Number(bits),family===6?'ipv6':'ipv4');}catch{fail(`Invalid client CIDR: ${cidr}`);} }
  const repositories=Object.create(null);
  for(const [id,repo] of Object.entries(document.repositories || {})) {
    if(!ids.test(id)) fail('Invalid repository identifier'); keys(repo,['path'],'repositories.'+id);
    const root=fs.realpathSync(absolute(repo.path,base));
    const top=git(root,['rev-parse','--show-toplevel']).stdout.trim();
    if(fs.realpathSync(top)!==root) fail(`Repository ${id} must identify the Git worktree root`);
    const common=fs.realpathSync(path.resolve(root,git(root,['rev-parse','--git-common-dir']).stdout.trim()));
    repositories[id]={root,common};
  }
  const projects=Object.create(null); const owned=new Map(),development=new Set(),ledgers=new Set(),ledgerIds=new Set(),retentions=[];
  for(const [id,project] of Object.entries(document.projects || {})) {
    if(!ids.test(id)) fail('Invalid project identifier');
    keys(project,['name','ledger_id','ledger','sources','ui'],'projects.'+id);
    const projectUi=validateUiPreferences(project.ui ?? {});
    if(ledgerIds.has(project.ledger_id))fail('Ledger identities must be globally unique');ledgerIds.add(project.ledger_id);
    if(typeof project.name!=='string'||!project.name.trim()||!ids.test(project.ledger_id||'')) fail(`Project ${id} needs name and stable ledger_id`);
    if(!Array.isArray(project.sources)||!project.sources.length) fail(`Project ${id} requires at least one repository source`);
    const sourceIds=new Set(),roots=new Set();
    const sources=project.sources.map(source=>{
      keys(source,['id','repository','development_ref','review_ref','include','exclude','line_policy','structure'],'source');
      if(!ids.test(source.id||'')||sourceIds.has(source.id)) fail('Source IDs must be unique stable identifiers'); sourceIds.add(source.id);
      const repo=repositories[source.repository]; if(!repo) fail(`Unknown repository ${source.repository}`);
      if(roots.has(repo.root)) fail('A project may select each worktree once; combine its include patterns'); roots.add(repo.root);
      const dev=ref(repo.root,source.development_ref,'development_ref');
      if(git(repo.root,['cat-file','-t',dev],true).stdout.trim()!=='commit') fail(`Development ref ${dev} must directly name a commit`);
      const review=ref(repo.root,source.review_ref || `refs/heads/review-tracker/${id}/${project.ledger_id}/${source.id}/baseline`,'review_ref');
      const binding=repo.common+'\0'+review;
      retentions.push({common:repo.common,prefix:`refs/review-tracker/${id}/${project.ledger_id}/${source.id}/commits/`});
      if(owned.has(binding)) fail(`Review ref is already owned by project ${owned.get(binding)}`); owned.set(binding,id); development.add(repo.common+'\0'+dev);
      const worktree=path.join(worktrees,id,project.ledger_id,source.id);
      // Exact ownership is checked by the engine before reads/writes.

      const include=strings(source.include,'include',['**']),exclude=strings(source.exclude,'exclude');
      if(!include.length) fail('Include patterns cannot be empty');
      for(const glob of [...include,...exclude]) if(!glob||glob.startsWith('/')||glob.includes('\\')||glob.split('/').includes('..')||/[\[\]{}!\0]/.test(glob)) fail('Unsupported or unsafe scope glob: '+glob);
      const policy=source.line_policy || 'text-v1',structure=source.structure || 'auto';
      if(!['text-v1','rust-production-v1'].includes(policy)||!['auto','off','rust'].includes(structure)) fail('Unsupported line policy or structure mode');
      return {id:source.id,repository_id:source.repository,root:repo.root,development_ref:dev,review_ref:review,worktree_path:worktree,include,exclude,line_policy:policy,structure};
    });
    const ledger=absolute(project.ledger || path.join(data,'projects',id,'ledger.sqlite3'),base);
    if(ledgers.has(ledger)) fail('Projects must use separate ledger files');ledgers.add(ledger);
    projects[id]={project_id:id,project_name:project.name,ledger_id:project.ledger_id,ledger_path:ledger,data_dir:data,snapshot_root:snapshots,worktree_root:worktrees,config_path:path.resolve(filename),config_digest:digest(raw),reviewer:service.reviewer || '',ui:effectiveUiPreferences(uiOverrides,projectUi,service.reviewer || ''),ui_overrides:projectUi,sources,repositories};
  }
  for(const name of owned.keys()) if(development.has(name)) fail('A review ref collides with a configured development ref');
  for(const binding of [...owned.keys(),...development])for(const retained of retentions)if(binding.startsWith(retained.common+'\0'+retained.prefix))fail('Configured refs cannot use an owned history retention namespace');
  if(service.default_project&&!projects[service.default_project]) fail('Unknown service.default_project');
  const profiles=Object.create(null);
  for(const [id,profile] of Object.entries(document.editor_profiles || {})) {
    if(!ids.test(id))fail('Invalid editor profile ID'); keys(profile,['label','editor','platform','checkout_roots','snapshot_root','review_root','source_relationship','path_case'],'editor_profiles.'+id);
    if(!['cursor','vscode','none'].includes(profile.editor)) fail('Unknown editor protocol');
    if(profile.editor!=='none'&&!['posix','windows-drive'].includes(profile.platform)) fail('Unknown client path platform');
    for(const [repo,root] of Object.entries(profile.checkout_roots||{})) {
      if(!repositories[repo]||typeof root!=='string')fail('Unknown repository in editor roots'); validateClientRoot(root,profile.platform);
    }
    if(profile.snapshot_root)validateClientRoot(profile.snapshot_root,profile.platform);
    if(profile.review_root)validateClientRoot(profile.review_root,profile.platform);
    if(profile.source_relationship&&!['local','mounted','replica'].includes(profile.source_relationship))fail('Unknown editor source relationship');
    if(profile.path_case&&!['sensitive','insensitive'].includes(profile.path_case))fail('Unknown editor path case policy');
    profiles[id]={...profile,label:profile.label||id};
  }
  const ui=effectiveUiPreferences(uiOverrides,{},service.reviewer || '');
  for(const prefs of [ui,...Object.values(projects).map(p=>p.ui)])if(prefs.editor_profile!=='none'&&!profiles[prefs.editor_profile])fail('UI editor_profile must identify a configured editor profile');
  if(service.public_base_url){ const u=new URL(service.public_base_url);if(u.protocol!=='http:'||!allowedHosts.includes(u.hostname)||Number(u.port || (u.protocol==='https:'?443:80))!==port)fail('Public base URL must use this service port and an allowed host'); }
  return {raw,document,filename:path.resolve(filename),digest:digest(raw),ui,ui_overrides:uiOverrides,service:{...service,data_dir:data,snapshots,worktrees,bind,port,allowed_hosts:allowedHosts,allowed_client_cidrs:cidrs},repositories,projects,profiles,blocks};
}
export function validateClientRoot(root,platform) {
  if(typeof root!=='string'||/[\0-\x1f]/.test(root)||root.replaceAll('\\','/').split('/').some(p=>p==='.'||p==='..'))fail('Invalid editor root');
  if(platform==='posix'&&!root.startsWith('/'))fail('POSIX editor root must be absolute');
  if(platform==='windows-drive'&&!/^[A-Za-z]:[\\/]/.test(root))fail('Windows editor roots require an explicit drive (UNC unsupported)');
}
let cached;
export function loadConfig(filename=configPath()) {
  const raw=fs.readFileSync(filename,'utf8'),hash=digest(raw);
  if(cached?.filename===path.resolve(filename)&&cached.digest===hash)return cached;
  try {cached=validateConfig(raw,filename);return cached;} catch(error) {
    if(cached?.filename===path.resolve(filename)) return {...cached,config_error:error.message};
    throw error;
  }
}
export function clientAllowed(address,config) {
  const ip=address.replace(/^::ffff:/,''); const family=isIP(ip);
  return !!family&&config.blocks.check(ip,family===6?'ipv6':'ipv4');
}
export function saveConfig(raw,expected,filename=configPath(),priorRaw=null) {
  const heldLock=process.env.REVIEW_TRACKER_CONFIG_LOCK;
  if(heldLock){
    // Python holds the lock for the resolved config; parent directories may be
    // reached through aliases such as macOS /var and /private/var.
    let target,owner;
    let isLink;
    try {
      // A symlink as the config file itself has a different adjacent .lock
      // and is replaced by atomic rename; only directory aliases are safe.
      isLink=fs.lstatSync(filename).isSymbolicLink();
      target=fs.realpathSync(filename);owner=fs.realpathSync(heldLock);
    } catch { fail('Cannot verify configuration lock ownership'); }
    if(isLink)fail('A symlinked configuration file cannot be saved; use --config with its real target');
    if(target!==owner)fail('Configuration lock belongs to a different file');
  } else {
    const prior=loadConfig(filename);
    invokeEngine('config_save',{raw,expected,priorRaw:prior.raw,filename:path.resolve(filename),node:process.execPath,runner:path.join(installationRoot,'src/server/config-save.mjs')},{});
    return loadConfig(filename);
  }
  {
    const current=fs.readFileSync(filename,'utf8');if(digest(current)!==expected)fail('Configuration changed; reload before saving');
    const candidate=validateConfig(raw,filename);
    const prior=priorRaw ? validateConfig(priorRaw,filename) : loadConfig(filename); if(candidate.service.id!==prior.service.id)fail('Changing service identity requires a stopped-service operation');
    const listenerFields=['bind','port','allowed_hosts','allowed_client_cidrs','public_base_url'];
    if(fs.existsSync(path.join(prior.service.data_dir,'runtime.json'))&&listenerFields.some(key=>JSON.stringify(prior.service[key])!==JSON.stringify(candidate.service[key])))fail('Listener settings require stopping the service before configuration apply');
    for(const old of Object.values(prior.projects)) {
      const binding=runEngine('bindings',{},old);
      if(binding.needs_recovery)fail('Recover the interrupted baseline before editing configuration');
      if(!fs.existsSync(old.ledger_path))continue;
      const next=candidate.projects[old.project_id];
      if(!next)fail('Archiving initialized projects requires an offline operation; review data has not been removed');
      if(old.ledger_id!==next.ledger_id||old.ledger_path!==next.ledger_path||old.data_dir!==next.data_dir||old.snapshot_root!==next.snapshot_root||old.worktree_root!==next.worktree_root)fail('Changing initialized ledger/data/cache bindings requires explicit offline migration');
      for(const source of old.sources) {
        if(candidate.repositories[source.repository_id]?.root!==source.root)fail('Moving an initialized repository requires explicit offline relocation');
        const replacement=next.sources.find(s=>s.id===source.id);
        if(replacement&&(replacement.repository_id!==source.repository_id||replacement.review_ref!==source.review_ref))fail('Changing initialized source identity or review ref requires offline migration');
      }
      for(const owner of binding.review_refs) {
        const common=fs.realpathSync(path.resolve(owner.root,git(owner.root,['rev-parse','--git-common-dir']).stdout.trim()));
        for(const p of Object.values(candidate.projects))for(const source of p.sources) {
          if(candidate.repositories[source.repository_id].common!==common)continue;
          if(source.development_ref===owner.review_ref)fail('A development ref collides with retained review-ref ownership');
          if(source.review_ref===owner.review_ref&&(p.project_id!==old.project_id||source.id!==owner.source_id))fail('A review ref remains owned by an existing review history');
          const prefix=`refs/review-tracker/${old.project_id}/${old.ledger_id}/${owner.source_id}/commits/`;
          if(source.development_ref.startsWith(prefix)||source.review_ref.startsWith(prefix))fail('A configured ref collides with retained history ownership');
        }
      }
    }
    const temporary=filename+'.'+crypto.randomUUID()+'.tmp';const fd=fs.openSync(temporary,'wx',0o600);
    try{fs.writeFileSync(fd,raw);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    fs.renameSync(temporary,filename);const dir=fs.openSync(path.dirname(filename),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
    cached=candidate;return candidate;
  }
}
export function savePreferences(input,filename=configPath()) {
  const current=loadConfig(filename);
  if(current.config_error||input.config_digest!==current.digest)fail('Configuration changed; reload before saving preferences');
  const project=current.projects[input.project_id];
  if(!project||input.ledger_id!==project.ledger_id)fail('Project or ledger identity mismatch; reload');
  const raw=patchUiConfig(current.raw,input.project_id,input.patch);
  return saveConfig(raw,input.config_digest,filename);
}
export function runEngine(action,input,context) {
  return invokeEngine(action,input,context);
}
function invokeEngine(action,input,context) {
  const binary=process.env.REVIEW_TRACKER_ENGINE;
  const command=binary || process.env.REVIEW_TRACKER_PYTHON || path.join(installationRoot,'.venv/bin/python');
  const args=binary?[action]:[path.join(installationRoot,'service_engine.py'),action];
  const result=spawnSync(command,args,{input:JSON.stringify({...input,_context:context}),encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},maxBuffer:64*1024*1024,timeout:120000});
  if(result.status!==0){let error;try{error=JSON.parse(result.stderr);}catch{error={error:result.error?.code==='ENOENT'?'Review engine is unavailable. Run doctor.':'Review engine failed; inspect local service logs',code:'engine_error'};}throw Object.assign(new Error(error.error),{code:error.code});}
  return JSON.parse(result.stdout);
}
export function catalog(config) {
  return {protocol,ui:config.ui,ui_overrides:config.ui_overrides,service_id:config.service.id,config_digest:config.digest,default_project:config.service.default_project || Object.keys(config.projects)[0] || null,profiles:config.profiles,repositories:Object.entries(config.repositories).map(([id,r])=>({id,root:r.root,development_ref:git(r.root,['symbolic-ref','-q','HEAD'],true).stdout.trim()})),projects:Object.values(config.projects).map(p=>({id:p.project_id,name:p.project_name,ledger_id:p.ledger_id,config_digest:config.digest,reviewer:p.reviewer,ui:p.ui,ui_overrides:p.ui_overrides,sources:p.sources.map(s=>({id:s.id,repository_id:s.repository_id,development_ref:s.development_ref,review_ref:s.review_ref,include:s.include,exclude:s.exclude,line_policy:s.line_policy,structure:s.structure}))}))};
}
export function starterConfig({repository,name,filename=defaultConfigPath(),port=4331}={}) {
  const serviceId=crypto.randomUUID(),projectId=crypto.randomUUID(),ledgerId=crypto.randomUUID();
  const initialUi=effectiveUiPreferences();delete initialUi.reviewer;
  const document={version:2,ui:initialUi,service:{id:serviceId,data_dir:path.join(os.homedir(),'.local/share/review-tracker',serviceId),bind:'127.0.0.1',port,reviewer:'',default_project:repository?projectId:undefined},repositories:{},projects:{},editor_profiles:{none:{label:'No external editor',editor:'none'}}};
  if(repository){const root=fs.realpathSync(repository);const branch=git(root,['symbolic-ref','-q','HEAD'],true).stdout.trim();if(!branch)fail('Choose an existing named development ref for a detached checkout');document.repositories.repo={path:root};document.projects[projectId]={name:name || path.basename(root),ledger_id:ledgerId,sources:[{id:'source',repository:'repo',development_ref:branch,include:['**'],exclude:[],line_policy:'text-v1',structure:'auto'}]};}
  const raw=stringify(document);validateConfig(raw,filename);return raw;
}
