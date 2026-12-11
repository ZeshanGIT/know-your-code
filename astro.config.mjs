import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import node from '@astrojs/node';
import tailwindcss from '@tailwindcss/vite';
import { browserDependencyNotices } from './scripts/browser-notices.mjs';
export default defineConfig({ output: 'server', adapter: node({mode:'standalone'}), integrations: [react()], image: {service: {entrypoint:'astro/assets/services/noop'}}, vite: { plugins: [browserDependencyNotices(), tailwindcss()] } });
