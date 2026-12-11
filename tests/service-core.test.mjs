import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
process.env.REVIEW_TRACKER_HOME=app;
process.env.REVIEW_TRACKER_PYTHON=path.join(app,'.venv/bin/python');
const {validateConfig,loadConfig,saveConfig,digest,runEngine}=await import('../src/server/service-core.mjs');
const quote=JSON.stringify;
function fixture(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'review-core-test-'));
  const repo=path.join(dir,'repo');fs.mkdirSync(repo);
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',env:{...process.env,GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'},stdio:['ignore','pipe','pipe']}).trim();
  git('init','-b','dev');fs.writeFileSync(path.join(repo,'hello.rs'),'fn example() {}\n');git('add','--all');git('commit','-m','fixture');git('branch','other');
  const filename=path.join(dir,'config.toml');
  const raw=`# Keep this comment exactly\nversion = 2\n[service]\nid = "service1"\ndata_dir = ${quote(path.join(dir,'data'))}\nreviewer = "Reviewer"\n[repositories.repo]\npath = ${quote(repo)}\n[projects.alpha]\nname = "Alpha"\nledger_id = "ledger1"\nsources = [{id="src", repository="repo", development_ref="refs/heads/dev", include=["**"], line_policy="text-v1", structure="auto"}]\n`;
  fs.writeFileSync(filename,raw);
  return {dir,repo,filename,raw,git};
}
function identity(project,hash,extra={}){return {project_id:project.project_id,ledger_id:project.ledger_id,config_digest:hash,...extra};}

test('config validates schema, safe scopes and cross-project ref ownership',()=>{
  const f=fixture();const parsed=validateConfig(f.raw,f.filename);
  assert.equal(parsed.projects.alpha.sources[0].development_ref,'refs/heads/dev');
  assert.throws(()=>validateConfig(f.raw.replace('version = 2','version = 1'),f.filename),/version/i);
  assert.throws(()=>validateConfig(f.raw.replace('include=["**"]','include=["../*"]'),f.filename),/scope glob/i);
  const second=`\n[projects.beta]\nname="Beta"\nledger_id="ledger2"\nsources=[{id="src",repository="repo",development_ref="refs/heads/other",review_ref="refs/heads/review-tracker/alpha/ledger1/src/baseline",include=["**"]}]\n`;
  assert.throws(()=>validateConfig(f.raw+second,f.filename),/already owned/i);
  const cross=f.raw.replace('development_ref="refs/heads/dev", include', 'development_ref="refs/heads/dev", review_ref="refs/heads/other", include')+second.replace('review_ref="refs/heads/review-tracker/alpha/ledger1/src/baseline",','');
  assert.throws(()=>validateConfig(cross,f.filename),/collides/i);
});

test('config save is CAS guarded and preserves exact comments and text',()=>{
  const f=fixture(), next=f.raw+'\n# User-authored note\n';
  assert.throws(()=>saveConfig(next,'wrong-digest',f.filename),/changed/i);
  assert.equal(fs.readFileSync(f.filename,'utf8'),f.raw);
  const saved=saveConfig(next,digest(f.raw),f.filename);
  assert.equal(fs.readFileSync(f.filename,'utf8'),next);
  assert.equal(saved.digest,digest(next));
  assert.equal(fs.existsSync(saved.projects.alpha.ledger_path),false);
});

