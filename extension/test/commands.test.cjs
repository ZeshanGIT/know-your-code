const {test} = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

test('trust guard, identity mismatch, project-switch cancellation, and command allowlist', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kyc commands '));
  const launcher = path.join(dir, 'cli'); const config = path.join(dir, 'config'); const marker = path.join(dir, 'started');
  await fs.writeFile(launcher, `#!/usr/bin/env node
const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(marker)},'x');let input='';process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{const args=process.argv.slice(2);if(args[0]==='projects'){setTimeout(()=>console.log(JSON.stringify({protocol:2,service_id:'svc',config_digest:'digest',projects:[{id:'p',name:'P',ledger_id:'l',config_digest:'digest',sources:[]}]})),100)}else console.log(JSON.stringify({project_id:'p',ledger_id:'wrong',config_digest:'digest',baseline:{id:1,revision:0},files:[]}));});`); await fs.chmod(launcher, 0o755);
  const handlers = {}, errors = []; let provider; let configReads = 0;
  class Emitter { constructor(){this.event=()=>{};} fire(){} dispose(){} }
  const vscode = {
    EventEmitter:Emitter, TreeItem:class{}, TreeItemCollapsibleState:{None:0}, ThemeIcon:{File:{}},
    workspace:{isTrusted:false,getConfiguration(){configReads++;return {get(k){return k==='companionPath'?launcher:config;}};},registerTextDocumentContentProvider(){return {dispose(){}};},onDidChangeConfiguration(){return {dispose(){}};}},
    window:{createTreeView(_,opts){provider=opts.treeDataProvider;return {dispose(){}};},showErrorMessage(s){errors.push(s);},showQuickPick(items){return Promise.resolve(items[0]);}},
    commands:{registerCommand(n,fn){handlers[n]=fn;return {dispose(){}};},executeCommand(){}}, env:{}, Uri:{},
  };
  const original = Module._load; Module._load = function(name,...rest){return name==='vscode'?vscode:original.call(this,name,...rest)};
  let ext; try { ext=require('../out/extension'); } finally { Module._load=original; }
  const context={extensionUri:{scheme:'file'},subscriptions:[]}; ext.activate(context);
  await handlers['knowYourCode.selectProject']();
  assert.equal(configReads,0); await assert.rejects(fs.access(marker)); assert.match(errors.pop(),/Trust/); assert.deepEqual(provider.getChildren(),[]);
  vscode.workspace.isTrusted=true;
  const first=handlers['knowYourCode.selectProject'](); const second=handlers['knowYourCode.selectProject'](); await Promise.all([first,second]);
  assert.equal(errors.filter(s=>/identity/.test(s)).length,1); assert.deepEqual(provider.getChildren(),[]);
  await handlers['knowYourCode.openFile']({entry:{repo_path:'../../etc/passwd'}}); assert.match(errors.pop(),/Select a baseline file/);
  assert.equal(Object.keys(handlers).some(s=>/mark|stage|advance|annotation/i.test(s)),false);
  for (const d of context.subscriptions) d.dispose();
});
