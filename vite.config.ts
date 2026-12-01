import { defineConfig } from 'vitest/config';

// Vite 設定：base 用相對路徑，打包後的檔案放任何資料夾都能開。
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  // three.js 本身壓縮後約 650 KB，再怎麼拆都會有一塊超過預設的 500 KB 警告線；
  // 上限放寬到 800 KB，超過代表我們自己的程式碼異常變大，警告仍然有意義。
  // 多頁面：index.html 是 V1「玻璃球紀元」，v2.html 是 V2「平行台北」（T1 起並存，V1 照常部署）
  // [舊代碼備查 2026-12-01] 原本只有單一入口：build: { chunkSizeWarningLimit: 800 },
  // 換成多入口是為了讓 V2 開發期間不動到 V1 的頁面與 39 個測試。
  build: {
    chunkSizeWarningLimit: 800,
    rolldownOptions: { input: { main: 'index.html', v2: 'v2.html' } },
  },
  // 測試逾時放寬到 60 秒：第 3 階段世界變成 96×96、204 人，每個測試要跑 7 天（5,040 tick），預設 5 秒不夠；斷言本身沒有改
  test: { include: ['tests/**/*.test.ts'], testTimeout: 60000 },
});
