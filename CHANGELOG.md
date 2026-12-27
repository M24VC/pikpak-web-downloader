# 版本歷程

本專案的所有版本變更記錄。版本號對應 `manifest.json` 內的 `version` 欄位。

## v1.5.2

- 修正「重試失敗」在部分情況按了沒反應或反覆失敗：
  - Motrix 模式重試時改用面板「最新」的 RPC 埠、密鑰、下載目錄與每任務連接數（原本沿用佇列建立當下的舊設定），並清除 Motrix 設定快取。
  - 瀏覽器中斷的下載按「重試失敗」時會先用 `chrome.downloads.resume()` 續傳，續傳失敗才重新下載（原本直接重新下載一份）。
  - 正在「等待自動重試」的項目也會算進「重試失敗 (N)」，按下去會立刻重試並重新給一次自動重試額度。
  - 按「重試失敗」時清除登入狀態快取，重新向 PikPak 分頁讀取最新 Token。
  - 一定有提示：沒有失敗項目時顯示「目前沒有失敗的項目可重試」；重試後又失敗時顯示「重試後仍失敗：<原因>」。
- 新增 3 個單元測試：瀏覽器中斷下載續傳重試、等待自動重試項目立即重試、Motrix 使用最新面板設定重試。

## v1.5.1

- 修正 `chrome://extensions` 錯誤頁出現「A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received」的未捕捉錯誤。
- 面板按鈕（重試失敗、清除已結束、重設完成紀錄、開啟下載資料夾、取消全部、個別取消）改用不會拋出未處理 rejection 的通訊包裝：通道中斷時自動重送一次，仍失敗則顯示中文提示。
- 掃描資料夾、建立下載清單、測試 Motrix 連線與取消下載等長時間工作期間，Service Worker 會定期呼叫 extension API 保持清醒，避免閒置 30 秒被 Chrome 回收而中斷回應。
- 擴充功能重新載入或更新後（Extension context invalidated）會停止佇列輪詢，並提示按 F5 重新整理頁面。
- 背景訊息監聽器在頁面已關閉／導覽（回應通道關閉）時會安全忽略，不再留下未處理的例外。
- 新增單元測試：訊息監聽器只回應一次且能容忍已關閉的回應通道；content script 通訊錯誤分類與自動重送。

## v1.5.0

- 新增「失敗自動重試」設定（0～5 次，預設 2 次）。
- 下載失敗（瀏覽器中斷、Motrix 任務失敗、取得連結失敗等）會自動重新排入佇列，依序等待 3、8、20、30、60 秒後重試。
- 瀏覽器中斷的下載優先以 `chrome.downloads.resume()` 接續；Motrix 任務則重新送給 aria2。
- 需要驗證（登入過期、Captcha、限流、Motrix 連線中斷）等暫停佇列的錯誤不會自動重試，仍需手動處理後按「重試失敗」。
- 佇列中會顯示「等待自動重試（第 N 次）」。
## v1.4.0

- 新增「跳過已完成、接續未完成」：重新下載同一資料夾時自動比對完成紀錄。
- 完成紀錄存於 `chrome.storage.local`（最多 20000 筆，依「檔案 ID + 相對路徑 + 大小」比對）。
- 交叉比對瀏覽器下載歷史與 Motrix 任務清單（`tellActive` / `tellWaiting` / `tellStopped`）。
- 未完成的中斷下載改用 `chrome.downloads.resume()` 續傳；Motrix 模式由 aria2 依 `.aria2` 控制檔續傳。
- 面板新增「重設完成紀錄」按鈕。

## v1.3.1

- Motrix 模式新增「每任務連接數」設定（1～64）：逐任務覆寫 `split` 與 `max-connection-per-server`。
- 留空時跟隨 Motrix 的全局設定。

## v1.3.0

- 新增「同時下載數」設定（1～10，留空為自動）。
- 瀏覽器模式預設 2 個；Motrix 模式留空時跟隨 Motrix 的 `max-concurrent-downloads`。

## v1.2.2

- Motrix 併發數改為讀取 Motrix 的 `max-concurrent-downloads`（上限 5），完成一個自動補下一個。
- Motrix 進度查詢失敗時自動改用 `localhost` 重試。
- 連續 3 次輪詢失敗才顯示連線提示；恢復後自動消失並繼續佇列。
- 面板輪詢加入序號防護，避免舊回應覆蓋新狀態。

## v1.2.1

- PikPak API 請求加入自動重試（3 次，間隔 0.25 秒、0.75 秒），並重試 HTTP 502/503/504。
- Captcha 初始化請求同樣加入重試。
- 掃描子資料夾時，單一資料夾重試後仍失敗會先跳過並提示，不再中止整批下載。

## v1.2.0

- 新增 Motrix 下載引擎（本機 aria2 JSON-RPC）。
- 可設定 RPC 埠、RPC 密鑰、Motrix 下載目錄。
- 面板內同步 Motrix 進度、取消（`aria2.forceRemove`）與重試。
- 面板關閉時以 `chrome.alarms` 每 30 秒輪詢 Motrix。
- `manifest.json` 新增 `alarms` 權限與 `127.0.0.1` / `localhost` 主機權限。

## v1.1.0

- 新增個別取消與「取消全部」，會呼叫 `chrome.downloads.cancel()`。
- 新增自訂下載子資料夾（支援多層路徑，最多 4 層）。
- 取消中的項目會正確標記為「已取消」，不再誤判為失敗。

## v1.0.0

- 首個版本：Manifest V3 擴充功能。
- 沿用 PikPak 網頁版登入狀態（不儲存 Token）。
- 支援「全部檔案」、子資料夾、最近添加與 `/s/...` 分享頁（含分享密碼）。
- 資料夾遞迴掃描、批次佇列、進度顯示、失敗重試。
- 使用 PikPak Web API 取得下載連結，交由 `chrome.downloads` 下載。
