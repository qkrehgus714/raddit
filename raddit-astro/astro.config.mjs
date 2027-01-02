import { defineConfig } from 'astro/config';
import solid from '@astrojs/solid-js';
import node from '@astrojs/node';
import wakeOnBoot from './integrations/wakeOnBoot.mjs';

export default defineConfig({
  output: 'server',
  integrations: [solid(), wakeOnBoot()],
  adapter: node({ mode: 'standalone' }),
});
