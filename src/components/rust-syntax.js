// The optional parser is initialized once by the UI. Until it is ready, callers
// retain the existing syntax colors; a failed load leaves that fallback intact.
let parser = null, version = 0, pending = null;
const listeners = new Set();
export const rustSyntaxVersion = () => version;
export function subscribeRustSyntax(listener) { listeners.add(listener); return () => listeners.delete(listener); }
export function initializeRustSyntax({runtimeUrl, grammarUrl}) {
  if (!pending) pending = (async () => {
    try {
      const {Parser, Language} = await import('web-tree-sitter');
      await Parser.init({locateFile: () => String(runtimeUrl)});
      const language = await Language.load(String(grammarUrl));
      const next = new Parser(); next.setLanguage(language); parser = next;
      version++; for (const listener of listeners) listener();
      return true;
    } catch (error) { console.error('Rust syntax parser unavailable:', error); return false; }
  })();
  return pending;
}

// Classes augment the existing highlighter. Tree-sitter supplies syntactic
// roles only: no cross-file name resolution or inferred symbol identity.
export function rustSyntaxRanges(source) {
  if (!parser || !source) return [];
  const tree = parser.parse(source);
  if (!tree) return [];
  const ranges = [], delimiters = [];
  const opens = {'(':')','[':']','{':'}','<':'>'};
  const closes = new Set(Object.values(opens));
  const keywords = new Set(['as','async','await','break','const','continue','dyn','else','enum','extern','fn','for','if','impl','in','let','loop','match','mod','move','mut','pub','ref','return','static','struct','trait','type','union','unsafe','use','where','while']);
  function visit(node) {
    if (/^(?:line_comment|block_comment|(?:raw_)?(?:byte_)?string_literal|char_literal)$/.test(node.type)) return;
    const parent = node.parent;
    // Scoped names and turbofish calls still expose the final identifier as
    // the callable name; classify its syntactic role without resolving symbols.
    let callable = node;
    if (parent?.type === 'scoped_identifier' && parent.childForFieldName('name')?.id === node.id) callable = parent;
    if (callable.parent?.type === 'generic_function' && callable.parent.childForFieldName('function')?.id === callable.id) callable = callable.parent;
    const isCall = callable.parent?.type === 'call_expression' && callable.parent.childForFieldName('function')?.id === callable.id;
    const isMacro = callable.parent?.type === 'macro_invocation' && callable.parent.childForFieldName('macro')?.id === callable.id;
    const nameField = parent?.childForFieldName('name');
    const isName = nameField?.id === node.id;
    let category = '';
    if (node.type === 'super' || (['crate','self'].includes(node.type) && ['scoped_identifier','scoped_type_identifier','use_declaration'].includes(parent?.type))) category = 'rust-path-keyword';
    else if (node.childCount === 0 && keywords.has(node.type)) category = 'rust-keyword';
    else if (node.type === 'identifier' && ['const_item','static_item'].includes(parent?.type) && isName) category = 'rust-constant';
    else if (node.type === 'type_identifier' || node.type === 'primitive_type') category = 'rust-type';
    else if (node.type === 'identifier' && ['function_item','function_signature_item'].includes(parent?.type) && isName) category = 'rust-function';
    else if ((node.type === 'identifier' && isMacro) || (node.type === '!' && parent?.type === 'macro_invocation')) category = 'rust-macro';
    else if (node.type === 'identifier' && isCall) category = 'rust-function';
    else if (node.type === 'identifier' && parent?.type === 'parameter' && parent.childForFieldName('pattern')?.id === node.id) category = 'rust-parameter';
    else if (node.type === 'field_identifier') {
      const expression = parent?.type === 'field_expression' ? parent : null;
      const target = expression?.parent?.type === 'generic_function' ? expression.parent : expression;
      category = target?.parent?.type === 'call_expression' && target.parent.childForFieldName('function')?.id === target.id ? 'rust-method' : 'rust-field';
    }
    else if (node.type === 'lifetime') category = 'rust-lifetime';
    if (category) ranges.push({start:node.startIndex,end:node.endIndex,classes:category});
    if (node.type === 'lifetime') return;
    const type = node.type;
    const angle = type === '<' || type === '>';
    if ((opens[type] || closes.has(type)) && (!angle || parent?.type === 'type_arguments' || parent?.type === 'type_parameters'))
      delimiters.push({type,start:node.startIndex,end:node.endIndex});
    for (const child of node.children) visit(child);
  }
  try {
    visit(tree.rootNode);
    const stack = [];
    for (const part of delimiters) {
      if (opens[part.type]) stack.push({ ...part, depth: stack.length });
      else if (stack.length && opens[stack[stack.length-1].type] === part.type) {
        const start = stack.pop(), classes = `rust-bracket-${start.depth % 3}`;
        ranges.push({start:start.start,end:start.end,classes}, {start:part.start,end:part.end,classes});
      }
    }
    return ranges.sort((a,b)=>a.start-b.start || a.end-b.end);
  } finally { tree.delete(); }
}

export function applyRustSyntax(source, tokens) {
  if (!parser || tokens.map(token=>token.text).join('') !== source) return tokens;
  let ranges;
  try { ranges = rustSyntaxRanges(source); } catch { return tokens; }
  if (!ranges.length) return tokens;
  let offset=0, index=0;
  const result=[];
  for (const token of tokens) {
    let pos=offset; const end=offset+token.text.length;
    while (pos < end) {
      while (index < ranges.length && ranges[index].end <= pos) index++;
      const range=ranges[index];
      const active=range && range.start <= pos && pos < range.end;
      const next=Math.min(end, active ? range.end : (range?.start ?? end));
      if (next <= pos) break;
      result.push({text:source.slice(pos,next), classes:[token.classes,active ? range.classes : ''].filter(Boolean).join(' ')});
      pos=next;
    }
    offset=end;
  }
  return result;
}
