import test from 'node:test';
import assert from 'node:assert/strict';
import {parse} from 'smol-toml';
import {patchUiConfig} from '../src/server/ui-config.mjs';
import {UI_DEFAULTS,validateUiPreferences,effectiveUiPreferences} from '../src/shared/ui-preferences.mjs';
import {SYNTAX_THEME_IDS} from '../src/shared/syntax-themes.mjs';
test('preference validation rejects ambiguous values and unsafe action layouts',()=>{
 for(const value of [false,0,'',[],{toolbar_pinned:['human','human']},{toolbar_pinned:['agent']},{toolbar_anchor_fraction:0},{toolbar_anchor_fraction:1},{toolbar_anchor_fraction:Infinity},{toolbar_anchor_fraction:'0.3'},{files_visible:1},{file_sidebar_width:179},{editor_profile:'../x'},{unknown:true}])assert.throws(()=>validateUiPreferences(value));
 assert.deepEqual(validateUiPreferences({toolbar_pinned:[],reviewer:'',toolbar_anchor_fraction:.25}),{toolbar_pinned:[],reviewer:'',toolbar_anchor_fraction:.25});
 assert.equal(UI_DEFAULTS.toolbar_anchor_fraction,0.5);
});
test('syntax themes validate and inherit shared or project settings',()=>{
 assert.equal(UI_DEFAULTS.syntax_theme,'vscode-plus');
 for(const id of ['vscode-plus','catppuccin','github','gruvbox','gruvbox-material']){
  assert.ok(SYNTAX_THEME_IDS.includes(id));
  assert.deepEqual(validateUiPreferences({syntax_theme:id}),{syntax_theme:id});
 }
 for(const value of ['unknown','',false,0,null])assert.throws(()=>validateUiPreferences({syntax_theme:value}),/Invalid syntax_theme/);
 assert.equal(effectiveUiPreferences({syntax_theme:'github'},{}).syntax_theme,'github');
 assert.equal(effectiveUiPreferences({syntax_theme:'github'},{syntax_theme:'gruvbox'}).syntax_theme,'gruvbox');
});
test('syntax theme patch keeps other TOML and comments intact',()=>{
 const raw='[ui]\nsyntax_theme = "github" # shared\n[projects.alpha.ui]\nsyntax_theme = "gruvbox" # project\n';
 const updated=patchUiConfig(raw,'alpha',{syntax_theme:'catppuccin'});
 assert.equal(updated,raw.replace('"gruvbox" # project','"catppuccin" # project'));
 assert.equal(parse(updated).ui.syntax_theme,'github');
});
test('scoped patch preserves comments, quoted keys and CRLF without rewriting other preferences',()=>{
 const raw='# exact\r\n[ui]\r\ntheme="light" # shared\r\n[projects.alpha]\r\nname="Alpha"\r\n[projects."alpha".ui] # private\r\n"theme" = "light"   # keep\r\n[projects.beta.ui]\r\ntheme="light"\r\n';
 const result=patchUiConfig(raw,'alpha',{theme:'dark',toolbar_anchor_fraction:.25});
 assert.match(result,/"theme" = "dark"   # keep\r\n/);
 assert.ok(result.includes('[projects.beta.ui]\r\ntheme="light"\r\n'));
 assert.ok(result.startsWith('# exact\r\n[ui]\r\ntheme="light" # shared\r\n'));
 assert.equal(parse(result).projects.alpha.ui.toolbar_anchor_fraction,.25);
 assert.ok(!/(?<!\r)\n/.test(result));
});
test('appending absent tables cannot edit fake headers or assignments inside multiline text',()=>{
 const raw=`version=2\n[projects.alpha]\nname='A'\nnotes="""\n[projects.alpha.ui]\ntheme='wrong'\n"""\nsources=[{id='s', include=['**', '#x']}]\n`;
 const result=patchUiConfig(raw,'alpha',{theme:'dark',reviewer:'Name # literal'});
 assert.ok(result.startsWith(raw));
 assert.equal(parse(result).projects.alpha.notes,parse(raw).projects.alpha.notes);
 assert.equal(parse(result).projects.alpha.ui.reviewer,'Name # literal');
});
test('unsupported nested TOML layouts fail closed with an actionable direct-editor route',()=>{
 for(const raw of ["[projects.alpha]\nui={theme='light'}\n","[projects.alpha]\nui.theme='light'\n","[projects.alpha.ui]\ntoolbar_pinned=[\n'human',\n'stage'\n]\n"]){
  const copy=raw;assert.throws(()=>patchUiConfig(raw,'alpha',raw.includes('toolbar_pinned')?{toolbar_pinned:['copy']}:{theme:'dark'}),/configuration editor/);assert.equal(raw,copy);
 }
});
test('missing newline and literal hash remain valid, and marker-like project IDs work',()=>{
 const raw="[projects.__review_ui_path_marker__.ui]\nreviewer='A # B' # trailing";
 const result=patchUiConfig(raw,'__review_ui_path_marker__',{reviewer:'C # D',theme:'dark'});
 assert.match(result,/# trailing\n/);assert.equal(parse(result).projects.__review_ui_path_marker__.ui.reviewer,'C # D');
 assert.throws(()=>patchUiConfig(raw,'__review_ui_path_marker__',undefined),/patch is required/);
});
