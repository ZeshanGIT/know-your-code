// Invoked only by the frozen Python engine while it holds the config flock.
import fs from 'node:fs';
import {saveConfig} from './service-core.mjs';
try {
  const {raw,expected,filename,priorRaw}=JSON.parse(fs.readFileSync(0,'utf8'));
  saveConfig(raw,expected,filename,priorRaw);
  console.log(JSON.stringify({saved:true}));
}catch(error){console.error(error.message);process.exitCode=1;}
