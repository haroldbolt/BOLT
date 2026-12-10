import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const standaloneClient = process.env.VITE_BOLT_STANDALONE_CLIENT === '1';
  return {
    plugins: [react(), tailwindcss(), {
      name: 'bolt-standalone-client',
      transformIndexHtml: {
        order: 'pre',
        handler: html => standaloneClient ? html.replace('src="/src/main.tsx"', 'src="/src/cliente.tsx"') : html,
      },
    }],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      manifest: true,
      rolldownOptions: {
        input: {
          index: path.resolve(__dirname, 'index.html'),
          boltAdmin: path.resolve(__dirname, 'admin/nuevo/index.html'),
          boltDriver: path.resolve(__dirname, 'conductor.html'),
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
