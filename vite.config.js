import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8001'
    }
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: {
          react:   ['react', 'react-dom'],
          pdfjs:   ['pdfjs-dist'],
          mammoth: ['mammoth'],
          docx:    ['docx'],
        }
      }
    }
  }
});
