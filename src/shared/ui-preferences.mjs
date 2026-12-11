import {DEFAULT_SYNTAX_THEME, SYNTAX_THEME_IDS} from './syntax-themes.mjs';
export const UI_DEFAULTS = Object.freeze({toolbar_pinned:['human','stage','annotation','open-review'],toolbar_anchor_fraction:0.5,theme:'light',syntax_theme:DEFAULT_SYNTAX_THEME,review_mode:'lines',overview_visible:false,files_visible:true,file_sidebar_width:270,editor_profile:'none',reviewer:'',signature_visibility:'all',group_by_visibility:false});
export const UI_ACTIONS = ['human','stage','annotation','open-review','copy','open-live','deferred','pending'];
export function validateUiPreferences(value = {}) {
  if(!value || typeof value!=='object' || Array.isArray(value))throw Error('UI preferences must be a table');
  for(const [key,item] of Object.entries(value)) {
    if(!Object.hasOwn(UI_DEFAULTS,key))throw Error(`Unknown UI preference ${key}`);
    if(key==='toolbar_pinned') {if(!Array.isArray(item)||item.some(x=>!UI_ACTIONS.includes(x))||new Set(item).size!==item.length)throw Error('toolbar_pinned must contain unique supported action IDs');}
    else if(key==='toolbar_anchor_fraction') {if(typeof item!=='number'||!Number.isFinite(item)||item<=0||item>=1)throw Error('toolbar_anchor_fraction must be between 0 and 1');}
    else if(key==='file_sidebar_width') {if(!Number.isInteger(item)||item<180||item>600)throw Error('file_sidebar_width must be an integer from 180 to 600');}
    else if(['overview_visible','files_visible','group_by_visibility'].includes(key)) {if(typeof item!=='boolean')throw Error(`${key} must be boolean`);}
    else if(key==='reviewer') {if(typeof item!=='string'||item.length>256||/[\x00-\x1f]/.test(item))throw Error('reviewer must be a single-line name of at most 256 characters');}
    else if(key==='editor_profile') {if(typeof item!=='string'||!item||!/^[A-Za-z0-9_-]{1,100}$/.test(item))throw Error('Invalid editor_profile');}
    else {const options={theme:['light','dark'],syntax_theme:SYNTAX_THEME_IDS,review_mode:['lines','signatures'],signature_visibility:['all','pub','private']};if(!options[key].includes(item))throw Error(`Invalid ${key}`);}
  }
  return {...value};
}
export function effectiveUiPreferences(global={},project={},reviewer='') {return {...UI_DEFAULTS,reviewer,...global,...project};}
