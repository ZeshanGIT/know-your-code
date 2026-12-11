import test from 'node:test';
import assert from 'node:assert/strict';
import {rustBraceMatches} from '../src/components/rust-braces.js';

test('chooses the outer multiline brace and ignores same-line blocks', () => {
  const matches = rustBraceMatches('fn x() { if yes {\n  work();\n} }\nfn y() {}');
  assert.deepEqual(matches.get(1), {line: 1, column: 8, end: 3});
  assert.equal(matches.has(4), false);
});
test('ignores nested comments, strings, raw strings, chars, and lifetimes', () => {
  const source = `fn x<'a>(v: &'a str) {\n  /* { /* } */ { */\n  let a = "} \\" {"; // }\n  let b = br##" } { "##;\n  let c = '{'; let d = '\\u{7b}';\n  if v.len() > 0 {\n    work();\n  }\n}`;
  const matches = rustBraceMatches(source);
  assert.deepEqual(matches.get(1), {line:1, column:22, end:9});
  assert.deepEqual(matches.get(6), {line:6, column:18, end:8});
  assert.equal(matches.size, 2);
});
test('fails closed for malformed source', () => {
  for (const text of ['fn x() {', 'fn x() { /*', 'fn x() { r#"oops', 'fn x() { "oops', '}'])
    assert.equal(rustBraceMatches(text).size, 0);
});

test('reports a character column after non-BMP text', () => {
  assert.deepEqual(rustBraceMatches('// 😀\n😀 {\n}').get(2), {line:2, column:3, end:3});
});
