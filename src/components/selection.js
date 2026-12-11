// A single selected line is a complete range; a second distinct click extends it.
export function selectLine(start,end,line) {
 const current=Number(start), last=Number(end);
 if(!start || !end || current!==last) return [String(line),String(line)];
 if(current===line) return ['',''];
 return [String(Math.min(current,line)),String(Math.max(current,line))];
}
