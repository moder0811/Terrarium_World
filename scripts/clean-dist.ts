// -*- coding: utf-8 -*-
// 建置前清空 dist/（package.json 的 build 會先跑這支，vite 再輸出到空資料夾）。
// 為什麼不用 fs.rmSync(dist, { recursive: true }) 或 vite 自己的 emptyOutDir：
//   2026-12-03 實測 Node 24.13 在 Windows 上，路徑含中文（D:\project\AI 設計專案\…）時，遞迴的 rmSync 會原生崩潰
//   （結束碼 0xC0000409，沒有任何錯誤訊息）；同樣的刪除在純英文路徑正常。vite 清空輸出資料夾也是走 rmSync，所以建置會中斷。
//   這裡改成自己走訪資料夾：先刪檔案（unlinkSync），再由內往外刪空資料夾（rmdirSync，不帶 recursive）。
// 專案沒有裝 Node 的型別定義，照 scripts/endings.ts 的寫法動態載入、自己寫最小的型別。
type Dirent = { name: string; isDirectory(): boolean };
type FS = {
  existsSync(p: string): boolean;
  readdirSync(p: string, o: { withFileTypes: true }): Dirent[];
  unlinkSync(p: string): void;
  rmdirSync(p: string): void;
};
const fs = await import('node:fs' as string) as FS;

// removeTree：刪掉 dir 底下所有東西，最後刪 dir 本身（深度優先：子資料夾先清空才刪得掉）。
function removeTree(dir: string): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) removeTree(p); else fs.unlinkSync(p);
  }
  fs.rmdirSync(dir);
}

if (fs.existsSync('dist')) removeTree('dist');

export {};   // 讓 TypeScript 把這支當成模組（頂層 await 只能用在模組裡）
