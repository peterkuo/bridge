# 合約橋牌 (`bridge`) 專案交接

## 目標與使用情境
- 撲克牌類家族第十四款旗艦作品，被譽為「撲克界的圍棋」的 4 人 2v2 搭檔合約橋牌（南＋北 NS vs 東＋西 EW）。
- 完整涵蓋三大階段：叫牌（`1♣`–`7NT`、`Pass`、`X`、`XX`）、首攻與攤明手（首攻後明手 13 張攤開由莊家點擊控制）、13 墩嚴格跟花王吃與官方 WBF 計分（Duplicate 預設、Mini-Bridge 新手無叫牌入門、Rubber 盤局變體）。
- 支援單人對電腦、同機傳玩（全螢幕防偷窺遮罩）、線上 P2P（4 碼房號＋QR＋最多 8 人唯讀觀戰）與可離線單檔 `offline.html`（`Ctrl+S`／`⌘S`）。

## 使用者已確認的偏好、專案例外及原因
- 嚴格對齊 `POKER-GAME-SPEC.md` 全部 10 項憲法核對清單，無任何省略項。
- 依使用者本次授權（GitHub 建倉冷卻策略）：完成全部測試、6 道品質驗收與本機 Git 初始提交（`main` 工作區乾淨），**暫勿執行 `gh repo create`**，留下一鍵補發布指令交由總控窗口於全部 20 款完成後統一補建倉推送並同步 `webApps`。

## 檔案分工、資料保存、版本與快取機制
- 共用四件套：`poker-cards.js`（標準 52 張 ID 0..51，純 SVG 大角標＋四色花色）、`mental-poker.js`（257-bit SRA 加密，搭配 `bridge-core.js` 的明手 13 張金鑰揭露輔助）、`p2p-net.js`（獨立前綴 `taione-brg-`，排除於 `offline.html`）、`qr.js`。
- 核心與 AI：`bridge-core.js`（三制計分、身價輪替、`BRIDGE-RECORD v1`、10 題經典題庫、嚴格 `visibleState`）、`bridge-ai.js`（SAYC 自然制叫牌＋零配置 CRN＋殘局 ≤4 墩 Alpha-Beta 雙明手精算）、`app.js`、`locales.js`（18 語系）。
- 網站與離線：`index.html`、`style.css`、`version.js`（`v001`）、`sw.js`、`site.js`、`download.js`、`versions.js`、`offline.html`、`manifest.webmanifest`、`history/index.json`（`[]`）。
- 瀏覽器本機保存鍵：`bridge:v1:state`（偏好＋單／多人分離累計戰績）、`bridge:v1:lang`（手動語系偏好），全數安全 `try/catch` 包覆。

## 單檔離線版產生與驗收、授權和素材來源
- `node tools/prepare-preview.mjs` 產生 `offline.html`，已排除 `site.js`、`download.js`、`versions.js`、`p2p-net.js`，並保留 R042 `moreAppsLink` 單一白名單外連（僅點擊開啟）。
- 全部程式、純 SVG 牌面與 PNG 圖示（`tools/gen-icons.mjs` 深松綠絨＋金橋弧＋紅心 A／黑桃 A）皆為原創自製，採用 MIT License（`LICENSE`，© 2026 TaiOne）。

## 本次更新的通用偏好與範本同步狀態
- 已完整核對 `C:\projects\AGENTS.md`、`webApp/AGENTS.md`、`webapp-kit/AGENTS.md`、`START.md`、`design.md`、`publishing.md`、`languages.md`、`legal.md`、`POKER-GAME-SPEC.md`、`KNOWLEDGE-POKER.md`。
- 避坑項目全數通過：無 `location.reload`（含註解）、無裸寫儲存鍵註解、無 `src=`/`href=` 變數名、`app.js` 無 `data-text="browserUpdates"`、`p2p-net.js` 無字面 `WebSocket`、`directory-names.json` 避開與 `bridge` 同名（`en: "Contract Bridge"`, `fr: "Bridge Contrat"`, `tr: "Kontrat Briç"`）、中文偵測先判 `hant`/`hans` 再判地區、`zh-TW`/`zh-CN` 的 `fixedVersion` 含 `HTML`、零 `-0`、無 BOM UTF-8、`finally` 配 `catch` 設 `process.exitCode = 1`。

