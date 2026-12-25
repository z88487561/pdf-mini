# Android 觸控效能診斷版使用方式

此版本只增加診斷紀錄，不主動改變 PDF.js、Canvas/JPEG 編碼或 PDFLib 的處理方式。

## 建置

```bash
npm install
npm run android:sync
cd android
./gradlew assembleDebug
```

Windows 可在 `android` 目錄執行 `gradlew.bat assembleDebug`。

## 建議測試流程

請在同一支 Android 手機、同一份 PDF、相同操作範圍與壓縮解析度下測試。建議先用 3～5 頁，避免測試時間過長。

### A. 無滑動基準組

1. 開啟 PDF，打開右上角工具選單。
2. 點「清除診斷紀錄」。
3. 執行「轉 JPG」或「壓縮 PDF」。
4. 執行期間完全不要觸碰螢幕，等工作完成。
5. 打開工具選單，點「匯出診斷報告」。Android版會寫入 `文件/PDFmini/Diagnostics/`；瀏覽器版會下載 JSON。

### B. 持續滑動組

1. 再次打開工具選單，點「清除診斷紀錄」。
2. 用完全相同的 PDF、頁數／解析度再次執行相同工作。
3. 工作期間在螢幕上持續滑動（可在工具選單區域滑動），直到完成。
4. 匯出第二份 JSON（Android版位於 `文件/PDFmini/Diagnostics/`）。

請將 A、B 兩份 JSON 一起提供。比較時主要看 `events` 中各階段的 `ms`，以及 `touchAtStart` / `touch` 的 `msSinceMove`。

## 報告欄位

- `pdfjs_render`：PDF.js 頁面繪製。
- `canvas_toBlob_jpeg`：Canvas JPEG 編碼。
- `blob_arrayBuffer`、`base64_encode`：轉換成 Capacitor Filesystem 所需資料。
- `filesystem_writeFile_DOCUMENTS`：寫入手機文件目錄。
- `blob_arrayBuffer_for_embedJpg`、`pdflib_embedJpg`、`pdflib_save`：PDF 壓縮時的 PDFLib 處理。
- `longTasks`：瀏覽器可觀察到的主執行緒長任務（若 WebView 支援）。
- `environment`：WebView、裝置能力與螢幕資訊。

報告不會讀取或包含 PDF 頁面內容，也不會主動記錄原始 PDF 檔名；但會包含 Android/WebView 的 User-Agent、裝置能力、處理時間與觸控事件統計。
