const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {Bridge, relativeParts, containedFile} = require('../out/bridge');

test('relative paths reject traversal and platform escapes', () => {
  for (const input of ['', '../a', '/etc/passwd', 'a/../b', 'a//b', 'a\\b', 'a/./b', 'a\0b']) assert.throws(() => relativeParts(input));
  assert.deepEqual(relativeParts('日本語/file name.rs'), ['日本語', 'file name.rs']);
});
test('root containment rejects symlinks and accepts ordinary files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'kyc roots '));
  await fs.mkdir(path.join(root, 'dir')); await fs.writeFile(path.join(root, 'dir', '文.rs'), 'text');
  await fs.symlink(os.tmpdir(), path.join(root, 'link'));
  assert.equal(await containedFile(root, 'dir/文.rs'), await fs.realpath(path.join(root, 'dir', '文.rs')));
  await assert.rejects(containedFile(root, 'link/anything'), /Symbolic/);
});
test('bridge handles spaces, JSON stdin, errors, cancellation and timeout', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kyc cli ')); const script = path.join(dir, 'companion 脚本');
  await fs.writeFile(script, '#!/usr/bin/env node\nlet s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{const x=JSON.parse(s);if(x.fail){console.error(JSON.stringify({error:"fixture failure"}));process.exit(2)}else if(!x.wait)console.log(JSON.stringify({args:process.argv.slice(2),input:x}));});\n'); await fs.chmod(script, 0o755);
  const b = new Bridge(script, path.join(dir, 'config space.toml'), 100);
  const result = await b.call(['request', '--action', 'file'], {name:'日本語'});
  assert.equal(result.input.name, '日本語'); assert.equal(result.args.at(-1), path.join(dir, 'config space.toml'));
  await assert.rejects(b.call([], {fail:true}), /fixture failure/);
  const controller = new AbortController(); const cancelled = b.call([], {wait:true}, controller.signal); controller.abort(); await assert.rejects(cancelled, /cancelled/);
  // A process that stays alive exercises timeout independently of cancellation.
  await fs.writeFile(script, '#!/usr/bin/env node\nsetInterval(()=>{},1000)\n');
  await assert.rejects(b.call([], {}), /timed out/); b.dispose(); await assert.rejects(b.call([]), /cancelled/);
});
test('timeout terminates an owned descendant that ignores TERM', {skip: process.platform === 'win32'}, async () => {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'kyc process group ')), script=path.join(dir,'cli'), pidFile=path.join(dir,'pid');
  await fs.writeFile(script, `#!/usr/bin/env node\nconst {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'});require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(c.pid));setInterval(()=>{},1000);\n`);await fs.chmod(script,0o755);
  const bridge=new Bridge(script,path.join(dir,'config'),400);await assert.rejects(bridge.call([]),/timed out/);
  const pid=Number(await fs.readFile(pidFile,'utf8'));await new Promise(r=>setTimeout(r,1300));
  let running=true;
  try { running=!execFileSync('ps',['-p',String(pid),'-o','stat='],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim().startsWith('Z'); }
  catch (error) { if (error.status===1) running=false; else throw error; }
  assert.equal(running,false,'descendant survives cancellation');bridge.dispose();
});
