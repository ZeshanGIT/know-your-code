import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE_MODULES = realpathSync(path.join(APP_ROOT, 'node_modules'));
const ASSET_MODULE = /\.(?:css|woff2?|ttf|wasm)$/i;

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function cleanId(id) {
  if (typeof id !== 'string' || id.startsWith('\0')) return null;
  let value = id.split(/[?#]/, 1)[0];
  if (value.startsWith('/@fs/')) value = value.slice('/@fs'.length);
  if (value.startsWith('file://')) {
    try {
      value = fileURLToPath(value);
    } catch {
      return null;
    }
  }
  return path.isAbsolute(value) ? value : null;
}

function packageForId(id) {
  const clean = cleanId(id);
  if (!clean) return null;

  let source;
  try {
    source = realpathSync(clean);
  } catch {
    return null;
  }
  if (!inside(NODE_MODULES, source)) return null;

  let directory = path.dirname(source);
  while (inside(NODE_MODULES, directory)) {
    const metadataPath = path.join(directory, 'package.json');
    if (existsSync(metadataPath)) {
      try {
        const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
        if (typeof metadata.name === 'string' && metadata.name &&
            typeof metadata.version === 'string' && metadata.version) {
          const relative = path.relative(NODE_MODULES, directory).split(path.sep).join('/');
          if (!relative || relative.startsWith('../') || path.posix.isAbsolute(relative)) return null;
          return { path: relative, name: metadata.name, version: metadata.version };
        }
      } catch {
        return null;
      }
    }
    directory = path.dirname(directory);
  }
  return null;
}

export function browserDependencyNotices({ cssEntries = ['src/styles/global.css'] } = {}) {
  const packages = new Map();
  return {
    name: 'review-tracker-browser-dependency-notices',
    apply: 'build',
    generateBundle(outputOptions, bundle) {
      // Keep the server-first build's bundled components in the client inventory.
      const ids = new Set();
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;
        for (const id of Object.keys(output.modules)) ids.add(id);
      }
      for (const id of this.getModuleIds()) {
        const clean = cleanId(id);
        if (clean && ASSET_MODULE.test(clean)) ids.add(id);
      }

      for (const id of ids) {
        const dependency = packageForId(id);
        if (!dependency) continue;
        packages.set(dependency.path, dependency);
      }
      // Tailwind resolves these imports before Rollup sees the CSS modules.
      // Read the app's actual stylesheet imports rather than maintaining a font list.
      for (const entry of cssEntries) {
        const filename = realpathSync(path.resolve(APP_ROOT, entry));
        if (!inside(APP_ROOT, filename)) throw new Error('Notice stylesheet escapes source root');
        const css = readFileSync(filename, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        for (const match of css.matchAll(/@import\s+["']([^"']+)["']/g)) {
          const specifier = match[1];
          if (specifier.startsWith('.') || specifier.startsWith('/') || /^(?:https?:|data:)/.test(specifier)) continue;
          const segments = specifier.split('/');
          const name = segments.slice(0, specifier.startsWith('@') ? 2 : 1).join('/');
          const dependency = packageForId(path.join(NODE_MODULES, name, 'package.json'));
          if (!dependency) throw new Error(`Cannot inventory imported stylesheet package: ${name}`);
          packages.set(dependency.path, dependency);
        }
      }
      const manifest = {
        format: 1,
        packages: [...packages.values()].sort((left, right) => {
          if (left.path !== right.path) return left.path < right.path ? -1 : 1;
          if (left.name !== right.name) return left.name < right.name ? -1 : 1;
          return left.version < right.version ? -1 : left.version > right.version ? 1 : 0;
        }),
      };
      this.emitFile({
        type: 'asset',
        fileName: 'browser-dependencies.json',
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      });
    },
  };
}
