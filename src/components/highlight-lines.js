import hljs from 'highlight.js/lib/core';
import rust from 'highlight.js/lib/languages/rust';
import {createWeightedCache,estimateTokens} from './weighted-cache.js';
import {tokensFromHighlightHtml} from './highlight-rust.js';
import {applyRustSyntax, rustSyntaxVersion} from './rust-syntax.js';

hljs.registerLanguage('rust',rust);
const cache=createWeightedCache({maxEntries:24,maxBytes:14*1024*1024,maxEntryBytes:4*1024*1024});
const namespace=`rust:${hljs.versionString}:dom-lines-v1:shield-false`;

// Keep multiline comments and strings intact while letting React escape text.
export function linesFromHighlightDocument(doc) {
 const lines=[[]];
 function visit(node,classes='') {
  if(node.nodeType===Node.TEXT_NODE){
   const parts=node.textContent.split(/\r?\n/);
   parts.forEach((part,i)=>{if(i)lines.push([]);if(part)lines[lines.length-1].push({text:part,classes});});
  }else if(node.nodeType===Node.ELEMENT_NODE){
   const next=[classes,node.getAttribute('class')||''].filter(Boolean).join(' ');
   node.childNodes.forEach(child=>visit(child,next));
  }
 }
 doc.body.childNodes.forEach(node=>visit(node));
 return lines;
}
export function highlightFileLines(source) {
 return cache.getOrCreate(`${namespace}:syntax-${rustSyntaxVersion()}`,source,()=>{
  const html=hljs.highlight(source,{language:'rust'}).value;
  const tokens=applyRustSyntax(source,tokensFromHighlightHtml(html));
  const lines=[[]];
  for(const token of tokens){
   const pieces=token.text.split(/\r?\n/);
   pieces.forEach((text,index)=>{if(index)lines.push([]);if(text)lines[lines.length-1].push({...token,text});});
  }
  return lines;
 },estimateTokens);
}
