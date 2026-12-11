import fs from 'node:fs';
import {loadConfig,catalog,validateConfig,saveConfig,runEngine,digest,savePreferences} from '../../../server/service-core.mjs';
export const prerender=false;
const reads=new Set(['status','file','operation_status','bindings','highlight']);
const writes=new Set(['advance_preview','advance','recover','mark','highlight_create','stage_add','stage_remove','stage_commit','materialize','annotation_add','annotation_update','annotation_remove']);
const response=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
export async function ALL({request,params,url,clientAddress}) {
  try {
    const config=loadConfig();
    const host=request.headers.get('host');
    if(!config.service.allowed_hosts.some(h=>host===h||host?.startsWith(h+':')))return response({error:'Host is not allowed'},403);
    const route=(params.route||'').split('/');
    const read=request.method==='GET';
    if(!read && request.method!=='POST')return response({error:'Method not allowed'},405);
    if(!read&&request.headers.get('origin')!==`http://${host}`)return response({error:'Origin is not allowed'},403);
    let input;
    if(read)input=Object.fromEntries(url.searchParams);
    else {const raw=await request.text();if(Buffer.byteLength(raw)>2*1024*1024)return response({error:'Request is too large'},413);input=JSON.parse(raw);}
    if(route.length===1){
      const action=route[0];
      if(read&&action==='health')return response({protocol:2,service_id:config.service.id,instance_id:process.env.REVIEW_TRACKER_INSTANCE || null});
      if(read&&action==='catalog')return response({...catalog(config),config_error:config.config_error||null});
      if(read&&action==='config'){const raw=fs.readFileSync(config.filename,'utf8');return response({raw,digest:digest(raw),error:config.config_error||null});}
      if(!read&&action==='config_validate'){const candidate=validateConfig(input.raw,config.filename);return response(catalog(candidate));}
      if(!read&&action==='preferences_save'){const next=savePreferences(input,config.filename);return response({...catalog(next),config_error:next.config_error||null});}
      if(!read&&action==='config_save'){const next=saveConfig(input.raw,input.digest,config.filename);return response(catalog(next));}
      if(!read&&action==='shutdown'){
        const ip=clientAddress.replace(/^::ffff:/,'');
        if(!['127.0.0.1','::1'].includes(ip)||!process.env.REVIEW_TRACKER_CONTROL||request.headers.get('authorization')!==`Bearer ${process.env.REVIEW_TRACKER_CONTROL}`)return response({error:'Local service control required'},403);
        setTimeout(()=>process.kill(process.pid,'SIGTERM'),100);return response({ok:true});
      }
      return response({error:'Unknown service action'},404);
    }
    if(route.length!==3||route[0]!=='projects')return response({error:'Unknown project route'},404);
    const [,id,action]=route,context=config.projects[id];
    if(!context)return response({error:'Project not found'},404);
    if((read&&!reads.has(action))||(!read&&!writes.has(action)))return response({error:'Method or action not allowed'},405);
    if(input.project_id!==id || input.ledger_id!==context.ledger_id)return response({error:'Project or ledger identity changed; reload',code:'identity_mismatch'},409);
    if(!read&&(config.config_error||input.config_digest!==config.digest))return response({error:'Configuration changed; reload',code:'stale_config'},409);
    return response(runEngine(action,input,context));
  } catch(error){return response({error:error.message,code:error.code||'invalid_request'},/changed|stale|mismatch|recovery/i.test(error.message)?409:400);}
}
