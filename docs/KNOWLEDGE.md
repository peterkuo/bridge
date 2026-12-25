# 合約橋牌 (`bridge`) 專案知識庫

> 遵循 `webapp-kit/docs/KNOWLEDGE.md` 四層結構，與家族共享庫 `KNOWLEDGE-POKER.md` 互補（本檔僅收合約橋牌獨有決策與經驗）。

## 🎯 第一層：願景、憲法與真人原話（神聖不可動區）

- **定位**：撲克牌類家族第 14 款旗艦作品「合約橋牌（Contract Bridge，撲克界的圍棋）」。
- **憲法底線**：100% 遵循 `POKER-GAME-SPEC.md` 全部 10 項核對清單（靈活 AI 補位、悔棋電腦隨時同意／真人同意制、Mental Poker 257-bit SRA 加密＋首攻後明手公開 13 張解密金鑰、人類天花板 SAYC＋CRN＋殘局精算 AI、L1–L6 單調校準、`◎ 評估`、變體規則全鏈路同步、桌機單頁雙欄＋手機 4 輕分頁、純 SVG 四色花色、純休閒零賭博）。
- **發布策略（2026-12-25）**：因 GitHub 連續建倉冷卻期，本次完成 6 道品質驗收與本機 `main` 初始提交，**暫勿執行 `gh repo create`**，留一鍵補發布指令於 `docs/HANDOFF.md`。

## 💡 第二層：給人看的技術真相與決策依據

1. **為什麼殘局 ≤ 4 墩就能做雙明手精確 Alpha-Beta？**
   - 剩餘 4 墩時，即使不做複雜等效剪枝，純 JS 在單一抽樣世界上的樹深度僅 16 ply、合法分枝快速收斂；搭配零配置 CRN（48 世界），L6 實測 P95 延遲僅 **14.2ms**，卻能算出飛牌（+2 墩）、清王防將吃（+1 墩）、短門王吃、忍讓斷橋與投入強迫送飛（+1 墩）的雙明手正解。
2. **為什麼 Blackwood 4NT 門檻要設 `rawHcp >= 16/17 && combinedMin >= 33`？**
   - 早期門檻只看支持點（`supp >= 17`），在 120 副 Duplicate 校準中導致 L5 偶爾衝出無控制 `6S` 宕牌掉 360 分（出現 `-7.7` 倒掛，即使勝率已達 `55.6%`）。收緊至真實 HCP 門檻後，L5 vs L4 立刻穩定為 **+15.8 分 / 62.1% 勝率**，5 階全數單調遞增。
3. **為什麼「明手攤牌」要特別設計 P2P 金鑰束？**
   - 橋牌首攻前連防家與觀戰者都不能看到明手，首攻落地後明手必須攤開 13 張給全場。我們在 `bridge-core.js` 提供 `releaseDummyKeyBundle` / `unsealDummyHand`，只釋出明手那 13 個槽位的單張解密金鑰，完全不洩漏另外三家暗手；觀戰封包在 `dummyRevealed=false` 時強制剝除 `dummyHand`。

## ⭐ 第三層：核心決策與踩坑解法

- **牌譜 `BRIDGE-RECORD v1` 必存開局 `initialRubberState`**：
  - 早期 `serializeRecord` 存的是終局後 `rubberState`（已含 `gamesWon=2` 與 `+700` 完封獎），重播時重複計獎造成 `810 vs 110` 誤差（被 Gate 1 差分測試第一時間捕獲）。改存 `initialRubberState` 後 2,000 局（含 12 盤 Rubber 結算）100% 一致。
- **殘局教學題必補完整 3 個 `Pass` 叫牌成交與 `priorPlayedCards`**：
  - 殘局題只剩 4 墩 16 張牌，若未把另外 36 張標為公開已出牌（`priorPlayedCards`），AI 的 CRN 會抽到不存在的幽靈大牌；另在 `loadPuzzleState` 補齊 `[declarer:bid, P, P, P]` 使 `BRIDGE-RECORD v1` 匯出還原時正確進入 `play` 階段。
- **`makeCards` 支援 `T` → `10` 正規化**：
  - `PokerCards.parseCard` 使用 `C10` 而非 `CT`，在題庫解析器先轉寫成 `10` 並強制斷言不可出現 `-1`，防止 `calcHCP` 出現 `NaN`。
- **Mutation Testing 補齊 2 個高價值不變量**：
  - `M08_DOUBLE_OWN_TEAM` → 在 `test-properties.mjs` 明確驗證不可對己方合約加倍；`M12_SKIP_FOLLOW_SUIT` → 在 `test-differential.mjs` 明確驗證手中有首引花色時不可回傳異花牌，達成 **12/12 KILLED (100%)**。
- **單人模式搭檔（北家 AI）當莊時的友善設計**：
  - 嚴守「由莊家操控明手」規則的同時，在單人模式下若北家 AI 擔任莊家，提供「代莊家打牌」一鍵接手按鈕，兼顧真實規則與練習樂趣。

## 📥 第四層：近期收件區

- 2026-12-25：`v001` 首版完成 17/17 `verify.mjs`、6 道品質驗收、本機 Git 初始提交；等待總控窗口統一補建倉推送並同步 `webApps`／`webApps.html`。
