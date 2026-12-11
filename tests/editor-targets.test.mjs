import test from 'node:test';
import assert from 'node:assert/strict';
import {editorUrl,editorCollision,sourceLines} from '../src/components/editor-targets.js';

test('Cursor encodes Unicode, spaces, percent and hash once in POSIX paths',()=>{
  const profile={editor:'cursor',platform:'posix',checkout_roots:{repo:'/Users/Test Name/project'},snapshot_root:'/Users/Test Name/snapshots'};
  assert.equal(editorUrl(profile,{root:'checkout',repository_id:'repo',repo_path:'src/Δ 100%#1.rs'},7),'cursor://file/Users/Test%20Name/project/src/%CE%94%20100%25%231.rs:7');
  assert.equal(editorUrl(profile,{root:'snapshot',path:'project/source/deadbeef/src/Δ.rs'}),'cursor://file/Users/Test%20Name/snapshots/project/source/deadbeef/src/%CE%94.rs');
});

test('Windows drive URLs retain drive colon and VS Code includes column one',()=>{
  const profile={editor:'vscode',platform:'windows-drive',checkout_roots:{repo:'C:\\Users\\Review User\\Repo'},snapshot_root:'D:\\Review Cache'};
  assert.equal(editorUrl(profile,{root:'checkout',repository_id:'repo',repo_path:'src/世界.rs'},14),'vscode://file/C:/Users/Review%20User/Repo/src/%E4%B8%96%E7%95%8C.rs:14:1');
  assert.equal(editorUrl(profile,{root:'snapshot',path:'a/b/file.rs'}),'vscode://file/D:/Review%20Cache/a/b/file.rs');
  assert.equal(editorUrl(profile,{root:'checkout',repository_id:'repo',repo_path:'src/NUL.rs'},1),null);
  assert.equal(editorUrl(profile,{root:'checkout',repository_id:'repo',repo_path:'../escape.rs'},1),null);
});

test('LF line counting keeps interior blank lines and drops trailing phantom line',()=>{
  assert.deepEqual(sourceLines(''),[]);
  assert.deepEqual(sourceLines('a\n\nb\n'),['a','','b']);
  assert.deepEqual(sourceLines('a\r\nb\r\n'),['a\r','b\r']);
  assert.deepEqual(sourceLines('a\nb'),['a','b']);
});


test('case-insensitive editor collision detects Unicode normalization within one repository',()=>{
  const file={repository_id:'repo',repo_path:'src/École.rs'};
  const peers=[file,{repository_id:'repo',repo_path:'src/e\u0301cole.rs'}];
  assert.match(editorCollision({path_case:'insensitive'},file,peers),/collide/);
  assert.equal(editorCollision({path_case:'sensitive'},file,peers),null);
  assert.equal(editorCollision({path_case:'insensitive'},file,[{...peers[1],repository_id:'other'}]),null);
});

test('review editor target points into the full per-source worktree, not isolated snapshots',()=>{
 const profile={editor:'cursor',platform:'posix',review_root:'/Volumes/Review Trees',snapshot_root:'/Old cache',checkout_roots:{repo:'/Working'}};
 const target={root:'review',path:'p/ledger/code/crates/app/src/main.rs',repository_id:'repo',repo_path:'crates/app/src/main.rs'};
 assert.equal(editorUrl(profile,target,8),'cursor://file/Volumes/Review%20Trees/p/ledger/code/crates/app/src/main.rs:8');
 assert.equal(editorUrl({...profile,review_root:undefined},target,8),null);
});
