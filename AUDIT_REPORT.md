# 合約橋牌 (`bridge`) 品質驗收報告 (`AUDIT_REPORT.md`)

- 專案路徑：`C:\projects\webApp\bridge`
- 版本：`v001`（純靜態、零外部 CDN、MIT License © 2026 TaiOne）
- 驗收日期：2026-12-25
- 執行環境：Node.js v24.20.0 · Microsoft Edge Headless CDP（Windows）

## 總覽（6 道品質驗收 ＋ `verify.mjs`）

| 閘門 | 指令 | 結果 | 關鍵量化證據 |
| --- | --- | --- | --- |
| **Static & Kit (`verify.mjs`)** | `node --test tools/verify.mjs` | **PASS (17/17)** | 18 語系全齊全、0 重複 ID、無 `location.reload`、無外部 CDN、`offline.html` 一致且含完整 MIT LICENSE、`preview.mjs` 放行清單完整、`QrEncode` 直接呼叫、52 張編解碼雙射、GoatCounter 僅限正式站 |
| **Gate 1：獨立 Reference Model 差分** | `node tools/test-differential.mjs` | **PASS** | 17,640 筆官方 WBF 計分矩陣（1..7 階 × 5 花色 × 未加倍/X/XX × 有/無身價 × 0..13 墩 × Duplicate/Mini-Bridge/Rubber）零誤差＋17 筆經典複式分數＋2,000 局三制模擬（含 12 盤 Rubber 結算）＋強制跟花＋`BRIDGE-RECORD v1` 重播 100% 一致（零 `-0`） |
| **Gate 2：Property-Based 不變量與視野隔離** | `node tools/test-properties.mjs` | **PASS** | 叫牌合法性（禁對己方加倍、禁重複再加倍、4 家 Pass 流局、最先叫出合約花色者任莊家）、120 局 52 張守恆、Undo 快照對稱、AI `visibleState` 嚴格零偷窺（首攻前觀戰／防家看不到明手）、終局鎖定 |
| **Gate 3：AI 分級校準與題庫回歸** | `node tools/calibrate-levels.mjs` | **PASS** | 1,200 副 Duplicate 2v2 輪換搭檔，5 組相鄰階梯全數單調遞增且零非法動作；10/10 經典題庫雙明手驗證 & L6 全數命中；**L6 P95 = 14.2 ms**（門檻 ≤ 1000 ms） |
| **Gate 4：定向 Mutation Testing** | `node tools/test-mutation.mjs` | **PASS (12/12 KILLED)** | 注入 12 個 P0/P1 突變體（NT 首墩 40→30、NT 超墩 30→40、小滿貫獎、受辱獎、加倍宕 2 墩、再加倍倍數、莊家取最後叫者、對己方加倍、明手不攤開、3 Pass 流局、偷窺明手、跳過跟花），**100% 擊殺** |
| **Gate 5：SRA 密碼學與 P2P 對抗** | `node tools/test-crypto-p2p.mjs` | **PASS** | 257-bit SRA 52 張發牌＋**首攻後明手 13 張解密金鑰束揭露精確還原**（零洩漏他家槽位）＋3/3 竄改攔截（洗牌／換鎖／偽造金鑰）＋主動離開金鑰交棒＋頻道前綴 `taione-brg-`＋觀戰封包零暗手洩漏＋重複 `msgId` 重放攔截 |
| **Gate 6：實機無頭 Edge 雙視窗 E2E** | `node tools/test-e2e-edge.mjs` | **PASS** | 桌機 `1280×800` `0px` 溢出、手機 `390×844` 叫牌盒與明手攤開皆 `0px` 溢出、底部 4 輕分頁切換完整保留選牌、**全按鈕實機互動檢查（Button Liveness Audit）OK**、`◎ Eval` 自動切換至評估分頁、Mini-Bridge／Rubber 正常、Share QR `<svg>` `180×180` 可見、`BRIDGE-RECORD v1` 匯出與還原正常、雙視窗 P2P SRA 發牌正常、`offline.html` (`file://`) 正常、**Console Error = 0** |

## Gate 3 詳細校準數據（1,200 副 Duplicate 2v2）

| 對決組合 | 平均分數差 (`avgScore`) | 平均 IMP (`avgIMP`) | 勝率 (`boardWin`) |
| --- | ---: | ---: | ---: |
| L2 vs L1 | +71.4 | +3.12 | 74.6% |
| L3 vs L2 | +99.7 | +4.28 | 82.9% |
| L4 vs L3 | +30.3 | +1.06 | 59.6% |
| L5 vs L4 | +15.8 | +0.77 | 62.1% |
| L6 vs L5 | +12.0 | +0.60 | 56.3% |

單步思考 P95 延遲：`L1: 0ms`、`L2: 0ms`、`L3: 0.9ms`、`L4: 1.6ms`、`L5: 7.4ms`、`L6: 14.2ms`。

## 撲克家族 10 項憲法核對

1. 靈活混搭補位（1–4 真人＋AI 補滿，Lv.1–Lv.6）：✅
2. 悔棋鐵律（電腦隨時同意／真人請求同意制，用語 `↶ 悔棋 │ ↷ 前進`）：✅
3. Mental Poker 257-bit SRA 加密（一次發 13 張＋首攻後明手公開 13 張金鑰＋局後驗牌）：✅
4. 人類天花板 AI＋嚴禁偷窺暗牌＋`calibrate-levels.mjs` 通過：✅
5. 即時輔助評估「◎ 評估」（SAYC 叫品建議＋白話理由＋預期贏墩＋成約率＋戰術標籤，禁用「讓子」）：✅
6. 變體規則選項化＋全鏈路同步（Duplicate／Mini-Bridge／Rubber、身價輪替，編入 `BRIDGE-RECORD v1`／分享／題庫／P2P）：✅
7. 完整牌譜 `BRIDGE-RECORD v1` 匯出下載／手動貼上還原＋10 題經典題庫＋QR 分享：✅
8. 桌機 1280×800 單頁雙欄＋手機 390×844 滿版 4 輕分頁＋同機傳玩全螢幕防偷窺遮罩：✅
9. 純 SVG 大角標四色花色＋護眼桌布＋多局累計戰績（單／多人分離）：✅
10. 純休閒免費虛擬計分（零賭博邊界）：✅

## 未驗證／待實機項目

- iPhone Safari / Android Chrome 實機主畫面安裝、動態島安全區與觸控手感。
- 跨網路 WebRTC（PeerJS Cloud）實機連線與 90 秒斷線重連實測。
- GitHub 建倉推送與 Pages 部署（依冷卻策略暫緩，待總控窗口統一補發布）。
