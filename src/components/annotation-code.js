import {highlightRust} from './highlight-rust.js';

// Explicit fence languages take precedence; unsupported languages stay plain.
export function annotationCodeTokens(source, fenceLanguage, fileLanguage) {
  const language = (fenceLanguage || fileLanguage || '').toLowerCase();
  return language === 'rust' || language === 'rs' ? highlightRust(source) : [{text:String(source ?? ''), classes:''}];
}
export function annotationFileLanguage(path, currentPath, currentLanguage) {
  if (path === currentPath && currentLanguage) return currentLanguage;
  return /\.rs$/i.test(path || '') ? 'rust' : 'text';
}
