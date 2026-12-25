# Contract Bridge

Live app: https://peterkuo.github.io/bridge/ · Directory: https://peterkuo.github.io/webApps/

A free, zero-CDN, offline-ready **4-player 2v2 Contract Bridge** static Web App featuring:

- **Complete Three-Phase Contract Bridge**:
  - **Auction (`1♣`–`7NT`, `Pass`, `X`, `XX`)** with strict double/redouble validation, 4-pass passed-out boards, and first-bidder-of-strain declarer assignment.
  - **Opening Lead & Dummy Reveal**: immediately after the opening lead, Dummy's 13 cards spread face up (trump suit highlighted on the left) and Declarer plays directly from Dummy.
  - **Official WBF Scoring**: **Duplicate** (default, 16-board vulnerability rotation), beginner-friendly **Mini-Bridge** (no auction required), and classic **Rubber Bridge** (below/above-line scoring & +500/+700 rubber bonuses).
- **Human-Ceiling Bridge AI (Lv.1–Lv.6) & `◎ Eval`**:
  - SAYC natural bidding engine (5-card majors, 1NT 15–17, strong 2♣, Weak Twos, Stayman 2♣, Jacoby transfers, Blackwood 4NT, takeout/penalty doubles) with plain-language explanations.
  - Zero-allocation CRN belief simulation + **exact Double-Dummy Alpha-Beta endgame solver (≤ 4 tricks)**, strictly respecting `visibleState` (zero peeking).
- **Card Tracker & Classic Puzzle Library**:
  - 4×13 matrix marking played, hand, dummy, and trump cards + detected voids + N/E/S/W auction table.
  - 10 classic bidding, finesse, trump-drawing, short-suit ruff, hold-up, throw-in endplay, and third-hand-high puzzles (shareable via QR code & URL).
- **Flexible Play Modes & Zero-Trust Crypto**:
  - Mix 1–4 humans with AI in Solo, Pass & Play (fullscreen anti-peek curtain), or Online P2P (4-char room code, QR, up to 8 read-only spectators).
  - Pure JS **257-bit SRA Mental Poker** encryption (`mental-poker.js`) deals 13 private cards each; after the opening lead, Dummy publishes only its 13 decrypt keys, and all 52 cards verify after the board.
- **Purely Casual**: virtual scoring only — zero real-money gambling or wagering.

## Install & Offline Use

- **iPhone / iPad (Safari)**: Share → Add to Home Screen → Add.
- **Android (Chrome)**: Menu (`⋮`) → Install / Add to Home screen.
- **Portable Single File**: Press `Ctrl+S` / `⌘S` or click “Download offline HTML” in Help (`?`) to save `offline.html` (works from `file://` with zero network dependencies; online-only `p2p-net.js` is excluded).
- **Updates**: Browser tabs check for updates automatically; installed home-screen copies update manually via Help → “Check for updates and install”; downloaded HTML files stay pinned.

## Languages, Privacy & Credits

- Supports 18 languages (primary-language detection with English fallback; Hant/Hans script tags prioritized for Chinese).
- Public page views only are counted via GoatCounter on the official GitHub Pages origin (no room codes, URL parameters, or game data are transmitted).
- Written by **TaiOne** (pen name sounding like Taiwan) under the [MIT License](LICENSE).

## Local Development & Verification

```sh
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
