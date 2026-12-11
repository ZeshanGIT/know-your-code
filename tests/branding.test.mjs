import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {defaultConfigPath,starterConfig,validateConfig} from '../src/server/service-core.mjs';

test('public launcher and default storage use the Know Your Code namespace',()=>{
 const previous=process.env.XDG_CONFIG_HOME;
 try{
  process.env.XDG_CONFIG_HOME=path.join(os.tmpdir(),'kyc-brand-config');
  assert.equal(defaultConfigPath(),path.join(process.env.XDG_CONFIG_HOME,'know-your-code','config.toml'));
  const parsed=validateConfig(starterConfig({filename:defaultConfigPath()}),defaultConfigPath());
  assert.ok(parsed.service.data_dir.startsWith(path.join(os.homedir(),'.local/share/know-your-code')+path.sep));
  const help=spawnSync(process.execPath,['bin/know-your-code','--help'],{encoding:'utf8'});
  assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/know-your-code init/);
 }finally{if(previous===undefined)delete process.env.XDG_CONFIG_HOME;else process.env.XDG_CONFIG_HOME=previous;}
});
