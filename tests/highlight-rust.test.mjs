import test from 'node:test';
import assert from 'node:assert/strict';
import {highlightRust} from '../src/components/highlight-rust.js';

function text(tokens) { return tokens.map(token => token.text).join(''); }
function classesFor(tokens, fragment) {
  return tokens.filter(token => token.text.includes(fragment)).map(token => token.classes);
}

test('highlights a signature block as one unit and keeps the collapsed placeholder plain', () => {
  const source = 'fn len(&self) -> usize { … }';
  const tokens = highlightRust(source, {shieldPlaceholder: true});
  assert.equal(text(tokens), source);
  assert.ok(tokens.some(token => token.text === 'fn' && token.classes.includes('hljs-keyword')));
  assert.ok(tokens.some(token => token.text === 'len' && token.classes.includes('hljs-title')));
  const marker = tokens.find(token => token.text === '…');
  assert.equal(marker.classes, '');
  assert.equal(classesFor(tokens, '…').every(classes => classes === ''), true);
});

test('tokenizes a multi-line header and a multi-line string as whole blocks', () => {
  const header = 'pub fn foo<T>(x: T) -> T\nwhere\n    T: Clone,\n{ …';
  const headerTokens = highlightRust(header, {shieldPlaceholder: true});
  assert.equal(text(headerTokens), header);
  assert.ok(headerTokens.some(token => token.text === 'where' && token.classes.includes('hljs-keyword')));
  assert.ok(headerTokens.some(token => token.text.includes('Clone') && token.classes.includes('hljs-built_in')));
  assert.equal(headerTokens.find(token => token.text === '…').classes, '');
  const body = 'const LABEL: &str = "hello\nworld";';
  const bodyTokens = highlightRust(body);
  assert.equal(text(bodyTokens), body);
  const stringParts = bodyTokens.filter(token => token.classes.includes('hljs-string'));
  assert.equal(stringParts.map(token => token.text).join(''), '"hello\nworld"');
});

test('decodes highlight.js escapes instead of leaving raw markup', () => {
  const source = 'fn bits(value: &\'static str) -> bool { value < "&" }';
  const tokens = highlightRust(source);
  assert.equal(text(tokens), source);
  assert.equal(tokens.some(token => token.text.includes('<span') || token.text.includes('&amp;') || token.text.includes('&lt;')), false);
  assert.ok(tokens.some(token => token.text.includes('&')));
  assert.ok(tokens.some(token => token.text.includes('<')));
});

test('fragment cache preserves exact token classes and separates shield options',()=>{
 const source='fn café() { … }';
 const first=highlightRust(source,{shieldPlaceholder:true});
 highlightRust('fn other() {}');
 assert.equal(highlightRust(source,{shieldPlaceholder:true}),first);
 assert.notEqual(highlightRust(source,{shieldPlaceholder:false}),first);
 assert.deepEqual(highlightRust(source,{shieldPlaceholder:true}).map(t=>[t.text,t.classes]),first.map(t=>[t.text,t.classes]));
 assert.equal(text(first),source);assert.equal(first.find(token=>token.text==='…').classes,'');
});
