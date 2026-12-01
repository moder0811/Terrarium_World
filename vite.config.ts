import { defineConfig } from 'vitest/config';

// Vite 設定：base 用相對路徑，打包後的檔案放任何資料夾都能開。
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  // three.js 本身壓縮後約 650 KB，再怎麼拆都會有一塊超過預設的 500 KB 警告線；
  // 上限放寬到 800 KB，超過代表我們自己的程式碼異常變大，警告仍然有意義。
  build: { chunkSizeWarningLimit: 800 },
  // 測試逾時放寬到 60 秒：第 3 階段世界變成 96×96、204 人，每個測試要跑 7 天（5,040 tick），預設 5 秒不夠；斷言本身沒有改
  test: { include: ['tests/**/*.test.ts'], testTimeout: 60000 },
});