## 共用 webApps.html 與 GitHub 公開 webApps 目錄各自的登記及驗收狀態
- 尚未建倉推送與收錄（冷卻策略）。待總控窗口補發布後同步更新 `webApps` 公開目錄與本機 `webApps.html`。

## 本機預覽、測試、建置及發布指令
```powershell
Set-Location C:\projects\webApp\bridge
node tools/gen-icons.mjs
node tools/prepare-preview.mjs
node tools/preview.mjs
node --test tools/verify.mjs
node tools/test-differential.mjs
node tools/test-properties.mjs
node tools/calibrate-levels.mjs
node tools/test-mutation.mjs
node tools/test-crypto-p2p.mjs
node tools/test-e2e-edge.mjs
```

### 一鍵補發布指令（供總控窗口於冷卻期後統一執行）
```powershell
Set-Location C:\projects\webApp\bridge
gh repo create peterkuo/bridge --public --source=. --remote=origin --push --description "Contract Bridge — 4-player 2v2 partnership card game with SAYC bidding, dummy reveal, Duplicate/Mini-Bridge/Rubber scoring, Lv.1-6 AI, exact <=4-trick endgame solver, card tracker, puzzles, and zero-trust Mental Poker SRA P2P."
gh api -X POST repos/peterkuo/bridge/pages -f source[branch]=main -f source[path]=/
gh api -X PUT repos/peterkuo/bridge/pages -f https_enforced=true
node -e "console.log('Verify:', 'https://peterkuo.github.io/bridge/version.js')"
```

## GitHub 儲存庫、分支、Pages 來源、正式網址
- 預期儲存庫：`https://github.com/peterkuo/bridge`（**待補建倉**）
- 本機分支：`main`（已完成初始提交，詳見 `git log -1`）
- 預期 Pages 來源：`main` / `/`
- 預期正式網址：`https://peterkuo.github.io/bridge/`

## 如何查核線上版本與本機待發布內容
- 補發布後查詢：`https://peterkuo.github.io/bridge/version.js`（預期 `const RELEASE = 'v001';`）
- 部署查詢：`gh api repos/peterkuo/bridge/pages/builds --jq '.[0] | {status, commit, updated_at, error}'`

## 統計、搜尋驗證及索引狀態
- `site.js` 已配置 GoatCounter 正式站條件（`https://taione.goatcounter.com/count?p=/bridge/&t=bridge`），本機／離線不送請求。

