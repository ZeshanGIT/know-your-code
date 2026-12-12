import { defineConfig } from 'astro/config';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  output: 'static',
  srcDir: './site',
  publicDir: './site/public',
  outDir: './dist-pages',
  cacheDir: './.astro-pages',
  site: process.env.KYC_PAGES_SITE ?? 'https://zeshangit.github.io',
  base: process.env.KYC_PAGES_BASE ?? '/know-your-code',
  vite: { plugins: [tailwindcss()] },
});
