#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { nodeFileTrace } from '@vercel/nft';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [distArgument] = process.argv.slice(2);
if (!distArgument) {
  console.error('Usage: node scripts/trace-runtime.mjs /absolute/path/to/astro-dist');
  process.exit(2);
}
const dist = path.resolve(distArgument);
if (!fs.statSync(path.join(dist, 'server/entry.mjs')).isFile()) {
  throw new Error(`Astro server entry was not found in ${dist}`);
}

const stage = fs.mkdtempSync(path.join(appRoot, '.trace-runtime-'));
try {
  const stagedDist = path.join(stage, 'dist');
  fs.cpSync(dist, stagedDist, { recursive: true, dereference: false });
  const entries = [path.join(stagedDist, 'server/entry.mjs'), path.join(appRoot, 'review-tracker.mjs')];
  const allowed = (file) => file === 'review-tracker.mjs'
    || file === 'package.json'
    || file.startsWith('src/')
    || file.startsWith('node_modules/')
    || file.startsWith(`${path.relative(appRoot, stage)}${path.sep}dist${path.sep}`);
  const { fileList, warnings } = await nodeFileTrace(entries, {
    base: appRoot,
    processCwd: appRoot,
    ignore: (file) => !allowed(file),
  });
  const tracedFiles = [...fileList].sort();
  const unexpected = tracedFiles.filter((file) => !allowed(file));
  if (unexpected.length) {
    throw new Error(`Runtime trace escaped its allowlist: ${unexpected.slice(0, 12).join(', ')}`);
  }
  const scrub = (value) => value
    .replaceAll(appRoot, '<source>')
    .replaceAll(stage, '<trace-stage>')
    .replaceAll(os.homedir(), '<home>');
  const optionalPeerExceptions = [];
  const unresolvedWarnings = [];
  for (const warning of warnings) {
    const message = warning.message || String(warning);
    const isDebugOptionalColorPeer = message.includes('Failed to resolve dependency "supports-color"')
      && /node_modules[\\/]debug[\\/]src[\\/]node\.js/.test(message);
    if (isDebugOptionalColorPeer) {
      const debugPackage = JSON.parse(fs.readFileSync(path.join(appRoot, 'node_modules/debug/package.json'), 'utf8'));
      if (debugPackage.peerDependenciesMeta?.['supports-color']?.optional !== true) {
        unresolvedWarnings.push(message);
      } else {
        optionalPeerExceptions.push({
          package: `debug@${debugPackage.version}`,
          optional_peer: 'supports-color',
          reason: 'debug catches this optional require and falls back to its built-in color list',
        });
      }
    } else {
      unresolvedWarnings.push(message);
    }
  }
  if (unresolvedWarnings.length) {
    throw new Error(`Unresolved or unclassified runtime trace warnings:\n${unresolvedWarnings.map(scrub).join('\n')}`);
  }
  console.log(JSON.stringify({
    entries: ['dist/server/entry.mjs', 'review-tracker.mjs'],
    files: tracedFiles,
    warnings: [],
    optional_peer_exceptions: optionalPeerExceptions,
  }, null, 2));
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