## 已測項目與結果、實機待測項目
- 詳見 [AUDIT_REPORT.md](../AUDIT_REPORT.md)：`verify.mjs` 17/17 與 6 道品質驗收 **全數 PASS**（17,640 筆計分矩陣、2,000 局三制差分、120 局視野隔離、1,200 副 Duplicate 單調校準 L6 P95=14.2ms、10/10 題庫命中、12/12 突變體擊殺、SRA 明手金鑰揭露與 P2P 對抗、無頭 Edge 雙視窗 E2E 0 error）。
- 2026-12-26 七點式靜態審查與千局無頭壓測（`tools/state-test.mjs`）：
  - 修復 5 組穩定性與資訊隔離缺陷（最小局部 Diff）：
    1. `bridge-core.js`：`cloneState` 補深拷貝 `priorPlayedCards` 與 `cryptoProof` 並對齊 `tricks` 物件鍵序（`{ leader, plays, winner }`），避免殘局題 Undo 遺失已出牌資訊及 JSON 鍵序不對稱。
    2. `bridge-core.js`：補齊純 JSON 的 `seq`、`controllerEpoch`、`processedReqIds`（上限 500）與 `applyAction`（終局判斷前先檢 `reqId` 冪等、舊 `seq`、舊 `controllerEpoch`）；新增 `sanitizeStateForPlayer`（統一遮蔽 `seed`、`cryptoProof`、`processedReqIds`、私有叫牌 `note`、非終局 `initialHands`/`showdownHands`、未開牌 `dummyHand` 與他家手牌，保留 `handCounts`）；強化 `applyMiniBridgeContract`（擋 `boolean`/`null`/`''`）、`isCallLegal`/`applyBid`/`applyPlayCard`（`Number.isInteger(seat)`）、`createRound`（`zeroSafe(initialMatchScores)` 防 `-0`）與 `parseRecord`（`Number.isFinite`）。
    3. `p2p-net.js`：`filterForSpectator` 內建不依賴 `root.MentalPoker` 的機密黑名單（補攔 `proof`/`mp_proof`），剝除 `bid.note` 與 `state_sync` 的 `initialHands`/`seed`/`cryptoProof`/`proof`/`undoStack`/`redoStack`/`processedReqIds`/`reqIds` 及非終局 `showdownHands`；`ws.onopen` 補 `closed` 守衛並於 `close()` 清除 `heartbeatTimer`。
    4. `app.js`：P2P 改採最低空席 `[1,2,3]`＋`reconnectToken` 重連歸位，改由房主權威處理 `bid_req`/`play_req`/`undo_req` 並逐席下發 `sanitizeStateForPlayer`（移除客端補假牌本地推局），新增 `p2pSyncedSeq` 防跨房誤丟首包，集中式 `cleanup()` 清除 `aiTimer`/`toastTimer`/`p2pReconnectTimers` 並於 `beforeunload` 呼叫。
    5. `app.js`：`scheduleAI` 綁定 `controllerEpoch`/`seq`/`boardNo` 防幽靈回合；Undo/Redo 遞增覆寫 `seq`/`controllerEpoch` 並回滾終局統計 `lastRecordedResult` 防重複計分；`renderSeats` 改讀 `state.handCounts?.[s] ?? state.hands[s].length`；`renderTracker` 改以聯集集合計算 `unseen`；`renderEval` 補 `#passCurtain` 防偷窺遮罩與北家 AI 代打視角修正（`hintBtn` 同步改用 `getActingControllerSeat()`）；`renderResultOverlay` 支援 `showdownHands`；`ioImportBtn` 重置完整 UI/P2P 暫存狀態；`note`/`moveLogItems` 補 `escapeHtml`。
  - 驗證全數 PASS：`node tools/offline.mjs`、`node tools/state-test.mjs`（`PASS: [bridge] 1000 games, 0 errors`）、`node --test tools/verify.mjs`（17/17）、`stability-lint.mjs`（0 error / 0 warn）、`test-differential.mjs`（17,640 筆計分＋2,000 局）、`test-properties.mjs`（120 局）、`test-crypto-p2p.mjs`、`test-e2e-edge.mjs`（雙視窗 P2P SRA＋離線單檔 0 error）。
  - `[KNOWN_BUGS_CANDIDATE]` [P2P 跨房 seq 殘留誤丟首包] 客端加入新房時若沿用上一局／單機的 `state.seq` 比對新房主的 `state_sync.seq`，會將新房主首包當成舊包丟棄而停在舊局 -> 與本機 `state.seq` 分離追蹤 `p2pSyncedSeq`，於每次新連線／進房重置為 `-1`。