test('config save through a symlinked directory recognizes the held lock and preserves CAS',async()=>{
  const f=fixture(), config=validateConfig(f.raw,f.filename), project=config.projects.alpha;
  const plan=runEngine('advance_preview',identity(project,config.digest,{baseline:null,revision:null}),project);
  runEngine('advance',identity(project,config.digest,{baseline:null,revision:null,plan_id:plan.plan_id,actor:'Reviewer'}),project);
  const ledgerBefore=fs.readFileSync(project.ledger_path), alias=path.join(f.dir,'alias');
  fs.symlinkSync(f.dir,alias,'dir');
  const aliasConfig=path.join(alias,'config.toml'), candidate=path.join(f.dir,'candidate.toml');
  const next=f.raw+'\n# User-authored note\n';fs.writeFileSync(candidate,next);
  async function apply(expected){
    const worker=spawnCaptured(process.execPath,[path.join(app,'review-tracker.mjs'),'config','apply',candidate,'--config',aliasConfig,'--expected',expected],{detached:true});
    worker.child.stdin.end();let timer;
    try {
      return await Promise.race([worker.done,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('config save timed out waiting for the lock')),10000);})]);
    } finally {
      clearTimeout(timer);
      // Kill the entire subprocess group, including any Python lock waiters.
      try{process.kill(-worker.child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}
      await worker.done;
    }
  }
  const saved=await apply(digest(f.raw));assert.equal(saved.code,0,saved.stderr);
  assert.equal(fs.readFileSync(f.filename,'utf8'),next);
  assert.equal((fs.readFileSync(f.filename,'utf8').match(/# User-authored note/g)||[]).length,1);
  assert.deepEqual(fs.readFileSync(project.ledger_path),ledgerBefore);
  const stale=await apply(digest(f.raw));assert.notEqual(stale.code,0);assert.match(stale.stderr,/changed/i);
  assert.equal(fs.readFileSync(f.filename,'utf8'),next);assert.deepEqual(fs.readFileSync(project.ledger_path),ledgerBefore);
});

test('unverifiable or unrelated config lock ownership fails closed',()=>{
  const f=fixture(), original=process.env.REVIEW_TRACKER_CONFIG_LOCK;
  try {
    process.env.REVIEW_TRACKER_CONFIG_LOCK=path.join(f.dir,'missing.toml');
    assert.throws(()=>saveConfig(f.raw,digest(f.raw),f.filename),/Cannot verify configuration lock ownership/);
    const other=path.join(f.dir,'other.toml');fs.writeFileSync(other,f.raw);
    process.env.REVIEW_TRACKER_CONFIG_LOCK=other;
    assert.throws(()=>saveConfig(f.raw,digest(f.raw),f.filename),/different file/);
    const alias=path.join(f.dir,'file-link.toml');fs.symlinkSync(f.filename,alias);
    process.env.REVIEW_TRACKER_CONFIG_LOCK=f.filename;
    assert.throws(()=>saveConfig(f.raw,digest(f.raw),alias),/symlinked configuration file/);
    assert.equal(fs.readFileSync(f.filename,'utf8'),f.raw);
  } finally {if(original===undefined)delete process.env.REVIEW_TRACKER_CONFIG_LOCK;else process.env.REVIEW_TRACKER_CONFIG_LOCK=original;}
});

test('status on an uninitialized project does not create a ledger or registration',()=>{
  const f=fixture(),config=validateConfig(f.raw,f.filename),project=config.projects.alpha;
  assert.equal(runEngine('status',{},project).baseline,null);
  assert.equal(fs.existsSync(project.ledger_path),false);
  assert.equal(fs.existsSync(path.join(project.data_dir,'projects',project.project_id,'registration.json')),false);
});

test('initialized project forbids rebinding its ledger and owned review ref',()=>{
  const f=fixture(),config=validateConfig(f.raw,f.filename),project=config.projects.alpha;
  const preview=runEngine('advance_preview',identity(project,config.digest,{baseline:null,revision:null}),project);
  runEngine('advance',identity(project,config.digest,{baseline:null,revision:null,plan_id:preview.plan_id,actor:'Reviewer'}),project);
  const changedLedger=f.raw.replace('ledger_id = "ledger1"','ledger_id = "ledger2"');
  assert.throws(()=>saveConfig(changedLedger,digest(f.raw),f.filename),/offline migration/i);
  const changedRef=f.raw.replace('development_ref="refs/heads/dev", include', 'development_ref="refs/heads/dev", review_ref="refs/review-tracker/other/ref", include');
  assert.throws(()=>saveConfig(changedRef,digest(f.raw),f.filename),/review ref|offline migration/i);
  assert.equal(fs.readFileSync(f.filename,'utf8'),f.raw);
});

test('historical review-ref ownership remains reserved after source removal',()=>{
  const f=fixture(),config=validateConfig(f.raw,f.filename),project=config.projects.alpha;
  const preview=runEngine('advance_preview',identity(project,config.digest,{baseline:null,revision:null}),project);
  runEngine('advance',identity(project,config.digest,{baseline:null,revision:null,plan_id:preview.plan_id,actor:'Reviewer'}),project);
  const withoutOld=f.raw.replace('id="src", repository="repo"','id="replacement", repository="repo"');
  const saved=saveConfig(withoutOld,digest(f.raw),f.filename);
  const reuse=`\n[projects.beta]\nname="Beta"\nledger_id="ledger2"\nsources=[{id="src",repository="repo",development_ref="refs/heads/other",review_ref="refs/heads/review-tracker/alpha/ledger1/src/baseline",include=["**"]}]\n`;
  assert.throws(()=>saveConfig(withoutOld+reuse,saved.digest,f.filename),/remains owned/i);
  assert.equal(fs.readFileSync(f.filename,'utf8'),withoutOld);
});

test('pending recovery prevents even harmless configuration edits',()=>{
  const f=fixture(),config=validateConfig(f.raw,f.filename),project=config.projects.alpha;
  const preview=runEngine('advance_preview',identity(project,config.digest,{baseline:null,revision:null}),project);
  fs.writeFileSync(path.join(f.repo,'new.rs'),'fn newer() {}\n');f.git('add','--all');f.git('commit','-m','newer');
  assert.throws(()=>runEngine('advance',identity(project,config.digest,{baseline:null,revision:null,plan_id:preview.plan_id,actor:'Reviewer'}),project),/changed since preview/i);
  assert.throws(()=>saveConfig(f.raw+'\n# attempted edit\n',digest(f.raw),f.filename),/recover.*before editing/i);
  assert.equal(fs.readFileSync(f.filename,'utf8'),f.raw);
});

function spawnCaptured(command,args,options={}) {
  const child=spawn(command,args,{...options,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';
  child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);
  const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',(code,signal)=>resolve({code,signal,stdout,stderr}));});
  return {child,done};
}
async function lockedConfig(filename) {
  const script='import fcntl,sys,time\nf=open(sys.argv[1],"a+")\nfcntl.flock(f,fcntl.LOCK_EX)\nprint("locked",flush=True)\ntime.sleep(30)';
  const holder=spawnCaptured(process.env.REVIEW_TRACKER_PYTHON,['-c',script,filename+'.lock']);
  await new Promise((resolve,reject)=>{holder.child.stdout.once('data',resolve);holder.child.once('error',reject);holder.child.once('exit',()=>reject(Error('lock holder exited early')));});
  return holder;
}

test('kernel config lock is released when its holder is killed',async()=>{
  const f=fixture(), holder=await lockedConfig(f.filename);
  const worker=spawnCaptured(process.execPath,[path.join(app,'review-tracker.mjs'),'config','apply',f.filename,'--config',f.filename,'--expected',digest(f.raw)]);
  try {
    await new Promise(resolve=>setTimeout(resolve,250));assert.equal(worker.child.exitCode,null);
    holder.child.kill('SIGKILL');await holder.done;
    const result=await worker.done;assert.equal(result.code,0,result.stderr);
    assert.equal(fs.readFileSync(f.filename,'utf8'),f.raw);
  } finally {holder.child.kill('SIGKILL');worker.child.kill('SIGKILL');}
});

test('queued mutation rechecks config digest after acquiring the shared lock',async()=>{
  const f=fixture(), holder=await lockedConfig(f.filename);
  const worker=spawnCaptured(process.execPath,[path.join(app,'review-tracker.mjs'),'preview','--config',f.filename,'--project','alpha']);
  try {
    worker.child.stdin.end();await new Promise(resolve=>setTimeout(resolve,350));assert.equal(worker.child.exitCode,null);
    fs.appendFileSync(f.filename,'\n# concurrent change\n');holder.child.kill('SIGKILL');await holder.done;
    const result=await worker.done;assert.notEqual(result.code,0);assert.match(result.stderr,/configuration changed/i);
    const cfg=validateConfig(fs.readFileSync(f.filename,'utf8'),f.filename);assert.equal(fs.existsSync(cfg.projects.alpha.ledger_path),false);
  } finally {holder.child.kill('SIGKILL');worker.child.kill('SIGKILL');}
});

test('CLI rejects caller-supplied mismatched ledger and digest',()=>{
  const f=fixture();for(const input of [{ledger_id:'other'},{config_digest:'stale'}]){
    assert.throws(()=>execFileSync(process.execPath,[path.join(app,'review-tracker.mjs'),'request','--config',f.filename,'--project','alpha','--action','status'],{input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe']}),error=>/differs from the configured project/.test(error.stderr));
  }
});

test('CLI consumes a large delayed stdin stream before validating request identity',async()=>{
  const f=fixture(),worker=spawnCaptured(process.execPath,[path.join(app,'review-tracker.mjs'),'request','--config',f.filename,'--project','alpha','--action','status']);
  worker.child.stdin.write('{"padding":"'+ 'x'.repeat(200000));
  await new Promise(resolve=>setTimeout(resolve,150));
  worker.child.stdin.end('","ledger_id":"other"}');
  const result=await worker.done;
  assert.notEqual(result.code,0);assert.match(result.stderr,/differs from the configured project/);
  assert.doesNotMatch(result.stderr,/EAGAIN|Unexpected end/);
});

test('queued configuration save observes a prepared advance before it can write',async()=>{
  const f=fixture(), holder=await lockedConfig(f.filename);
  const candidate=path.join(f.dir,'candidate.toml');fs.writeFileSync(candidate,f.raw+'\n# new config\n');
  const worker=spawnCaptured(process.execPath,[path.join(app,'review-tracker.mjs'),'config','apply',candidate,'--config',f.filename,'--expected',digest(f.raw)]);
  try {
    worker.child.stdin.end();await new Promise(resolve=>setTimeout(resolve,350));assert.equal(worker.child.exitCode,null);
    const pending=path.join(f.dir,'data','intents','alpha','ledger1','pending.json');fs.mkdirSync(path.dirname(pending),{recursive:true});
    fs.writeFileSync(pending,JSON.stringify({plan_id:'fixture',phase:'prepared'}));
    holder.child.kill('SIGKILL');await holder.done;
    const result=await worker.done;assert.notEqual(result.code,0);assert.match(result.stderr,/recover.*before editing/i);
    assert.equal(fs.readFileSync(f.filename,'utf8'),f.raw);
  } finally {holder.child.kill('SIGKILL');worker.child.kill('SIGKILL');}
});

test('cached last valid config can repair an external invalid edit without bypassing binding guards',()=>{
  const f=fixture();loadConfig(f.filename);
  const invalid=f.raw+'\n[invalid';fs.writeFileSync(f.filename,invalid);
  assert.match(loadConfig(f.filename).config_error,/TOML/);
  const repaired=f.raw+'\n# repaired from app\n';
  const saved=saveConfig(repaired,digest(invalid),f.filename);
  assert.equal(saved.raw,repaired);assert.equal(fs.readFileSync(f.filename,'utf8'),repaired);
});

test('configuration-backed preferences merge defaults, preserve reviewer fallback and validate editor mappings',()=>{
 const f=fixture();
 const c=validateConfig(f.raw+'\n[ui]\ntheme="dark"\nsyntax_theme="github"\ntoolbar_pinned=[]\n[projects.alpha.ui]\nfiles_visible=false\n',f.filename);
 assert.equal(c.projects.alpha.ui.reviewer,'Reviewer');
 assert.equal(c.projects.alpha.ui.theme,'dark');
 assert.equal(c.projects.alpha.ui.syntax_theme,'github');
 assert.equal(validateConfig(f.raw+'\n[ui]\nsyntax_theme="github"\n[projects.alpha.ui]\nsyntax_theme="gruvbox"\n',f.filename).projects.alpha.ui.syntax_theme,'gruvbox');
 assert.throws(()=>validateConfig(f.raw+'\n[ui]\nsyntax_theme="unknown"\n',f.filename),/Invalid syntax_theme/);
 assert.deepEqual(c.projects.alpha.ui.toolbar_pinned,[]);
 assert.equal(c.projects.alpha.ui.files_visible,false);
 assert.equal(c.projects.alpha.ui.toolbar_anchor_fraction,0.5);
 for(const value of ['false','0','""'])assert.throws(()=>validateConfig(f.raw+'\n[ui]\ntheme='+value+'\n',f.filename));
 assert.throws(()=>validateConfig(f.raw+'\n[projects.alpha.ui]\neditor_profile="missing"\n',f.filename),/editor_profile/);
 assert.throws(()=>validateConfig('ui=false\n'+f.raw,f.filename),/UI preferences must be a table/);
 assert.throws(()=>validateConfig(f.raw+'\nui=false\n',f.filename),/UI preferences must be a table/);
});
test('preference patch saves under config CAS without changing any ledger bytes',async()=>{
 const {savePreferences,catalog}=await import('../src/server/service-core.mjs');
 const f=fixture();let c=validateConfig(f.raw,f.filename),p=c.projects.alpha;
 const plan=runEngine('advance_preview',identity(p,c.digest,{baseline:null,revision:null}),p);
 runEngine('advance',identity(p,c.digest,{baseline:null,revision:null,plan_id:plan.plan_id,actor:'Reviewer'}),p);
 const before=fs.readFileSync(p.ledger_path);
 const next=savePreferences({project_id:'alpha',ledger_id:'ledger1',config_digest:c.digest,patch:{theme:'dark',syntax_theme:'catppuccin',toolbar_pinned:['open-review','human'],toolbar_anchor_fraction:.25}},f.filename);
 assert.ok(next.raw.startsWith(f.raw));assert.equal(catalog(next).projects[0].ui.theme,'dark');assert.equal(catalog(next).projects[0].ui.syntax_theme,'catppuccin');
 assert.equal(catalog(next).projects[0].ui_overrides.toolbar_anchor_fraction,.25);
 assert.deepEqual(fs.readFileSync(p.ledger_path),before);
 assert.throws(()=>savePreferences({project_id:'alpha',ledger_id:'wrong',config_digest:next.digest,patch:{theme:'light'}},f.filename),/identity mismatch/);
 assert.throws(()=>savePreferences({project_id:'alpha',ledger_id:'ledger1',config_digest:c.digest,patch:{theme:'light'}},f.filename),/changed/);
 assert.equal(fs.readFileSync(f.filename,'utf8'),next.raw);
});

test('new configuration leaves reviewer inheritable from the service default',async()=>{
 const {starterConfig}=await import('../src/server/service-core.mjs');
 const {parse,stringify}=await import('smol-toml');
 const f=fixture(), document=parse(starterConfig({repository:f.repo,filename:f.filename}));
 assert.equal(Object.hasOwn(document.ui,'reviewer'),false);
 document.service.reviewer='New reviewer';
 const config=validateConfig(stringify(document),f.filename);
 assert.equal(config.ui.reviewer,'New reviewer');
 assert.equal(Object.values(config.projects)[0].ui.reviewer,'New reviewer');
});
