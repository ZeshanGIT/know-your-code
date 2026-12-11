// Signature selection follows the units currently on screen, not hidden ones.
export function selectSignatures(state, clicked, order, {toggle=false, range=false}={}) {
  const selected=Array.isArray(state?.selected)?state.selected:[];
  const anchor=state?.anchor??null;
  const visible=new Set(order);
  if(!visible.has(clicked)) return {selected:selected.filter(ord=>visible.has(ord)), anchor:visible.has(anchor)?anchor:null};
  if(range){
    const anchorOrd=visible.has(anchor)?anchor:clicked;
    const start=order.indexOf(anchorOrd), end=order.indexOf(clicked);
    const span=order.slice(Math.min(start,end), Math.max(start,end)+1);
    if(toggle){
      const keep=new Set([...selected.filter(ord=>visible.has(ord)), ...span]);
      return {selected:order.filter(ord=>keep.has(ord)), anchor:anchorOrd};
    }
    return {selected:span, anchor:anchorOrd};
  }
  if(toggle){
    const have=new Set(selected);
    if(have.has(clicked)) have.delete(clicked); else have.add(clicked);
    return {selected:order.filter(ord=>have.has(ord)), anchor:clicked};
  }
  return {selected:[clicked], anchor:clicked};
}