- 2026-12-26 依 `docs/REVIEW.md` 完成 **v002** 關鍵 Bug 與 Top 3 修繕：
  1. **P2P 雙向悔棋同意制與明手／觀戰同步補齊**：`app.js` 補通房主與客端雙向 `undo_req` / `undo_res` 網路同意制（無遠端真人時房主直接退回，有遠端真人時經對方確認；拒絕時回傳提示），`dummy_revealed` 一併附帶真實明手並即時提示，更新 `p2pCryptoNote` 為清楚誠實的房主端 SRA 加密說明；`test-e2e-edge.mjs` 補上雙視窗＋觀戰者 `state_sync` 實戰驗證。
  2. **解放叫牌盒與手機觸控熱區（R100）**：於 `renderAll()` 同步 `.table-felt[data-phase]`，叫牌期（`auction` / `minibridge_select`）自動隱藏空白 `#trickCompass`、`#centerMeta` 與反灰的 `#actionBtn` / `#clearSelBtn`；移除 `.bid-matrix` 的 `max-height` 內部捲軸讓 `1♣–7NT` 一次攤平，拉大叫牌格與手機底部熱區對齊 `--tap-min: 44px`，收斂 `Pass/X/XX` 飽和度融入無印配色。
  3. **靜默體驗坑與互動完善**：`renderEval()` 與 `renderBiddingBox()` 加入局面 key 快取避免選牌重算 48 次模擬與搶覆 `hintedCard`；`recordBoardResult()` 與結算卡補入 Rubber 完封獎 `+500/+700`（且 Undo 正確扣回）；`#resetScoreBtn` 加上 R099 二次點擊確認防誤觸；`bridge-ai.js` 移除 1NT 回應死碼並修正 5-5 高花優先轉叫黑桃；終局 `Review` 升級為逐墩步進覆盤條（`#reviewBar`）；`#modeDialog` 新增「經典題庫（10 題）」快速入口，`#shareDialog` 新增「複製戰果摘要」。
  4. **新版號與全套驗收（v002）**：已更新 `version.js` 至 `v002` 並以 `node tools/offline.mjs` 重建 `offline.html`；全套測試通過：`verify.mjs` 17/17、`stability-lint.mjs` 0 error / 0 warn、`test-properties.mjs`、`test-crypto-p2p.mjs`、`test-e2e-edge.mjs`（0px overflow + 叫牌盒無捲軸 + 二次重置防呆 + P2P 雙端與觀戰同步 + `offline.html` 0 error）、`stability-smoke.mjs` 5/5 gates、`state-test.mjs` 1000 games 0 errors。
- 2026-12-27 版面與互動規範對齊（對齊最新 `POKER-GAME-SPEC.md`）：
  1. **桌機 `>= 960px` 左側 100% 全滿屏大牌桌**：採 CSS Grid ＋ `.workspace { display: contents }` 將 `.topbar` 收進右側欄（`308px–344px`）最上方（零重複 ID、不影響手機頂列），左側牌桌從頂到底滿屏延伸並自適應放大牌面（`1280×800` 手牌 `84×120px`、明手與中央吃墩區同步放大，叫牌盒與牌桌 0px 裁剪/溢出；並將 `.card-btn` 改為 `margin-inline-start` 修正 `ar` RTL 疊牌對齊）。
  2. **玩家家別／方位全鏈路一致標示（18 語系）**：新增 `getSelfSeat()` / `teamDisplayName()` 與 18 語系 `seatYou`、`youShort`、`teamNSBase`、`teamEWBase`、`teamSelf`、`teamOpp`（並補齊 `hi`/`bn`/`id`/`vi`/`th` 四方位翻譯），牌桌座位（如「南家（你）」／P2P 客端「西家（你）」）、計分板、叫牌表頭、斷門矩陣、出牌紀錄與結算明細一致標示玩家所屬家別；手機 `.seat-name` 解除 `52px` 截字限制。
  3. **疊牌零遮擋與消滅偽按鈕**：`.trick-compass`、`.tc-slot` 與 `.pcard-svg` 設 `pointer-events: none`；評估面板右上 `#evalStatusTag` 改為真實 `<button>`（點擊切換開關並同步 `aria-pressed`），頂部 `#modeBadge` 改為真實 `<button>`（點擊開模式視窗）；結算覆蓋彈窗新增 `#resultCloseBtn`（`×`）關閉鍵以便檢視殘局後再決定動作。
  4. **驗證與離線檔重建**：`node tools/offline.mjs`、`node --test tools/verify.mjs`（17/17 PASS）、`stability-lint.mjs`（0 error / 0 warn）、`tools/test-e2e-edge.mjs`（含桌機全滿屏頂部對齊、0px 溢出、座標 Hit-Test、方位標示、`#evalStatusTag`/`#modeBadge`/`#resultCloseBtn` 互動、手機 390×844 4 分頁保選牌、P2P 雙視窗＋觀戰 SRA、`offline.html` `file://` 全 PASS、0 console error）。
