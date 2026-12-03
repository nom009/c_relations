import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// サーバー版（VITE_STORAGE=api）の開発/プレビューでは /api を API サーバー（既定: Functions ローカル 7071）へ転送する。
// ローカル版のビルド成果物には影響しない（dev/preview サーバーの設定のみ）。
const apiProxy = {
  '/api': { target: process.env.API_PROXY_TARGET || 'http://localhost:7071', changeOrigin: true },
};

// 本番ビルドの index.html に Content-Security-Policy を埋め込む（GitHub Pages はヘッダーを付けられないため meta で指定）。
// 方針は SWA のヘッダー（swa/staticwebapp.config.json）と同じで、外部スクリプトの読込みと外部への通信を禁じ、
// 万一の不具合や混入スクリプトがあっても工程データをブラウザの外へ送れないようにする。
// meta では無視される frame-ancestors は含めない。開発サーバー（HMR）には付けない。
// Referer は同一オリジンにだけ送る（外部へ URL を漏らさない。SWA の Referrer-Policy と同じ）。
function contentSecurityPolicy(): Plugin {
  const connectSrc = ["'self'"];
  return {
    name: 'c-relations-csp',
    apply: 'build',
    configResolved(config) {
      const apiBase = config.env.VITE_API_BASE;
      if (typeof apiBase === 'string' && /^https?:\/\//i.test(apiBase)) connectSrc.push(new URL(apiBase).origin);
    },
    transformIndexHtml() {
      const policy = [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        `connect-src ${connectSrc.join(' ')}`,
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'none'",
      ].join('; ');
      return [
        { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
        { tag: 'meta', attrs: { name: 'referrer', content: 'same-origin' }, injectTo: 'head-prepend' },
      ];
    },
  };
}

// Phase 1: Vite + React 18 + TypeScript（設計書 §4.2）。
// domain 層は React/DOM 非依存の純関数のみで、Vitest（node環境）で単体テストする。
export default defineConfig({
  plugins: [react(), contentSecurityPolicy()],
  base: './',
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/unit/**/*.test.ts'],
  },
});
