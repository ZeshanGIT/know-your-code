// Return the outermost multiline brace opened on each line. Ignore Rust lexical
// regions where braces are text; malformed input fails closed.
export function rustBraceMatches(source) {
  const text = String(source ?? ''), stack = [], result = new Map();
  let i = 0, line = 1, column = 1;
  const advance = () => {
    const point = text.codePointAt(i);
    i += point > 0xffff ? 2 : 1;
    if (point === 10) { line++; column = 1; } else column++;
  };
  const skip = end => { while (i < end) advance(); };
  while (i < text.length) {
    if (text.startsWith('//', i)) { while (i < text.length && text[i] !== '\n') advance(); continue; }
    if (text.startsWith('/*', i)) {
      let depth = 1; skip(i + 2);
      while (i < text.length && depth) {
        if (text.startsWith('/*', i)) { depth++; skip(i + 2); }
        else if (text.startsWith('*/', i)) { depth--; skip(i + 2); }
        else advance();
      }
      if (depth) return new Map();
      continue;
    }
    // Raw strings can be r, br, or cr, followed by zero or more hashes.
    const raw = /^(?:br|cr|r)(#*)"/.exec(text.slice(i));
    if (raw && (i === 0 || !/[\w]/.test(text[i - 1]))) {
      const endMarker = `"${raw[1]}`, end = text.indexOf(endMarker, i + raw[0].length);
      if (end < 0) return new Map();
      skip(end + endMarker.length); continue;
    }
    if (text[i] === '"') {
      advance(); let closed = false;
      while (i < text.length) {
        if (text[i] === '\\') { advance(); if (i < text.length) advance(); }
        else if (text[i] === '"') { advance(); closed = true; break; }
        else advance();
      }
      if (!closed) return new Map();
      continue;
    }
    if (text[i] === "'") {
      // A lifetime has no closing quote after one character/escape. Do not
      // consume it as a char literal or hide the braces that follow it.
      let j = i + 1;
      if (text[j] === '\\') {
        j++;
        if (text[j] === 'u' && text[j + 1] === '{') {
          const end = text.indexOf('}', j + 2); j = end < 0 ? text.length : end + 1;
        } else if (text[j] === 'x') j += 3;
        else j++;
      } else if (j < text.length && text[j] !== '\n' && text[j] !== "'") {
        j += String.fromCodePoint(text.codePointAt(j)).length;
      }
      if (text[j] === "'") { skip(j + 1); continue; }
    }
    if (text[i] === '{') stack.push({line, column});
    else if (text[i] === '}') {
      if (!stack.length) return new Map();
      const open = stack.pop();
      if (line > open.line) {
        const previous = result.get(open.line);
        if (!previous || open.column < previous.column) result.set(open.line, {...open, end: line});
      }
    }
    advance();
  }
  return stack.length ? new Map() : result;
}