- 待實機項目：iPhone / Android 實機安裝與跨網路 WebRTC 對戰測試。

## 已知限制與下一步
- 公開清單一行介紹建議草稿（供總控窗口確認）：
  - 繁中：「經典 4 人 2v2 合約橋牌，支援 SAYC 自然制叫牌與白話解說、攤明手控牌、複式／簡易／盤局計分、Lv.1–6 電腦（殘局精算）與 SRA 加密連線。」
  - 英文：「Classic 4-player 2v2 Contract Bridge with SAYC bidding explanations, dummy reveal, Duplicate/Mini-Bridge/Rubber scoring, Lv.1–6 AI with exact endgame solver, and SRA P2P.」
- 待總控窗口於冷卻期結束後執行上方一鍵補發布指令，並同步收錄至 `webApps` 與 `webApps.html`。

## 2026-12-27 Wave 2 規範對齊紀錄（`v004`）
- **`R163` 綠絨桌校準護眼主題**：於「？」外觀偏好新增 6 組校準色票＋自訂 `<input type="color">`（自動依亮度保底 ≥ 7:1），深色模式下 52 張記牌器／叫牌表／評估／彈窗全面 token 化，牌桌白卡面維持高對比。
- **P2P 連線大廳與桌機側欄自適應**：`#p2pLobbyBox` 補「連線大廳」標題並修正過時「Zero-trust」文案；桌機 `>= 960px` 新增可拖拉分隔線 `#paneResizer`（`300px`～`50%` 上限 `640px`、雙擊還原、鍵盤微調、記憶 `prefs.sideWidth`）＋右欄 `container-type: inline-size` 元件同步放大。
- **共通規範修復**：`@media screen { [hidden] { display: none !important; } }`（R105）、`#language` 移入 `#helpDialog`（R100）、`#helpDialog` 移至首個 `<dialog>`（R111/R168）、`t()` 去除原始 key fallback（R095）、`#appToast` 預設隱藏（R154）、`.room-input` `flex-shrink: 0`（R115）、移除 `#mbAutoBtn` 造成 `{c}` 佔位符殘留之靜態 `data-text="miniBridgeAuto"`，升版 `v004` 並重建 `offline.html`。
- **驗收全過**：`verify.mjs`（17/17）、`stability-lint`（0 error / 0 warn）、`stability-smoke`（8/8）、`state-test`（1000 games）、`differential`、`properties`、`crypto-p2p`、`mutation`（12/12）、`test-e2e-edge`（0 error）。

## 2026-12-29 · wave1 BRIDGE-P1-002

單人前進至歷史末端才交回既有 scheduleAI 判斷下一手。保留中途回看，不改叫牌、出牌、棋力、同機或連線規則。 Chrome 桌機及手機尺寸離線檔、專案測試 17 項通過，靜態檢查無新增錯誤或警告。v005 僅本機預覽，未提交、未發布。

## 2026-12-29 · wave3 BRIDGE-P1-001

固定停叫、加倍與再加倍共用原 submitBid。保留合法性及悔棋前進排程。 Chrome 本機網頁與離線檔、專案測試 17 項通過，靜態檢查無新增錯誤或警告。v005 僅本機預覽，未提交、未發布。

## T5 靜態回測 · v005

已處理 clipboard-missing-execcommand、moreapps-id-nonstandard。Chrome 網頁與離線版、專案測試 17 項及 strict 通過。沿用本機候選，未提交、未發布。
