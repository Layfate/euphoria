import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'src/renderer',
  base: './',
  plugins: [react()],
  clearScreen: false,
  build: { outDir: '../../dist', emptyOutDir: true, chunkSizeWarningLimit: 1500, target: 'es2022' },
  server: { port: 5199, strictPort: true },
});
