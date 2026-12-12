import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const output = join(root, '..', 'dist-pages');
const licenses = [
  ['Know Your Code — MIT License', 'LICENSE'],
  ['@fontsource-variable/inter', 'node_modules/@fontsource-variable/inter/LICENSE'],
  ['@fontsource-variable/space-grotesk', 'node_modules/@fontsource-variable/space-grotesk/LICENSE'],
  ['tailwindcss', 'node_modules/tailwindcss/LICENSE'],
  ['tw-animate-css', 'node_modules/tw-animate-css/LICENSE'],
  ['shadcn', 'node_modules/shadcn/LICENSE.md'],
];

const notices = await Promise.all(licenses.map(async ([name, path]) => {
  const text = await readFile(join(root, '..', path), 'utf8');
  return '----- ' + name + ' -----\n\n' + text.trimEnd();
}));

await mkdir(output, { recursive: true });
await writeFile(join(output, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n') + '\n');
