import test from 'node:test';
import assert from 'node:assert/strict';
import {highlightFileLines,linesFromHighlightDocument} from '../src/components/highlight-lines.js';
const text=value=>({nodeType:3,textContent:value});
const span=(classes,...children)=>({nodeType:1,getAttribute:name=>name==='class'?classes:null,childNodes:children});
test('document walk preserves multiline text, nested classes, empty lines and Unicode',()=>{
 const old=globalThis.Node;globalThis.Node={TEXT_NODE:3,ELEMENT_NODE:1};
 try{
  const doc={body:{childNodes:[span('outer',text('α & <\n'),span('inner',text('β\r\n\nγ'))),text('\n')]}};
  assert.deepEqual(linesFromHighlightDocument(doc),[[{text:'α & <',classes:'outer'}],[{text:'β',classes:'outer inner'}],[],[{text:'γ',classes:'outer inner'}],[]]);
 }finally{globalThis.Node=old;}
});
test('full file cache reuses tokens only for exact same source',()=>{
 const source='fn unique_cache_a() {}';
 const a=highlightFileLines(source), b=highlightFileLines('fn unique_cache_b() {}'), again=highlightFileLines(source);
 assert.equal(a,again);assert.notEqual(a,b);
 assert.equal(a[0].map(token=>token.text).join(''),source);
});
