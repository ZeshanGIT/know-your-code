import test from 'node:test';
import assert from 'node:assert/strict';
import {annotationCodeTokens, annotationFileLanguage} from '../src/components/annotation-code.js';
test('annotation code highlights Rust and keeps unsupported languages plain',()=>{
 const source='fn main() { let s = "<tag>"; }';
 const rust=annotationCodeTokens(source,undefined,'rust');
 assert.equal(rust.map(t=>t.text).join(''),source);
 assert.ok(rust.some(t=>t.classes.includes('hljs-keyword')));
 assert.deepEqual(annotationCodeTokens(source,'python','rust'),[{text:source,classes:''}]);
 assert.ok(annotationCodeTokens(source,'rs','text').some(t=>t.classes.includes('hljs-keyword')));
});
test('uses known current language or historical Rust filename',()=>{
 assert.equal(annotationFileLanguage('a.rs','a.rs','text'),'text');
 assert.equal(annotationFileLanguage('a.rs','b.rs','rust'),'rust');
 assert.equal(annotationFileLanguage('a.txt','b.rs','rust'),'text');
});
