import hljs from 'highlight.js/lib/core';
import rust from 'highlight.js/lib/languages/rust';
import {createWeightedCache,estimateTokens} from './weighted-cache.js';
import {applyRustSyntax, rustSyntaxVersion} from './rust-syntax.js';

hljs.registerLanguage('rust', rust);

const ELLIPSIS = '…';
const SENTINEL = '\uE000';
const fragmentCache = createWeightedCache({maxEntries:256,maxBytes:2*1024*1024,maxEntryBytes:4*1024*1024});

// The collapsed-body marker is not Rust. Swap it for a character the Rust
// lexer leaves untokenized, then put the ellipsis back with no token class.
export function shieldCollapsedPlaceholder(source) {
  return String(source ?? '')
    .replaceAll(`{ ${ELLIPSIS} }`, `{ ${SENTINEL} }`)
    .replace(/\{ …$/, `{ ${SENTINEL}`);
}

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot);/g, (entity, body) => {
    if (body === 'amp') return '&';
    if (body === 'lt') return '<';
    if (body === 'gt') return '>';
    if (body === 'quot') return '"';
    if (body[1] === 'x') return String.fromCodePoint(parseInt(body.slice(2), 16));
    return String.fromCodePoint(parseInt(body.slice(1), 10));
  });
}

export function tokensFromHighlightHtml(html) {
  const tokens = [];
  const classes = [''];
  let index = 0;
  while (index < html.length) {
    if (html.startsWith('<span class="', index)) {
      const classEnd = html.indexOf('"', index + 13);
      const tagEnd = html.indexOf('>', classEnd);
      const added = html.slice(index + 13, classEnd);
      classes.push([classes[classes.length - 1], added].filter(Boolean).join(' '));
      index = tagEnd + 1;
      continue;
    }
    if (html.startsWith('</span>', index)) {
      classes.pop();
      index += 7;
      continue;
    }
    const next = html.indexOf('<', index);
    const raw = html.slice(index, next === -1 ? html.length : next);
    if (raw) tokens.push({text: decodeEntities(raw), classes: classes[classes.length - 1]});
    index = next === -1 ? html.length : next;
  }
  return tokens;
}

function restorePlaceholder(tokens) {
  const restored = [];
  for (const token of tokens) {
    if (!token.text.includes(SENTINEL)) {
      restored.push(token);
      continue;
    }
    const parts = token.text.split(SENTINEL);
    parts.forEach((part, partIndex) => {
      if (part) restored.push({text: part, classes: token.classes});
      if (partIndex < parts.length - 1) restored.push({text: ELLIPSIS, classes: ''});
    });
  }
  return restored;
}

export function highlightRust(source, {shieldPlaceholder = false} = {}) {
  const raw = String(source ?? '');
  const namespace = `rust:${hljs.versionString}:fragment-v1:shield-${Boolean(shieldPlaceholder)}:syntax-${rustSyntaxVersion()}`;
  return fragmentCache.getOrCreate(namespace,raw,()=>{
    const text = shieldPlaceholder ? shieldCollapsedPlaceholder(raw) : raw;
    if (!text) return [];
    const html = hljs.highlight(text, {language: 'rust'}).value;
    const tokens = tokensFromHighlightHtml(html);
    const restored = shieldPlaceholder ? restorePlaceholder(tokens) : tokens;
    return applyRustSyntax(raw, restored);
  },estimateTokens);
}
