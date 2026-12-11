// Stored reports remain immutable; dismissing changes only this browser's display.
export function bannerReport(latest, stored) {
 if(stored && stored.id && ((stored.highlights?.length||0)>0 || (stored.deleted?.length||0)>0)) return {id:stored.id,source:'incoming'};
 const summary=latest?.reopened;
 if(latest?.highlight_id && summary && ['newly_reopened','outstanding_carried','outstanding','deleted'].some(key=>Number(summary[key])>0)) return {id:latest.highlight_id,source:'advance'};
 return null;
}
const key=(prefix,id)=>`${prefix}-dismissed-report:${id}`;
export function reportDismissed(storage,prefix,id) {try{return storage?.getItem(key(prefix,id))==='true';}catch{return false;}}
export function dismissReport(storage,prefix,id) {try{storage?.setItem(key(prefix,id),'true');}catch{}}
export function restoreReport(storage,prefix,id) {try{storage?.removeItem(key(prefix,id));}catch{}}
