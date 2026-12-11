import test from 'node:test';
import assert from 'node:assert/strict';
import {placeSelectionBar,toolbarFractionAt,selectionEditorLine,selectionIdentity} from '../src/components/selection-placement.js';
const reader={left:100,right:900,top:100,bottom:700,width:800,height:600},bar={width:260,height:48};
test('centers on the viewport fraction and clamps within the viewport',()=>{
 const anchor={top:200,bottom:221};
 const a=placeSelectionBar(reader,anchor,bar,{viewportWidth:1500});
 assert.equal(reader.left+a.left+bar.width/2,750);
 assert.equal(a.top,129);
 const quarter=placeSelectionBar(reader,anchor,bar,{viewportWidth:1500,anchorFraction:.25});
 assert.equal(reader.left+quarter.left+bar.width/2,375);
 const half=placeSelectionBar(reader,anchor,bar,{viewportWidth:1500,anchorFraction:.5});
 assert.equal(reader.left+half.left+bar.width/2,750);
 const clamped=placeSelectionBar(reader,anchor,bar,{viewportWidth:600});
 assert.equal(clamped.left,70);
 const nearBottom=placeSelectionBar(reader,{top:670,bottom:690},bar);
 const outside=placeSelectionBar(reader,{top:700,bottom:720},bar);
 assert.equal(outside.mode,'edge');assert.equal(outside.edge,'bottom');assert.equal(outside.top,nearBottom.top);
});
test('constrains oversized overlays and mobile docking to visible bounds',()=>{
 const narrow={left:100,right:400,top:100,bottom:700,width:300,height:600};
 const result=placeSelectionBar(narrow,{top:710,bottom:730},{width:320,height:800},{gutter:0,dock:true,viewportWidth:400});
 assert.equal(result.maxWidth,384);assert.equal(result.maxHeight,584);
 assert.equal(result.left,-60);assert.equal(result.top,8);assert.equal(result.edge,'bottom');
});
test('mobile composer remains inside a reduced visual viewport',()=>{
 const viewport={left:0,top:20,right:320,bottom:300,width:320,height:280};
 const result=placeSelectionBar(viewport,{top:180,bottom:200},{width:320,height:430},{gutter:0,dock:true,viewportWidth:320});
 assert.equal(result.maxWidth,304);assert.equal(result.maxHeight,264);
 assert.equal(result.left,8);assert.equal(result.top,8);
});
test('drag position snaps near the midpoint and clamps to viewport edges',()=>{
 assert.equal(toolbarFractionAt(630,260,1280),.5);
 assert.equal(toolbarFractionAt(620,260,1280),620/1280);
 assert.equal(toolbarFractionAt(0,260,1280),138/1280);
 assert.equal(toolbarFractionAt(1280,260,1280),1142/1280);
});
test('scope identity detects actor, revision and exact signature changes',()=>{
 const base={project:'p',ledger:'l',baseline:1,revision:0,path:'a',mode:'signatures',units:[4,2],actor:'a',note:''};
 assert.equal(selectionIdentity(base),selectionIdentity({...base,units:[2,4]}));
 for(const change of [{revision:1},{units:[2,3]},{actor:'b'},{path:'b'},{configDigest:'changed'},{service:'other'},{eligible:[3]}])assert.notEqual(selectionIdentity(base),selectionIdentity({...base,...change}));
});
test('editor targets the active selected line or exact selected signature',()=>{
 assert.equal(selectionEditorLine({mode:'lines',start:4,end:9,anchor:{mode:'lines',value:9}}),9);
 assert.equal(selectionEditorLine({mode:'lines',start:4,end:9,anchor:{mode:'lines',value:15}}),4);
 const args={mode:'signatures',selected:[1,3],units:[{ord:1,lines:[3,4]},{ord:3,lines:[20,22]}],eligible:[3,4,20,22]};
 assert.equal(selectionEditorLine({...args,anchor:{mode:'signatures',value:3}}),20);
 assert.equal(selectionEditorLine({...args,anchor:{mode:'signatures',value:1}}),3);
 assert.equal(selectionEditorLine({...args,anchor:{mode:'signatures',value:2}}),20);
});

test('a missing source anchor retains constrained fallback placement',()=>{
 const result=placeSelectionBar(reader,null,{width:2000,height:900},{viewportWidth:1280});
 assert.equal(result.maxWidth,1264);assert.equal(result.maxHeight,584);
 assert.equal(result.left,8-reader.left);assert.equal(result.top,8);
 assert.equal(result.mode,'anchored');
});
