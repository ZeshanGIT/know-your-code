export function reviewPace(files,activity){
 const remaining=files.reduce((n,f)=>n+Math.max(0,f.total-f.human-f.agent),0);
 const reviewed=activity.reduce((n,day)=>n+day.lines,0);
 const perDay=activity.length?reviewed/activity.length:0;
 return {remaining,reviewed,perDay,days:remaining===0?0:(perDay>0?Math.ceil(remaining/perDay):null)};
}
