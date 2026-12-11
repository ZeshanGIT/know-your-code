#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolveCommentFiles} from './src/server/comment-files.mjs';
import {loadConfig,configPath,defaultConfigPath,starterConfig,validateConfig,saveConfig,catalog,runEngine} from './src/server/service-core.mjs';
const home=path.dirname(fileURLToPath(import.meta.url));
const argv=process.argv.slice(2),options={};const words=[];
for(let i=0;i<argv.length;i++){if(argv[i].startsWith('--')){const key=argv[i].slice(2);if(['no-browser','json','offline','help','version'].includes(key))options[key]=true;else options[key]=argv[++i];}else words.push(argv[i]);}
if(options.config)process.env.REVIEW_TRACKER_CONFIG=path.resolve(options.config);
const command=words[0]||'open';
const print=v=>console.log(typeof v==='string'?v:JSON.stringify(v,null,2));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function recordPath(config){return path.join(config.service.data_dir,'runtime.json');}
function readRecord(config){try{return JSON.parse(fs.readFileSync(recordPath(config),'utf8'));}catch{return null;}}
async function health(record){try{const r=await fetch(record.control_url+'/api/service/health',{signal:AbortSignal.timeout(1000)});const data=await r.json();return r.ok&&data.service_id===record.service_id&&data.instance_id===record.instance_id;}catch{return false;}}
async function serve(config){
 fs.mkdirSync(config.service.data_dir,{recursive:true,mode:0o700});
 const lock=path.join(config.service.data_dir,'service.lock');
 if(fs.existsSync(lock)){
  const old=readRecord(config);if(old&&await health(old))throw Error('This service is already running');
  const pid=Number(fs.readFileSync(lock,'utf8'));let alive=false;try{if(pid>0){process.kill(pid,0);alive=true;}}catch(e){if(e.code!=='ESRCH')alive=true;}
  if(alive)throw Error('Service lock belongs to a running process; refusing to replace it');fs.unlinkSync(lock);
 }
 const fd=fs.openSync(lock,'wx',0o600);fs.writeSync(fd,String(process.pid));
 const instance=crypto.randomUUID(),token=crypto.randomBytes(32).toString('hex');
 const controlHost=['0.0.0.0','::'].includes(config.service.bind)?'127.0.0.1':config.service.bind;
 const control=`http://${controlHost.includes(':')?'['+controlHost+']':controlHost}:${config.service.port}`;
 const url=config.service.public_base_url||control;
 const record={pid:process.pid,service_id:config.service.id,instance_id:instance,control_url:control,url,token};
 fs.writeFileSync(recordPath(config),JSON.stringify(record),{mode:0o600});
 const env={...process.env,REVIEW_TRACKER_CONFIG:config.filename,REVIEW_TRACKER_HOME:home,REVIEW_TRACKER_INSTANCE:instance,REVIEW_TRACKER_CONTROL:token,HOST:config.service.bind,PORT:String(config.service.port)};
 const engine=path.join(home,'runtime','review-engine');if(fs.existsSync(engine))env.REVIEW_TRACKER_ENGINE=engine;
 const child=spawn(process.execPath,[process.env.REVIEW_TRACKER_SERVER_ENTRY || path.join(home,'dist/server/entry.mjs')],{env,stdio:'inherit',cwd:home});
 let cleaned=false;
 function cleanup(){if(cleaned)return;cleaned=true;try{fs.closeSync(fd);fs.unlinkSync(lock);fs.unlinkSync(recordPath(config));}catch{}}
 for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>child.kill(signal));
 child.on('exit',code=>{cleanup();process.exitCode=code||0;});child.on('error',e=>{cleanup();console.error(e.message);process.exitCode=1;});
 print(`Review tracker service: ${url}`);
}
async function open(config){
 let record=readRecord(config);
 if(!record||!await health(record)){
  fs.mkdirSync(config.service.data_dir,{recursive:true,mode:0o700});const out=fs.openSync(path.join(config.service.data_dir,'service.log'),'a',0o600);
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'serve','--config',config.filename,'--no-browser'],{detached:true,stdio:['ignore',out,out]});child.unref();fs.closeSync(out);
  for(let i=0;i<100;i++){record=readRecord(config);if(record&&await health(record))break;await delay(100);}
  if(!record||!await health(record))throw Error('Service did not start. Inspect '+path.join(config.service.data_dir,'service.log'));
 }
 const url=record.url+(options.project?'/?project='+encodeURIComponent(options.project):'');print(url);
 if(!options['no-browser']){const cmd=process.platform==='darwin'?'open':process.platform==='win32'?'explorer.exe':'xdg-open';const child=spawn(cmd,[url],{stdio:'ignore'});child.on('error',()=>{});child.unref();}
}
try{
 if(command==='version'||options.version){print(JSON.parse(fs.readFileSync(path.join(home,'package.json'),'utf8')).version);}
 else if(['help','--help'].includes(command)||options.help){print('review-tracker init [repository] --config FILE\nreview-tracker serve|open|stop --config FILE [--no-browser]\nreview-tracker config show|validate|apply [FILE] --expected DIGEST\nreview-tracker projects\nreview-tracker status|preview|advance|recover --project ID [--plan UUID --mode finish|rollback]\nreview-tracker request --project ID --action ACTION < request.json\nreview-tracker link [JSON_FILE|-] --project ID\nreview-tracker upgrade --project ID --offline --backup FILE\nreview-tracker doctor');}
 else if(command==='init'){
  const filename=configPath();if(fs.existsSync(filename))throw Error('Configuration already exists; use the app to add projects.');
  const raw=starterConfig({repository:words[1]?path.resolve(words[1]):null,filename,port:Number(options.port||4331)});fs.mkdirSync(path.dirname(filename),{recursive:true,mode:0o700});fs.writeFileSync(filename,raw,{flag:'wx',mode:0o600});print(filename);
 }else if(command==='config'&&words[1]==='validate'&&words[2]){
  const candidate=path.resolve(words[2]);print(catalog(validateConfig(fs.readFileSync(candidate,'utf8'),options.config?configPath():candidate)));
 }else{
  const config=loadConfig();
  if(command==='serve')await serve(config);
  else if(command==='open')await open(config);
  else if(command==='stop'){
   const record=readRecord(config);if(!record||!await health(record))throw Error('No matching running service found');
   const r=await fetch(record.control_url+'/api/service/shutdown',{method:'POST',headers:{Origin:new URL(record.control_url).origin,Authorization:'Bearer '+record.token,'Content-Type':'application/json'},body:'{}'});if(!r.ok)throw Error('Service rejected shutdown');print('Service stopping');
  }else if(command==='config'){
   if(words[1]==='show')print(options.json?{raw:config.raw,digest:config.digest,...catalog(config)}:config.raw);
   else if(words[1]==='validate'){const raw=words[2]?fs.readFileSync(path.resolve(words[2]),'utf8'):config.raw;print(catalog(validateConfig(raw,config.filename)));}
   else if(words[1]==='apply'){if(!words[2]||!options.expected)throw Error('Use config apply FILE --expected DIGEST');print(catalog(saveConfig(fs.readFileSync(path.resolve(words[2]),'utf8'),options.expected,config.filename)));}
   else throw Error('Use config show, validate or apply');
  }else if(command==='projects')print(catalog(config));
  else if(command==='doctor'){
   const projects=[];for(const p of Object.values(config.projects)){try{const s=runEngine('status',{},p);projects.push({id:p.project_id,ok:true,baseline:s.baseline,needs_recovery:s.needs_recovery});}catch(e){projects.push({id:p.project_id,ok:false,error:e.message});}}
   print({service_id:config.service.id,config:config.filename,config_error:config.config_error||null,projects});if(projects.some(p=>!p.ok))process.exitCode=1;
  }else{
   const id=options.project||config.service.default_project;
   const project=config.projects[id];if(!project)throw Error('Select a configured --project ID');
   let input={};if(command==='link'&&words[1]&&words[1]!=='-')input=JSON.parse(fs.readFileSync(path.resolve(words[1]),'utf8'));else if(!process.stdin.isTTY){const chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);const text=Buffer.concat(chunks).toString('utf8').trim();if(text)input=JSON.parse(text);}
   const identity={project_id:project.project_id,ledger_id:project.ledger_id,config_digest:config.digest};
   for(const key of Object.keys(identity))if(input[key]!==undefined&&input[key]!==identity[key])throw Error('Request '+key+' differs from the configured project; reload');
   if(command==='advance'&&!options.plan&&!input.plan_id)throw Error('Run review-tracker preview first, then pass its plan_id with --plan to confirm the baseline update.');
   const action={preview:'advance_preview',advance:'advance',recover:'recover',status:'status',link:'highlight_create',upgrade:'upgrade'}[command]||options.action;
   if(!action)throw Error('Unknown command');
   if(command==='upgrade'){
    if(!options.offline||!options.backup)throw Error('Upgrade requires --offline --backup FILE');
    const rec=readRecord(config);if(rec&&await health(rec))throw Error('Stop the service before offline upgrade');
    input.backup=path.resolve(options.backup);
   }
   if(command==='link'){
    input=resolveCommentFiles(input);const status=runEngine('status',{},project);
    input={baseline:status.baseline?.id??null,revision:status.baseline?.revision??null,...input};
   }
   if(options.plan)input.plan_id=options.plan;if(options.mode)input.mode=options.mode;
   if(options.actor)input.actor=options.actor;
   if(['preview','advance','recover'].includes(command)){const s=runEngine('status',{},project);input={baseline:s.baseline?.id??null,revision:s.baseline?.revision??null,actor:project.reviewer,...input};}
   const result=runEngine(action,{...input,...identity},project);
   if(command==='link'){const base=config.service.public_base_url || `http://127.0.0.1:${config.service.port}`;const url=new URL('/',base);url.searchParams.set('project',id);url.searchParams.set('ledger',project.ledger_id);url.searchParams.set('highlight',result.id||result.highlight_id);print(url.toString());}else print(result);
  }
 }
}catch(error){console.error(JSON.stringify({error:error.message,code:error.code||'cli_error'}));process.exitCode=1;}
