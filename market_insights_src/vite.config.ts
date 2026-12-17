import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const distDir = path.resolve(__dirname, 'dist');

function copyMarketInsightsArtifacts(): Plugin {
  return {
    name: 'copy-market-insights-artifacts',
    closeBundle() {
      const jsSrc = path.join(distDir, 'market_insights.js');
      const cssSrc = path.join(distDir, 'market_insights.css');
      const htmlSrc = path.join(distDir, 'index.html');

      if (fs.existsSync(jsSrc)) {
        fs.copyFileSync(jsSrc, path.join(repoRoot, 'market_insights.js'));
      }
      if (fs.existsSync(cssSrc)) {
        fs.copyFileSync(cssSrc, path.join(repoRoot, 'market_insights.css'));
      }
      if (fs.existsSync(htmlSrc)) {
        const rawHtml = fs.readFileSync(htmlSrc, 'utf8');
        const versionedHtml = rawHtml
          .replace(/\/market_insights\.js(?!\?v=)/g, '/market_insights.js?v=3.1')
          .replace(/\/market_insights\.css(?!\?v=)/g, '/market_insights.css?v=3.1');
        fs.writeFileSync(path.join(repoRoot, 'market_insights.html'), versionedHtml, 'utf8');
      }
    },
  };
}

export default defineConfig({
  base: '/',
  plugins: [react(), copyMarketInsightsArtifacts()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
        entryFileNames: 'market_insights.js',
        assetFileNames: (info) => {
          const isCss =
            info.name?.endsWith('.css') ||
            info.names?.some((n) => n.endsWith('.css'));
          return isCss ? 'market_insights.css' : '[name][extname]';
        },
      },
    },
  },
});
