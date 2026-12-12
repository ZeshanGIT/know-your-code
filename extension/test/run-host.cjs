const {runTests} = require('@vscode/test-electron');
const path = require('node:path');const os = require('node:os');const fs = require('node:fs');const {execFileSync} = require('node:child_process');
(async () => {
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'kyc-vscode-test-')), app=path.resolve(__dirname,'../..');
  execFileSync(path.join(app,'.venv/bin/python'),[path.join(__dirname,'fixture.py'),'create',data],{cwd:app,stdio:'inherit'});
  process.env.KYC_TEST_FIXTURE=data;
  await runTests({extensionDevelopmentPath:path.resolve(__dirname,'..'),extensionTestsPath:path.join(__dirname,'host.cjs'),cachePath:path.join(os.tmpdir(),'kyc-vscode-cache'),launchArgs:['--no-sandbox','--disable-gpu','--disable-workspace-trust','--user-data-dir',path.join(data,'user'),'--extensions-dir',path.join(data,'extensions')]});
})().catch(e=>{console.error(e);process.exitCode=1});
