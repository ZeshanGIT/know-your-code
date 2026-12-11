import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {resolveCommentFiles} from '../src/server/comment-files.mjs';
import {storedHighlightLink,storedHighlightTargets} from '../src/components/review-links.js';

test('saved links expose a locator and identity without carrying range or annotation data',()=>{
 const link=storedHighlightLink('http://localhost:4334/?file=old&note=secret#L7','project','ledger','set-id');
 const url=new URL(link);assert.deepEqual([...url.searchParams.keys()],['project','ledger','highlight']);
 assert.equal(url.hash,'');assert.equal(url.searchParams.get('highlight'),'set-id');
 assert.ok(!link.includes('secret'));
});
test('stored highlight identity and commit are checked before using line coordinates',()=>{
 const project={id:'p',ledger_id:'l'},baseline={id:3,commit_id:'commit3'};
 const record={id:'set',project_id:'p',ledger_id:'l',baseline:3,commit_id:'commit3',highlights:[{file:'source/百分.rs',start:2,end:4,comment:'**Review**'}],deleted:[{file:'old.rs',baseline:2,start:9,end:10}]};
 const resolved=storedHighlightTargets(record,project,baseline);assert.equal(resolved.targets[0].comment,'**Review**');assert.equal(resolved.deleted[0].baseline,2);
 for(const patch of [{project_id:'other'},{ledger_id:'other'},{baseline:2},{commit_id:'other'}])assert.throws(()=>storedHighlightTargets({...record,...patch},project,baseline),/different|earlier/);
 assert.throws(()=>storedHighlightTargets({...record,highlights:[{file:'f',start:0}]},project,baseline),/invalid range/);
});
test('CLI resolves separate Markdown files into persistent content before sending',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'review-md-'));const file=path.join(dir,'note.md');fs.writeFileSync(file,'# Comment\n\n百分 **bold**');
 const payload=resolveCommentFiles({baseline:2,highlights:[{file:'src/a.rs',start:1,comment_file:file},{file:'src/b.rs',start:2,comment:file},{file:'src/c.rs',start:3,comment:'Inline note'}]});
 fs.writeFileSync(file,'changed later');assert.equal(payload.highlights[0].comment,'# Comment\n\n百分 **bold**');assert.equal(payload.highlights[1].comment,payload.highlights[0].comment);assert.equal(payload.highlights[2].comment,'Inline note');assert.ok(!('comment_file' in payload.highlights[0]));
 assert.throws(()=>resolveCommentFiles({highlights:[{comment_file:'relative.md'}]}),/absolute/);
 fs.writeFileSync(file,Buffer.from([0xff]));assert.throws(()=>resolveCommentFiles({highlights:[{comment_file:file}]}));
});
test('large Markdown payload fails explicitly instead of silently truncating',()=>{
 assert.throws(()=>resolveCommentFiles({highlights:[{file:'f',start:1,comment:'x'.repeat(2*1024*1024)}]}),/exceeds/);
});
