import test from 'node:test';
import assert from 'node:assert/strict';
import {buildFileTree} from '../src/components/file-tree.js';
const files=[{path:'app/src/a.rs',total:10,human:2,agent:3,flag:false},{path:'app/src/sub/b.rs',total:30,human:3,agent:2,flag:true},{path:'common/src/c.rs',total:0,human:0,agent:0,flag:false}];
test('aggregates line-weighted progress and context flags through folders',()=>{const [sdk,common]=buildFileTree(files);assert.equal(sdk.name,'app');assert.equal(sdk.total,40);assert.equal(sdk.reviewed,10);assert.equal(sdk.changed,1);assert.equal(common.total,0);assert.equal(sdk.children[0].children[0].name,'sub');});
test('filter reveals matching ancestors without changing folder totals',()=>{const tree=buildFileTree(files,'b.rs');assert.equal(tree.length,1);assert.equal(tree[0].total,40);assert.equal(tree[0].children[0].children.filter(n=>n.visible).length,1);});
test('display source labels preserve canonical tree paths and filtering',()=>{const [root]=buildFileTree(files,'example-repo/src/a.rs',{'app':'example-repo'});assert.equal(root.name,'example-repo');assert.equal(root.path,'app');const leaf=root.children[0].children.find(item=>item.isFile);assert.equal(leaf.path,'app/src/a.rs');assert.equal(leaf.displayPath,'example-repo/src/a.rs');assert.equal(leaf.file.path,'app/src/a.rs');});
