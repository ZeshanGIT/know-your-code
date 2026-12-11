import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DEFAULT_SYNTAX_THEME, SYNTAX_THEMES, SYNTAX_THEME_IDS} from '../src/shared/syntax-themes.mjs';
const css=readFileSync(new URL('../src/components/workbench.css',import.meta.url),'utf8');
const roles=['keyword','path','type','constant','function','field','parameter','lifetime','string','comment','number','bracket-0','bracket-1','bracket-2'];
function palette(selector){const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');const blocks=[...css.matchAll(new RegExp(escaped+'\\s*\\{([^}]*)\\}','g'))];const match=blocks.find(item=>item[1].includes('--syn-keyword:'));assert.ok(match,`missing ${selector}`);return match[1];}
test('five stable choices and VS Code default are exposed',()=>{
 assert.deepEqual(SYNTAX_THEME_IDS,['vscode-plus','catppuccin','github','gruvbox','gruvbox-material']);
 assert.equal(DEFAULT_SYNTAX_THEME,'vscode-plus');
 assert.deepEqual(SYNTAX_THEMES.map(theme=>theme.id),SYNTAX_THEME_IDS);
 assert.equal(new Set(SYNTAX_THEMES.map(theme=>theme.label)).size,5);
});
test('each light and dark palette supplies all syntax roles without changing backgrounds',()=>{
 for(const id of SYNTAX_THEME_IDS)for(const dark of [false,true]){
  const selector=id==='vscode-plus' ? `:root${dark?'.dark':''}` : `:root${dark?'.dark':''}[data-syntax-theme="${id}"]`;
  const block=palette(selector);
  for(const role of roles)assert.match(block,new RegExp(`--syn-${role}:#[0-9a-fA-F]{6}(?:;|\\s|$)`),`${selector} ${role}`);
  assert.doesNotMatch(block,/(?:^|;)\s*(?:background|color)\s*:/);
 }
});
