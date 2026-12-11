import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {initializeRustSyntax,rustSyntaxRanges, rustSyntaxVersion} from '../src/components/rust-syntax.js';
import {highlightRust} from '../src/components/highlight-rust.js';
import {highlightFileLines} from '../src/components/highlight-lines.js';
const runtimeUrl=fileURLToPath(import.meta.resolve('web-tree-sitter/web-tree-sitter.wasm'));
const grammarUrl=fileURLToPath(import.meta.resolve('tree-sitter-rust/tree-sitter-rust.wasm'));
test('AST roles and paired nesting preserve exact text and ignore strings and comments',async()=>{
 const source='// é😀 { [\r\nuse super::thing;\r\npub(crate) const CONFIG_ID: Uuid = uuid!("{[(");\r\nfn check<T>(arg: Vec<T>) { foo([1, (2)]); if a < b { x > y; } }\r\n';
 const fallback=highlightRust(source); assert.equal(fallback.map(t=>t.text).join(''),source);
 assert.equal(await initializeRustSyntax({runtimeUrl,grammarUrl}),true); assert.equal(rustSyntaxVersion(),1);
 const tokens=highlightRust(source);assert.equal(tokens.map(t=>t.text).join(''),source);
 assert.notEqual(tokens,fallback);
 const ranges=rustSyntaxRanges(source); const found=(text,kind)=>ranges.some(r=>source.slice(r.start,r.end)===text && r.classes===kind);
 assert.ok(found('super','rust-path-keyword'));assert.ok(found('pub','rust-keyword'));assert.ok(found('const','rust-keyword'));assert.ok(found('use','rust-keyword'));assert.ok(found('CONFIG_ID','rust-constant'));assert.ok(found('Uuid','rust-type'));assert.ok(found('uuid','rust-macro'));
 const commentEnd=source.indexOf('\r\n');assert.ok(ranges.every(r=>r.start>=commentEnd));
 const strStart=source.indexOf('"{[("');assert.ok(ranges.every(r=>r.start<strStart||r.start>=strStart+5));
 const comparison=source.indexOf('a < b')+2;assert.ok(!ranges.some(r=>r.start===comparison));
 const generic=source.indexOf('<T>');assert.ok(ranges.some(r=>r.start===generic&&r.classes.startsWith('rust-bracket-')));
 const all=highlightFileLines(source);assert.equal(all.length,source.split(/\r?\n/).length);assert.deepEqual(all.map(line=>line.map(t=>t.text).join('')),source.split(/\r?\n/));
});
test('nested matching brackets share colors, snippets keep collapsed markers plain',()=>{
 const source='fn f() { x([1, (2)]) }'; const ranges=rustSyntaxRanges(source);
 for(const [start,end] of [[4,5],[7,21],[10,19],[11,18],[15,17]]) { const open=ranges.find(r=>r.start===start),close=ranges.find(r=>r.start===end); assert.ok(open && close, `${start},${end}`); assert.equal(open.classes,close.classes); }
 const snippet='fn sample() { … }';const tokens=highlightRust(snippet,{shieldPlaceholder:true});assert.equal(tokens.map(t=>t.text).join(''),snippet);assert.equal(tokens.find(t=>t.text.includes('…')).classes,'');
});
test('raw strings, nested comments, operators and Unicode retain exact content',()=>{
 const source='fn show() { let s = r#"{[(<😀>)]}"#; /* { /* [ ] */ } */ if a << 2 < b { work(); } }\r\n\r\n';
 const tokens=highlightRust(source), ranges=rustSyntaxRanges(source);
 assert.equal(tokens.map(t=>t.text).join(''),source);
 const literal=source.indexOf('r#"'), literalEnd=source.indexOf('"#',literal)+2;
 const comment=source.indexOf('/*'), commentEnd=source.lastIndexOf('*/')+2;
 assert.ok(ranges.every(r=>(r.start<literal||r.start>=literalEnd)&&(r.start<comment||r.start>=commentEnd)));
 for(let i=source.indexOf('a <<');i<source.indexOf('b {');i++) if(source[i]==='<')assert.ok(!ranges.some(r=>r.start===i&&r.classes.startsWith('rust-bracket-')));
});

test('qualified macros and generic method calls retain their syntactic categories',()=>{
 const source='use super::links::{normalize_items, ItemRow};\npub(crate) const CONFIG_ID: Uuid = uuid::uuid!("00000000-0000-0000-0000-000000000001");\nfn f() { normalize_items(); obj.select::<Uuid>(); }';
 const ranges=rustSyntaxRanges(source);
 const found=(text,kind)=>ranges.some(r=>source.slice(r.start,r.end)===text && r.classes===kind);
 assert.ok(found('uuid','rust-macro'));assert.ok(found('!','rust-macro'));
 assert.ok(found('CONFIG_ID','rust-constant'));assert.ok(found('Uuid','rust-type'));
 assert.ok(found('normalize_items','rust-function'));assert.ok(found('select','rust-method'));
 assert.equal(highlightRust(source).map(t=>t.text).join(''),source);
});
test('bracket colors cycle through the three VS Code defaults',()=>{
 const source='fn f(){ a((([0]))) }';
 const ranges=rustSyntaxRanges(source);
 const opening=ranges.filter(r=>r.classes.startsWith('rust-bracket-')&&'([{'.includes(source[r.start]));
 assert.deepEqual(opening.map(r=>r.classes),['rust-bracket-0','rust-bracket-0','rust-bracket-1','rust-bracket-2','rust-bracket-0','rust-bracket-1']);
});
