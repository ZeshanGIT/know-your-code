import {useEffect, useSyncExternalStore} from 'react';
import runtimeUrl from 'web-tree-sitter/web-tree-sitter.wasm?url';
import grammarUrl from 'tree-sitter-rust/tree-sitter-rust.wasm?url';
import {initializeRustSyntax, rustSyntaxVersion, subscribeRustSyntax} from './rust-syntax.js';

// One local parser initialization; mounted previews refresh when its tokens are ready.
export function useRustSyntax() {
  const version=useSyncExternalStore(subscribeRustSyntax,rustSyntaxVersion,()=>0);
  useEffect(()=>{initializeRustSyntax({runtimeUrl,grammarUrl}).catch(()=>{});},[]);
  return version;
}
