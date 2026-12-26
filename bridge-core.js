/*
 * Contract Bridge pure game engine (zero DOM / zero network dependencies).
 * Supports:
 *   - 4-player 2v2 partnership: South(0)+North(2)=NS (team 0) vs West(1)+East(3)=EW (team 1)
 *   - Clockwise turn order: 0(S) -> 1(W) -> 2(N) -> 3(E) -> 0(S)
 *   - Full Auction (1C..7NT, P, X, XX) with strict legal validation, passed-out,
 *     first-bidder-of-strain declarer rule, opening lead, dummy reveal & control
 *   - 3 scoring variants: Duplicate (default), Mini-Bridge (no auction beginner mode), Rubber
 *   - Vulnerability modes: Standard 16-board rotation, Fixed None, Fixed Both
 *   - Strict visibleState isolation (zero peeking at unrevealed hands)
 *   - BRIDGE-RECORD v1 serialization & full replay parser
 *   - 10 classic bridge bidding / finesse / draw-trump / ruff / hold-up / endplay / lead puzzles
 *   - Mental Poker SRA dummy-key reveal helper
 * Card IDs match PokerCards: 0..51 (suit=floor(id/13): 0=C,1=D,2=H,3=S; face=id%13: 0=A..12=K).
 * MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const PC = (typeof module !== 'undefined' && module.exports)
    ? require('./poker-cards.js')
    : root.PokerCards;

  const STRAINS = ['C', 'D', 'H', 'S', 'N'];
  const STRAIN_SYMBOLS = ['♣', '♦', '♥', '♠', 'NT'];
  const SEAT_LETTERS = ['S', 'W', 'N', 'E'];
  const HCP_MAP = [4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3]; // face: A=4, J=1, Q=2, K=3

  // Official WBF Duplicate 16-board rotation: [dealerSeat (N=2,E=3,S=0,W=1), vul]
  // vul: 'none' | 'ns' | 'ew' | 'both'
  const BOARD_ROTATION = [
    { dealer: 2, vul: 'none' }, { dealer: 3, vul: 'ns' },   { dealer: 0, vul: 'ew' },   { dealer: 1, vul: 'both' },
    { dealer: 3, vul: 'ns' },   { dealer: 0, vul: 'ew' },   { dealer: 1, vul: 'both' }, { dealer: 2, vul: 'none' },
    { dealer: 0, vul: 'ew' },   { dealer: 1, vul: 'both' }, { dealer: 2, vul: 'none' }, { dealer: 3, vul: 'ns' },
    { dealer: 1, vul: 'both' }, { dealer: 2, vul: 'none' }, { dealer: 3, vul: 'ns' },   { dealer: 0, vul: 'ew' }
  ];

  const DEFAULT_RULES = Object.freeze({
    scoring: 'duplicate', // 'duplicate' | 'minibridge' | 'rubber'
    vulMode: 'rotate16'   // 'rotate16' | 'none' | 'both'
  });

  const RULE_PRESETS = {
    duplicate: { scoring: 'duplicate', vulMode: 'rotate16' },
    minibridge: { scoring: 'minibridge', vulMode: 'none' },
    rubber: { scoring: 'rubber', vulMode: 'rotate16' }
  };

  function normalizeRules(input) {
    const r = input || {};
    const scoring = ['duplicate', 'minibridge', 'rubber'].includes(r.scoring) ? r.scoring : 'duplicate';
    const vulMode = ['rotate16', 'none', 'both'].includes(r.vulMode) ? r.vulMode : 'rotate16';
    return { scoring, vulMode };
  }

  function zeroSafe(n) {
    return n === 0 ? 0 : n;
  }

  function teamOf(seat) { return seat & 1; } // 0=NS, 1=EW
  function partnerOf(seat) { return (seat + 2) & 3; }
  function nextSeat(seat) { return (seat + 1) & 3; }

  // Bridge card rank: 2=2..10=10, J=11, Q=12, K=13, A=14
  function cardRank(cardId) {
    const f = cardId % 13;
    return f === 0 ? 14 : f + 1;
  }

  function suitOf(cardId) { return (cardId / 13) | 0; }

  function sortHandBridge(cards, trumpSuit) {
    const order = (trumpSuit != null && trumpSuit >= 0 && trumpSuit <= 3)
      ? [trumpSuit, ...[3, 2, 1, 0].filter(s => s !== trumpSuit)]
      : [3, 2, 1, 0]; // S, H, D, C
    return cards.slice().sort((a, b) => {
      const sa = suitOf(a), sb = suitOf(b);
      if (sa !== sb) return order.indexOf(sa) - order.indexOf(sb);
      return cardRank(b) - cardRank(a);
    });
  }

  function handSuitCounts(cards) {
    const c = [0, 0, 0, 0];
    for (let i = 0; i < cards.length; i++) c[suitOf(cards[i])]++;
    return c;
  }

  function handBySuit(cards) {
    const g = [[], [], [], []];
    for (let i = 0; i < cards.length; i++) g[suitOf(cards[i])].push(cards[i]);
    for (let s = 0; s < 4; s++) g[s].sort((a, b) => cardRank(b) - cardRank(a));
    return g;
  }

  function calcHCP(cards) {
    let pts = 0;
    for (let i = 0; i < cards.length; i++) pts += HCP_MAP[cards[i] % 13];
    return pts;
  }

  function calcLengthPoints(cards) {
    const c = handSuitCounts(cards);
    let lp = 0;
    for (let s = 0; s < 4; s++) if (c[s] > 4) lp += c[s] - 4;
    return lp;
  }

  function calcSupportPoints(cards, trumpSuit) {
    const hcp = calcHCP(cards);
    const c = handSuitCounts(cards);
    let sp = 0;
    for (let s = 0; s < 4; s++) {
      if (s === trumpSuit) continue;
      if (c[s] === 0) sp += 5;
      else if (c[s] === 1) sp += 3;
      else if (c[s] === 2) sp += 1;
    }
    return hcp + sp;
  }

  function isBalanced(cards) {
    const c = handSuitCounts(cards).slice().sort((a, b) => b - a);
    const pat = c.join('-');
    return pat === '4-3-3-3' || pat === '4-4-3-2' || pat === '5-3-3-2';
  }

  function shapeString(cards) {
    const c = handSuitCounts(cards);
    return `${c[3]}-${c[2]}-${c[1]}-${c[0]}`; // S-H-D-C
  }

  function countAces(cards) {
    let a = 0;
    for (let i = 0; i < cards.length; i++) if ((cards[i] % 13) === 0) a++;
    return a;
  }

  function countStoppers(cards, suit) {
    const ranks = cards.filter(id => suitOf(id) === suit).map(cardRank);
    if (ranks.includes(14)) return true; // A
    if (ranks.includes(13) && ranks.length >= 2) return true; // Kx
    if (ranks.includes(12) && ranks.length >= 3) return true; // Qxx
    if (ranks.includes(11) && ranks.length >= 4) return true; // Jxxx
    return false;
  }

  // ---- Bidding call helpers ----
  function parseCall(str) {
    if (typeof str !== 'string') return null;
    const u = str.trim().toUpperCase().replace('♣', 'C').replace('♦', 'D').replace('♥', 'H').replace('♠', 'S');
    if (u === 'P' || u === 'PASS') return { type: 'pass', code: 'P' };
    if (u === 'X' || u === 'D' || u === 'DBL' || u === 'DOUBLE') return { type: 'double', code: 'X' };
    if (u === 'XX' || u === 'R' || u === 'RDBL' || u === 'REDOUBLE') return { type: 'redouble', code: 'XX' };
    const m = /^([1-7])([CDHSN])T?$/.exec(u);
    if (!m) return null;
    const level = Number(m[1]);
    const strain = STRAINS.indexOf(m[2]);
    if (strain < 0) return null;
    return { type: 'bid', level, strain, index: (level - 1) * 5 + strain, code: `${level}${STRAINS[strain]}` };
  }

  function makeBidCode(level, strain) {
    return `${level}${STRAINS[strain]}`;
  }

  function formatCall(code) {
    const c = parseCall(code);
    if (!c) return String(code || '');
    if (c.type === 'pass') return 'Pass';
    if (c.type === 'double') return 'X';
    if (c.type === 'redouble') return 'XX';
    return `${c.level}${STRAIN_SYMBOLS[c.strain]}`;
  }

  function formatContract(contract, vul) {
    if (!contract || contract.passedOut) return 'Passed Out';
    const dTag = contract.doubled === 2 ? 'XX' : (contract.doubled === 1 ? 'X' : '');
    const vulTag = vul ? 'V' : 'NV';
    return `${contract.level}${STRAIN_SYMBOLS[contract.strain]}${dTag} · ${SEAT_LETTERS[contract.declarer]} (${vulTag})`;
  }

  function bidIndex(code) {
    const c = parseCall(code);
    return c && c.type === 'bid' ? c.index : -1;
  }

  function allBidCodes() {
    const out = [];
    for (let lvl = 1; lvl <= 7; lvl++) {
      for (let s = 0; s < 5; s++) out.push(makeBidCode(lvl, s));
    }
    return out;
  }

  const ALL_BIDS = allBidCodes();

  function boardInfo(boardNo, vulMode, rubberState) {
    const idx = ((Math.max(1, boardNo | 0) - 1) % 16);
    const base = BOARD_ROTATION[idx];
    let vul = base.vul;
    if (vulMode === 'none') vul = 'none';
    else if (vulMode === 'both') vul = 'both';
    else if (rubberState) {
      const nsV = (rubberState.gamesWon?.[0] || 0) >= 1;
      const ewV = (rubberState.gamesWon?.[1] || 0) >= 1;
      vul = nsV && ewV ? 'both' : nsV ? 'ns' : ewV ? 'ew' : 'none';
    }
    return { boardNo: Math.max(1, boardNo | 0), dealer: base.dealer, vul };
  }

  function isTeamVul(vul, team) {
    if (vul === 'both') return true;
    if (vul === 'ns') return team === 0;
    if (vul === 'ew') return team === 1;
    return false;
  }

  // Analyze an auction sequence to derive last valid bid, doubled state, completion & declarer
  function analyzeAuction(auction, dealer) {
    let lastBid = null; // { call, level, strain, index, seat, pos }
    let doubled = 0;    // 0 none, 1 X, 2 XX
    let doubledBy = -1;
    let redoubledBy = -1;
    let passRun = 0;
    const firstStrainBidder = [[ -1, -1, -1, -1, -1 ], [ -1, -1, -1, -1, -1 ]]; // [team][strain]

    for (let i = 0; i < auction.length; i++) {
      const entry = auction[i];
      const seat = entry.seat;
      const c = parseCall(entry.call);
      if (!c) return { valid: false, error: 'invalid_call' };
      if (c.type === 'pass') {
        passRun++;
      } else if (c.type === 'double') {
        if (!lastBid || doubled !== 0 || teamOf(lastBid.seat) === teamOf(seat)) {
          return { valid: false, error: 'illegal_double' };
        }
        doubled = 1;
        doubledBy = seat;
        passRun = 0;
      } else if (c.type === 'redouble') {
        if (!lastBid || doubled !== 1 || teamOf(lastBid.seat) !== teamOf(seat)) {
          return { valid: false, error: 'illegal_redouble' };
        }
        doubled = 2;
        redoubledBy = seat;
        passRun = 0;
      } else {
        if (lastBid && c.index <= lastBid.index) {
          return { valid: false, error: 'insufficient_bid' };
        }
        lastBid = { call: c.code, level: c.level, strain: c.strain, index: c.index, seat, pos: i };
        const t = teamOf(seat);
        if (firstStrainBidder[t][c.strain] === -1) firstStrainBidder[t][c.strain] = seat;
        doubled = 0;
        doubledBy = -1;
        redoubledBy = -1;
        passRun = 0;
      }
    }

    const turnSeat = (dealer + auction.length) & 3;
    const passedOut = auction.length === 4 && !lastBid && passRun === 4;
    const complete = passedOut || (lastBid !== null && passRun === 3);

    let contract = null;
    if (passedOut) {
      contract = { passedOut: true };
    } else if (complete && lastBid) {
      const decTeam = teamOf(lastBid.seat);
      const declarer = firstStrainBidder[decTeam][lastBid.strain];
      const dummy = partnerOf(declarer);
      const leader = nextSeat(declarer);
      contract = {
        passedOut: false,
        level: lastBid.level,
        strain: lastBid.strain,
        trumpSuit: lastBid.strain === 4 ? -1 : lastBid.strain,
        doubled,
        doubledBy,
        redoubledBy,
        declarer,
        dummy,
        leader,
        declaringTeam: decTeam
      };
    }

    return {
      valid: true,
      lastBid,
      doubled,
      doubledBy,
      redoubledBy,
      passRun,
      turnSeat,
      passedOut,
      complete,
      contract,
      firstStrainBidder
    };
  }

  function isCallLegal(auction, seat, callCode) {
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) return false;
    const c = parseCall(callCode);
    if (!c) return false;
    const info = analyzeAuction(auction, 0); // dealer irrelevant for legality except team check uses entry.seat
    if (!info.valid || info.complete) return false;
    if (c.type === 'pass') return true;
    if (c.type === 'double') {
      return info.lastBid !== null && info.doubled === 0 && teamOf(info.lastBid.seat) !== teamOf(seat);
    }
    if (c.type === 'redouble') {
      return info.lastBid !== null && info.doubled === 1 && teamOf(info.lastBid.seat) === teamOf(seat);
    }
    return info.lastBid === null || c.index > info.lastBid.index;
  }

  function legalCalls(auction, seat) {
    const info = analyzeAuction(auction, 0);
    if (!info.valid || info.complete) return [];
    const out = ['P'];
    if (info.lastBid && info.doubled === 0 && teamOf(info.lastBid.seat) !== teamOf(seat)) out.push('X');
    if (info.lastBid && info.doubled === 1 && teamOf(info.lastBid.seat) === teamOf(seat)) out.push('XX');
    const minIdx = info.lastBid ? info.lastBid.index + 1 : 0;
    for (let idx = minIdx; idx < ALL_BIDS.length; idx++) out.push(ALL_BIDS[idx]);
    return out;
  }

  // ---- Mini-Bridge auto-contract suggestion (beginner friendly) ----
  function computeMiniBridgeInfo(hands, dealer) {
    const hcps = hands.map(calcHCP);
    const nsHcp = hcps[0] + hcps[2];
    const ewHcp = hcps[1] + hcps[3];
    const declaringTeam = nsHcp > ewHcp ? 0 : (ewHcp > nsHcp ? 1 : teamOf(dealer));
    const sA = declaringTeam === 0 ? 0 : 1;
    const sB = partnerOf(sA);
    let declarer;
    if (hcps[sA] > hcps[sB]) declarer = sA;
    else if (hcps[sB] > hcps[sA]) declarer = sB;
    else declarer = (sA === dealer || sA === nextSeat(dealer)) ? sA : sB;
    const dummy = partnerOf(declarer);
    const combinedHcp = declaringTeam === 0 ? nsHcp : ewHcp;
    const decCounts = handSuitCounts(hands[declarer]);
    const dumCounts = handSuitCounts(hands[dummy]);
    const fitCounts = [0, 1, 2, 3].map(s => decCounts[s] + dumCounts[s]);

    // Suggested strain: prefer 8+ major (S > H), then NT if balanced/strong, then 8+ minor
    let strain = 4; // NT
    if (fitCounts[3] >= 8 && fitCounts[3] >= fitCounts[2]) strain = 3;
    else if (fitCounts[2] >= 8) strain = 2;
    else if (Math.max(fitCounts[0], fitCounts[1]) >= 9 && (!isBalanced(hands[declarer]) || !isBalanced(hands[dummy]))) {
      strain = fitCounts[1] >= fitCounts[0] ? 1 : 0;
    }

    let level = 1;
    if (combinedHcp >= 37) level = 7;
    else if (combinedHcp >= 33) level = 6;
    else if (combinedHcp >= 29 && strain <= 1) level = 5;
    else if (combinedHcp >= 25 && (strain === 2 || strain === 3)) level = 4;
    else if (combinedHcp >= 25 && strain === 4) level = 3;
    else if (combinedHcp >= 22) level = 2;
    else level = 1;

    return {
      hcps,
      nsHcp,
      ewHcp,
      declaringTeam,
      declarer,
      dummy,
      combinedHcp,
      fitCounts,
      suggestedLevel: level,
      suggestedStrain: strain
    };
  }

  // ---- Trick-play legality & winner ----
  function legalCardsForPlay(hand, currentTrick) {
    if (!hand || hand.length === 0) return [];
    if (!currentTrick || currentTrick.length === 0) return hand.slice();
    const leadSuit = suitOf(currentTrick[0].card);
    const follow = [];
    for (let i = 0; i < hand.length; i++) {
      if (suitOf(hand[i]) === leadSuit) follow.push(hand[i]);
    }
    return follow.length > 0 ? follow : hand.slice();
  }

  function trickWinner(trick, trumpSuit) {
    const leadSuit = suitOf(trick[0].card);
    let best = trick[0];
    for (let i = 1; i < trick.length; i++) {
      const cur = trick[i];
      const cs = suitOf(cur.card), bs = suitOf(best.card);
      const curTrump = trumpSuit >= 0 && cs === trumpSuit;
      const bestTrump = trumpSuit >= 0 && bs === trumpSuit;
      if (curTrump && !bestTrump) {
        best = cur;
      } else if (curTrump && bestTrump) {
        if (cardRank(cur.card) > cardRank(best.card)) best = cur;
      } else if (!bestTrump && cs === leadSuit && bs === leadSuit) {
        if (cardRank(cur.card) > cardRank(best.card)) best = cur;
      }
    }
    return best.seat;
  }

  // ---- Official WBF Contract Bridge Scoring ----
  // Returns full breakdown for Duplicate (and Mini-Bridge) or Rubber single-hand scoring.
  function scoreContract(contract, declarerTricks, vulFlag, scoringMode) {
    if (!contract || contract.passedOut) {
      return {
        passedOut: true,
        declaringTeam: -1,
        made: false,
        delta: 0,
        trickPoints: 0,
        overtrickPoints: 0,
        gameBonus: 0,
        slamBonus: 0,
        insultBonus: 0,
        penalty: 0,
        declarerScore: 0,
        defenderScore: 0,
        nsDelta: 0,
        ewDelta: 0,
        belowLine: 0,
        aboveLine: 0
      };
    }
    const { level, strain, doubled, declaringTeam } = contract;
    const needed = 6 + level;
    const delta = declarerTricks - needed;
    const vul = Boolean(vulFlag);
    const mult = doubled === 2 ? 4 : (doubled === 1 ? 2 : 1);
    const isRubber = scoringMode === 'rubber';

    if (delta >= 0) {
      const baseTrick = strain === 4 ? (40 + (level - 1) * 30) : ((strain === 0 || strain === 1) ? level * 20 : level * 30);
      const trickPoints = baseTrick * mult;
      const isGame = trickPoints >= 100;
      const gameBonus = isRubber ? 0 : (isGame ? (vul ? 500 : 300) : 50);
      const slamBonus = level === 7 ? (vul ? 1500 : 1000) : (level === 6 ? (vul ? 750 : 500) : 0);
      const insultBonus = doubled === 2 ? 100 : (doubled === 1 ? 50 : 0);
      let overtrickPoints = 0;
      if (delta > 0) {
        if (doubled === 0) {
          overtrickPoints = delta * ((strain === 0 || strain === 1) ? 20 : 30);
        } else if (doubled === 1) {
          overtrickPoints = delta * (vul ? 200 : 100);
        } else {
          overtrickPoints = delta * (vul ? 400 : 200);
        }
      }
      const declarerScore = trickPoints + gameBonus + slamBonus + insultBonus + overtrickPoints;
      const nsDelta = zeroSafe(declaringTeam === 0 ? declarerScore : -declarerScore);
      const ewDelta = zeroSafe(-nsDelta);
      return {
        passedOut: false,
        declaringTeam,
        made: true,
        delta,
        trickPoints,
        overtrickPoints,
        gameBonus,
        slamBonus,
        insultBonus,
        penalty: 0,
        declarerScore,
        defenderScore: 0,
        nsDelta,
        ewDelta,
        belowLine: trickPoints,
        aboveLine: overtrickPoints + slamBonus + insultBonus + (isRubber ? 0 : gameBonus)
      };
    }

    // Undertricks
    const under = -delta;
    let penalty = 0;
    if (doubled === 0) {
      penalty = under * (vul ? 100 : 50);
    } else {
      if (vul) {
        penalty = 200 + Math.max(0, under - 1) * 300;
      } else {
        if (under === 1) penalty = 100;
        else if (under === 2) penalty = 300;
        else if (under === 3) penalty = 500;
        else penalty = 500 + (under - 3) * 300;
      }
      if (doubled === 2) penalty *= 2;
    }
    const defTeam = 1 - declaringTeam;
    const nsDelta = zeroSafe(defTeam === 0 ? penalty : -penalty);
    const ewDelta = zeroSafe(-nsDelta);
    return {
      passedOut: false,
      declaringTeam,
      made: false,
      delta,
      trickPoints: 0,
      overtrickPoints: 0,
      gameBonus: 0,
      slamBonus: 0,
      insultBonus: 0,
      penalty,
      declarerScore: 0,
      defenderScore: penalty,
      nsDelta,
      ewDelta,
      belowLine: 0,
      aboveLine: penalty
    };
  }

  function applyRubberResult(rubberState, result) {
    const rs = {
      belowLine: (rubberState?.belowLine || [0, 0]).slice(),
      aboveLine: (rubberState?.aboveLine || [0, 0]).slice(),
      gamesWon: (rubberState?.gamesWon || [0, 0]).slice(),
      rubberOver: false,
      rubberWinner: -1,
      rubberBonus: 0
    };
    if (result.passedOut) return rs;
    if (result.made) {
      const t = result.declaringTeam;
      rs.belowLine[t] += result.belowLine;
      rs.aboveLine[t] += result.aboveLine;
      if (rs.belowLine[t] >= 100) {
        // Bank both teams' partial below-line scores above the line and award a game
        rs.aboveLine[0] += rs.belowLine[0];
        rs.aboveLine[1] += rs.belowLine[1];
        rs.belowLine[0] = 0;
        rs.belowLine[1] = 0;
        rs.gamesWon[t] += 1;
        if (rs.gamesWon[t] >= 2) {
          const opp = 1 - t;
          const bonus = rs.gamesWon[opp] === 0 ? 700 : 500;
          rs.aboveLine[t] += bonus;
          rs.rubberOver = true;
          rs.rubberWinner = t;
          rs.rubberBonus = bonus;
        }
      }
    } else {
      const defTeam = 1 - result.declaringTeam;
      rs.aboveLine[defTeam] += result.penalty;
    }
    return rs;
  }

  // ---- Deck shuffling (CSPRNG or seeded Mulberry32) ----
  function makeRng(seed) {
    if (seed == null) {
      return () => {
        if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.getRandomValues) {
          const buf = new Uint32Array(1);
          globalThis.crypto.getRandomValues(buf);
          return buf[0] / 4294967296;
        }
        return Math.random();
      };
    }
    let a = (seed >>> 0) || 1;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleDeck(rng) {
    const fn = rng || makeRng();
    const deck = [];
    for (let i = 0; i < 52; i++) deck.push(i);
    for (let i = 51; i > 0; i--) {
      const j = Math.floor(fn() * (i + 1));
      const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
    }
    return deck;
  }

  function dealHandsFromDeck(deck) {
    return [
      sortHandBridge(deck.slice(0, 13), -1),
      sortHandBridge(deck.slice(13, 26), -1),
      sortHandBridge(deck.slice(26, 39), -1),
      sortHandBridge(deck.slice(39, 52), -1)
    ];
  }

  // ---- Round State Construction ----
  function createRound(opts) {
    const o = opts || {};
    const rules = normalizeRules(o.rules);
    const boardNo = Math.max(1, (o.boardNo | 0) || 1);
    const rubberState = o.rubberState
      ? {
          belowLine: o.rubberState.belowLine.slice(),
          aboveLine: o.rubberState.aboveLine.slice(),
          gamesWon: o.rubberState.gamesWon.slice(),
          rubberOver: false,
          rubberWinner: -1,
          rubberBonus: 0
        }
      : { belowLine: [0, 0], aboveLine: [0, 0], gamesWon: [0, 0], rubberOver: false, rubberWinner: -1, rubberBonus: 0 };
    const bInfo = boardInfo(boardNo, rules.vulMode, rules.scoring === 'rubber' ? rubberState : null);
    const dealer = o.dealer != null ? (o.dealer & 3) : bInfo.dealer;
    const vul = o.vul || bInfo.vul;
    const deck = o.deck ? o.deck.slice() : shuffleDeck(o.rng);
    const initialHands = o.hands
      ? o.hands.map(h => sortHandBridge(h, -1))
      : dealHandsFromDeck(deck);
    const hands = initialHands.map(h => h.slice());
    const initialMatchScores = o.initialMatchScores ? [zeroSafe(o.initialMatchScores[0]), zeroSafe(o.initialMatchScores[1])] : [0, 0];

    const initRubber = {
      belowLine: rubberState.belowLine.slice(),
      aboveLine: rubberState.aboveLine.slice(),
      gamesWon: rubberState.gamesWon.slice()
    };

    const state = {
      rules,
      boardNo,
      dealer,
      vul,
      phase: rules.scoring === 'minibridge' ? 'minibridge_select' : 'auction',
      turnSeat: dealer,
      initialHands,
      hands,
      auction: [],
      contract: null,
      dummyRevealed: false,
      currentTrick: [],
      tricks: [], // [{ leader, plays:[{seat,card}], winner }]
      tricksWon: [0, 0], // [NS, EW]
      voidSuits: [[false, false, false, false], [false, false, false, false], [false, false, false, false], [false, false, false, false]],
      initialMatchScores,
      matchScores: initialMatchScores.slice(),
      initialRubberState: initRubber,
      rubberState,
      miniBridge: rules.scoring === 'minibridge' ? computeMiniBridgeInfo(initialHands, dealer) : null,
      result: null,
      seed: o.seed != null ? o.seed : null,
      puzzleId: o.puzzleId || null,
      puzzleTargetTricks: o.puzzleTargetTricks != null ? o.puzzleTargetTricks : null,
      totalTricks: initialHands[0].length,
      cryptoProof: o.cryptoProof || null,
      seq: 0,
      controllerEpoch: 0,
      processedReqIds: []
    };

    if (rules.scoring === 'minibridge') {
      state.turnSeat = state.miniBridge.declarer;
    }
    return state;
  }

  function cloneState(s) {
    const cloned = {
      rules: Object.assign({}, s.rules),
      boardNo: s.boardNo,
      dealer: s.dealer,
      vul: s.vul,
      phase: s.phase,
      turnSeat: s.turnSeat,
      initialHands: s.initialHands.map(h => h.slice()),
      hands: s.hands.map(h => h.slice()),
      auction: s.auction.map(a => Object.assign({}, a)),
      contract: s.contract ? Object.assign({}, s.contract) : null,
      dummyRevealed: s.dummyRevealed,
      currentTrick: s.currentTrick.map(p => Object.assign({}, p)),
      tricks: s.tricks.map(t => ({ leader: t.leader, plays: t.plays.map(p => Object.assign({}, p)), winner: t.winner })),
      tricksWon: s.tricksWon.slice(),
      voidSuits: s.voidSuits.map(v => v.slice()),
      initialMatchScores: s.initialMatchScores.slice(),
      matchScores: s.matchScores.slice(),
      initialRubberState: s.initialRubberState ? {
        belowLine: s.initialRubberState.belowLine.slice(),
        aboveLine: s.initialRubberState.aboveLine.slice(),
        gamesWon: s.initialRubberState.gamesWon.slice()
      } : null,
      rubberState: s.rubberState ? {
        belowLine: s.rubberState.belowLine.slice(),
        aboveLine: s.rubberState.aboveLine.slice(),
        gamesWon: s.rubberState.gamesWon.slice(),
        rubberOver: Boolean(s.rubberState.rubberOver),
        rubberWinner: s.rubberState.rubberWinner,
        rubberBonus: s.rubberState.rubberBonus || 0
      } : null,
      miniBridge: s.miniBridge ? Object.assign({}, s.miniBridge, {
        hcps: s.miniBridge.hcps.slice(),
        fitCounts: s.miniBridge.fitCounts.slice()
      }) : null,
      result: s.result ? Object.assign({}, s.result) : null,
      seed: s.seed,
      puzzleId: s.puzzleId,
      puzzleTargetTricks: s.puzzleTargetTricks,
      totalTricks: s.totalTricks,
      cryptoProof: s.cryptoProof ? JSON.parse(JSON.stringify(s.cryptoProof)) : null,
      seq: s.seq || 0,
      controllerEpoch: s.controllerEpoch || 0,
      processedReqIds: Array.isArray(s.processedReqIds) ? s.processedReqIds.slice() : []
    };
    if (s.priorPlayedCards) cloned.priorPlayedCards = s.priorPlayedCards.slice();
    return cloned;
  }

  function applyBid(state, seat, callCode, note) {
    if (state.phase !== 'auction') throw new Error('Not in auction phase');
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new Error('Invalid seat for bid');
    if (seat !== state.turnSeat) throw new Error('Wrong turn seat for bid');
    const c = parseCall(callCode);
    if (!c || !isCallLegal(state.auction, seat, c.code)) throw new Error('Illegal call: ' + callCode);

    state.auction.push({ seat, call: c.code, note: note || null });
    const info = analyzeAuction(state.auction, state.dealer);
    if (info.complete) {
      state.contract = info.contract;
      if (info.passedOut) {
        state.phase = 'done';
        state.result = scoreContract(state.contract, 0, false, state.rules.scoring);
      } else {
        state.phase = 'play';
        state.turnSeat = info.contract.leader;
        state.dummyRevealed = false;
        // Re-sort declarer/dummy hands with trump on left
        const tSuit = info.contract.trumpSuit;
        for (let s = 0; s < 4; s++) state.hands[s] = sortHandBridge(state.hands[s], tSuit);
      }
    } else {
      state.turnSeat = info.turnSeat;
    }
    state.seq = (state.seq || 0) + 1;
    return state;
  }

  function applyMiniBridgeContract(state, level, strain) {
    if (state.phase !== 'minibridge_select') throw new Error('Not in mini-bridge selection phase');
    if (typeof level === 'boolean' || level === null || level === '' ||
        typeof strain === 'boolean' || strain === null || strain === '') {
      throw new Error('Invalid mini-bridge contract');
    }
    const lvl = Number(level);
    const st = Number(strain);
    if (!Number.isInteger(lvl) || lvl < 1 || lvl > 7 || !Number.isInteger(st) || st < 0 || st > 4) {
      throw new Error('Invalid mini-bridge contract');
    }
    const mb = state.miniBridge;
    state.contract = {
      passedOut: false,
      level: lvl,
      strain: st,
      trumpSuit: st === 4 ? -1 : st,
      doubled: 0,
      doubledBy: -1,
      redoubledBy: -1,
      declarer: mb.declarer,
      dummy: mb.dummy,
      leader: nextSeat(mb.declarer),
      declaringTeam: mb.declaringTeam
    };
    state.auction = [{ seat: mb.declarer, call: makeBidCode(lvl, st), note: 'Mini-Bridge' }];
    state.phase = 'play';
    state.turnSeat = state.contract.leader;
    state.dummyRevealed = false;
    for (let s = 0; s < 4; s++) state.hands[s] = sortHandBridge(state.hands[s], state.contract.trumpSuit);
    state.seq = (state.seq || 0) + 1;
    return state;
  }

  function applyPlayCard(state, seat, cardId) {
    if (state.phase !== 'play') throw new Error('Not in play phase');
    if (!Number.isInteger(seat) || seat < 0 || seat > 3) throw new Error('Invalid seat for play');
    if (seat !== state.turnSeat) throw new Error('Wrong turn seat for play');
    if (!Number.isInteger(cardId)) throw new Error('Invalid card id: ' + cardId);
    const hand = state.hands[seat];
    const idx = hand.indexOf(cardId);
    if (idx === -1) throw new Error('Card not in hand: ' + cardId);
    const legal = legalCardsForPlay(hand, state.currentTrick);
    if (!legal.includes(cardId)) throw new Error('Illegal play (must follow suit): ' + cardId);

    // Detect void when failing to follow lead suit
    if (state.currentTrick.length > 0) {
      const leadSuit = suitOf(state.currentTrick[0].card);
      if (suitOf(cardId) !== leadSuit) {
        state.voidSuits[seat][leadSuit] = true;
      }
    }

    hand.splice(idx, 1);
    state.currentTrick.push({ seat, card: cardId });

    // Opening lead reveals dummy immediately!
    if (!state.dummyRevealed && state.tricks.length === 0 && state.currentTrick.length === 1) {
      state.dummyRevealed = true;
    }

    if (state.currentTrick.length === 4) {
      const winner = trickWinner(state.currentTrick, state.contract.trumpSuit);
      const leader = state.currentTrick[0].seat;
      state.tricks.push({ leader, plays: state.currentTrick.slice(), winner });
      state.tricksWon[teamOf(winner)] += 1;
      state.currentTrick = [];
      state.turnSeat = winner;

      if (state.tricks.length >= state.totalTricks) {
        state.phase = 'done';
        const decTeam = state.contract.declaringTeam;
        const vul = isTeamVul(state.vul, decTeam);
        const res = scoreContract(state.contract, state.tricksWon[decTeam], vul, state.rules.scoring);
        state.result = res;
        state.matchScores = [
          zeroSafe(state.initialMatchScores[0] + res.nsDelta),
          zeroSafe(state.initialMatchScores[1] + res.ewDelta)
        ];
        if (state.rules.scoring === 'rubber') {
          state.rubberState = applyRubberResult(state.rubberState, res);
          if (state.rubberState.rubberOver) {
            const bt = state.rubberState.rubberWinner;
            state.matchScores[bt] = zeroSafe(state.matchScores[bt] + state.rubberState.rubberBonus);
            state.matchScores[1 - bt] = zeroSafe(state.matchScores[1 - bt] - state.rubberState.rubberBonus);
          }
        }
      }
    } else {
      state.turnSeat = nextSeat(seat);
    }
    state.seq = (state.seq || 0) + 1;
    return state;
  }

  function recordReqId(state, reqId) {
    if (!reqId || typeof reqId !== 'string') return;
    if (!Array.isArray(state.processedReqIds)) state.processedReqIds = [];
    state.processedReqIds.push(reqId);
    if (state.processedReqIds.length > 500) state.processedReqIds.splice(0, state.processedReqIds.length - 500);
  }

  // Authoritative state action entry point:
  // Checks reqId idempotency, stale seq, and stale controllerEpoch BEFORE terminal phase checks.
  function applyAction(state, action) {
    if (!action || typeof action !== 'object') throw new Error('Invalid action');
    if (action.reqId && Array.isArray(state.processedReqIds) && state.processedReqIds.includes(action.reqId)) {
      return state;
    }
    if (typeof action.seq === 'number' && Number.isFinite(action.seq) && action.seq < (state.seq || 0)) {
      return state;
    }
    if (typeof action.controllerEpoch === 'number' && Number.isFinite(action.controllerEpoch) &&
        action.controllerEpoch < (state.controllerEpoch || 0)) {
      return state;
    }
    if (action.type === 'reconnect_takeover') {
      state.controllerEpoch = (state.controllerEpoch || 0) + 1;
      state.seq = (state.seq || 0) + 1;
      recordReqId(state, action.reqId);
      return state;
    }
    if (action.type === 'bid') {
      applyBid(state, action.seat, action.call, action.note);
      recordReqId(state, action.reqId);
      return state;
    }
    if (action.type === 'play') {
      applyPlayCard(state, action.seat, action.card);
      recordReqId(state, action.reqId);
      return state;
    }
    if (action.type === 'minibridge') {
      applyMiniBridgeContract(state, action.level, action.strain);
      recordReqId(state, action.reqId);
      return state;
    }
    throw new Error('Unknown action type: ' + action.type);
  }

  // Strictly isolated view for AI, Evaluator, and Spectators (NO peeking at unrevealed hands!)
  function buildVisibleState(state, viewerSeat, opts) {
    const o = opts || {};
    const isSpectator = viewerSeat == null || viewerSeat < 0 || viewerSeat > 3;
    const showAll = state.phase === 'done' && Boolean(o.showdown);
    const dummySeat = state.contract && !state.contract.passedOut ? state.contract.dummy : -1;
    const canSeeDummy = dummySeat >= 0 && (state.dummyRevealed || showAll || viewerSeat === dummySeat);

    const playedCards = [];
    for (let i = 0; i < state.tricks.length; i++) {
      const tr = state.tricks[i];
      for (let j = 0; j < tr.plays.length; j++) playedCards.push(tr.plays[j].card);
    }
    for (let j = 0; j < state.currentTrick.length; j++) playedCards.push(state.currentTrick[j].card);

    return {
      rules: Object.assign({}, state.rules),
      boardNo: state.boardNo,
      dealer: state.dealer,
      vul: state.vul,
      phase: state.phase,
      turnSeat: state.turnSeat,
      viewerSeat: isSpectator ? -1 : viewerSeat,
      myHand: isSpectator ? [] : state.hands[viewerSeat].slice(),
      dummySeat,
      dummyRevealed: state.dummyRevealed,
      dummyHand: canSeeDummy ? state.hands[dummySeat].slice() : null,
      handCounts: state.hands.map(h => h.length),
      auction: state.auction.map(a => ({ seat: a.seat, call: a.call })),
      contract: state.contract ? Object.assign({}, state.contract) : null,
      currentTrick: state.currentTrick.map(p => ({ seat: p.seat, card: p.card })),
      tricks: state.tricks.map(t => ({ leader: t.leader, winner: t.winner, plays: t.plays.map(p => ({ seat: p.seat, card: p.card })) })),
      tricksWon: state.tricksWon.slice(),
      voidSuits: state.voidSuits.map(v => v.slice()),
      playedCards: (state.priorPlayedCards ? state.priorPlayedCards.concat(playedCards) : playedCards),
      totalTricks: state.totalTricks,
      showdownHands: showAll ? state.hands.map(h => h.slice()) : null,
      // Keep declarer aware of who controls dummy
      controlsDummy: !isSpectator && state.contract && !state.contract.passedOut && state.contract.declarer === viewerSeat && state.dummyRevealed
    };
  }

  // Strictly sanitized snapshot for P2P peers / spectators (zero unrevealed hand, seed, or proof leaks)
  function sanitizeStateForPlayer(state, viewerSeat, opts) {
    const o = opts || {};
    const isSpectator = !Number.isInteger(viewerSeat) || viewerSeat < 0 || viewerSeat > 3;
    const showAll = state.phase === 'done' && Boolean(o.showdown);
    const vs = buildVisibleState(state, isSpectator ? -1 : viewerSeat, o);
    const dummySeat = vs.dummySeat;
    const canSeeDummy = dummySeat >= 0 && (state.dummyRevealed || showAll || viewerSeat === dummySeat);
    const maskedHands = [0, 1, 2, 3].map(s => {
      if (showAll) return state.hands[s].slice();
      if (!isSpectator && s === viewerSeat) return state.hands[s].slice();
      if (canSeeDummy && s === dummySeat) return state.hands[s].slice();
      return [];
    });
    return Object.assign({}, vs, {
      hands: maskedHands,
      initialHands: showAll ? state.initialHands.map(h => h.slice()) : [[], [], [], []],
      initialMatchScores: state.initialMatchScores.slice(),
      matchScores: state.matchScores.slice(),
      rubberState: state.rubberState ? {
        belowLine: state.rubberState.belowLine.slice(),
        aboveLine: state.rubberState.aboveLine.slice(),
        gamesWon: state.rubberState.gamesWon.slice(),
        rubberOver: Boolean(state.rubberState.rubberOver),
        rubberWinner: state.rubberState.rubberWinner,
        rubberBonus: state.rubberState.rubberBonus || 0
      } : null,
      miniBridge: state.miniBridge ? Object.assign({}, state.miniBridge, {
        hcps: state.miniBridge.hcps.slice(),
        fitCounts: state.miniBridge.fitCounts.slice()
      }) : null,
      result: state.phase === 'done' && state.result ? Object.assign({}, state.result) : null,
      seed: null,
      cryptoProof: null,
      puzzleId: state.puzzleId || null,
      puzzleTargetTricks: state.puzzleTargetTricks != null ? state.puzzleTargetTricks : null,
      seq: state.seq || 0,
      controllerEpoch: state.controllerEpoch || 0
    });
  }

  // ---- Mental Poker SRA Dummy Key Reveal Helpers ----
  function releaseDummyKeyBundle(participant, dummySlots) {
    if (!participant || !Array.isArray(dummySlots)) throw new Error('Invalid dummy reveal arguments');
    const keys = {};
    for (const slot of dummySlots) {
      if (!participant.cardKeys[slot]) throw new Error('Missing dummy slot key ' + slot);
      keys[slot] = participant.cardKeys[slot].d;
    }
    return { from: participant.playerId, slots: dummySlots.slice(), keys };
  }

  function unsealDummyHand(MP, relockedDeck, dummySlots, keyBundlesByPlayer, lookup) {
    const hand = [];
    for (const slot of dummySlots) {
      const dList = keyBundlesByPlayer.map(b => {
        const k = b.keys[slot];
        if (!k) throw new Error('Missing peer key for dummy slot ' + slot);
        return k;
      });
      hand.push(MP.unsealSlotCard(relockedDeck, slot, dList, lookup));
    }
    return hand;
  }

  // ---- BRIDGE-RECORD v1 Serialization & Replay Parser ----
  function serializeRecord(state) {
    const lines = ['BRIDGE-RECORD v1'];
    lines.push(`VARIANT scoring=${state.rules.scoring} vulMode=${state.rules.vulMode} board=${state.boardNo} dealer=${SEAT_LETTERS[state.dealer]} vul=${state.vul}`);
    lines.push(`INIT_SCORES ${state.initialMatchScores[0]} ${state.initialMatchScores[1]}`);
    if (state.rules.scoring === 'rubber' && state.initialRubberState) {
      const rs = state.initialRubberState;
      lines.push(`RUBBER below=${rs.belowLine[0]},${rs.belowLine[1]} above=${rs.aboveLine[0]},${rs.aboveLine[1]} games=${rs.gamesWon[0]},${rs.gamesWon[1]}`);
    }
    if (state.puzzleId) lines.push(`PUZZLE ${state.puzzleId}`);
    if (state.seed != null) lines.push(`SEED ${state.seed}`);
    for (let s = 0; s < 4; s++) {
      lines.push(`HAND ${SEAT_LETTERS[s]} ${state.initialHands[s].map(PC.cardCode).join(' ')}`);
    }
    if (state.auction.length) {
      lines.push('AUCTION ' + state.auction.map(a => `${SEAT_LETTERS[a.seat]}:${a.call}`).join(' '));
    }
    for (let i = 0; i < state.tricks.length; i++) {
      const tr = state.tricks[i];
      lines.push(`TRICK ${i + 1} ${tr.plays.map(p => `${SEAT_LETTERS[p.seat]}:${PC.cardCode(p.card)}`).join(' ')} W=${SEAT_LETTERS[tr.winner]}`);
    }
    if (state.currentTrick.length) {
      lines.push('CURRENT ' + state.currentTrick.map(p => `${SEAT_LETTERS[p.seat]}:${PC.cardCode(p.card)}`).join(' '));
    }
    return lines.join('\n');
  }

  function parseRecord(text) {
    if (typeof text !== 'string') throw new Error('Invalid record text');
    const lines = text.replaceAll('\r\n', '\n').split('\n').map(l => l.trim()).filter(Boolean);
    if (lines[0] !== 'BRIDGE-RECORD v1') throw new Error('Missing BRIDGE-RECORD v1 header');

    let rules = Object.assign({}, DEFAULT_RULES);
    let boardNo = 1;
    let dealer = 0;
    let vul = 'none';
    let initialMatchScores = [0, 0];
    let rubberState = null;
    let puzzleId = null;
    let seed = null;
    const initialHands = [null, null, null, null];
    const auctionRaw = [];
    const trickPlays = [];

    for (let i = 1; i < lines.length; i++) {
      const parts = lines[i].split(/\s+/);
      const tag = parts[0];
      if (tag === 'VARIANT') {
        const map = {};
        for (let k = 1; k < parts.length; k++) {
          const [key, val] = parts[k].split('=');
          map[key] = val;
        }
        rules = normalizeRules({ scoring: map.scoring, vulMode: map.vulMode });
        if (map.board) boardNo = Math.max(1, Number(map.board) || 1);
        if (map.dealer && SEAT_LETTERS.includes(map.dealer)) dealer = SEAT_LETTERS.indexOf(map.dealer);
        if (map.vul && ['none', 'ns', 'ew', 'both'].includes(map.vul)) vul = map.vul;
      } else if (tag === 'INIT_SCORES') {
        const s0 = Number(parts[1]), s1 = Number(parts[2]);
        initialMatchScores = [Number.isFinite(s0) ? Math.trunc(s0) : 0, Number.isFinite(s1) ? Math.trunc(s1) : 0];
      } else if (tag === 'RUBBER') {
        const map = {};
        for (let k = 1; k < parts.length; k++) {
          const [key, val] = parts[k].split('=');
          map[key] = (val || '0,0').split(',').map(v => {
            const n = Number(v);
            return Number.isFinite(n) ? Math.trunc(n) : 0;
          });
        }
        rubberState = { belowLine: map.below || [0, 0], aboveLine: map.above || [0, 0], gamesWon: map.games || [0, 0] };
      } else if (tag === 'PUZZLE') {
        puzzleId = parts[1] || null;
      } else if (tag === 'SEED') {
        seed = Number(parts[1]);
        if (!Number.isFinite(seed)) seed = null;
      } else if (tag === 'HAND') {
        const s = SEAT_LETTERS.indexOf(parts[1]);
        if (s < 0) throw new Error('Invalid hand seat: ' + parts[1]);
        const cards = parts.slice(2).map(PC.parseCard);
        if (cards.some(id => id < 0 || id > 51)) throw new Error('Invalid card in HAND ' + parts[1]);
        initialHands[s] = cards;
      } else if (tag === 'AUCTION') {
        for (let k = 1; k < parts.length; k++) {
          const [sl, call] = parts[k].split(':');
          const s = SEAT_LETTERS.indexOf(sl);
          if (s < 0 || !call) throw new Error('Invalid auction token: ' + parts[k]);
          auctionRaw.push({ seat: s, call });
        }
      } else if (tag === 'TRICK' || tag === 'CURRENT') {
        const start = tag === 'TRICK' ? 2 : 1;
        for (let k = start; k < parts.length; k++) {
          if (parts[k].startsWith('W=')) continue;
          const [sl, cc] = parts[k].split(':');
          const s = SEAT_LETTERS.indexOf(sl);
          const cid = PC.parseCard(cc);
          if (s < 0 || cid < 0 || cid > 51) throw new Error('Invalid play token: ' + parts[k]);
          trickPlays.push({ seat: s, card: cid });
        }
      }
    }

    if (initialHands.some(h => !h)) throw new Error('Incomplete hands in record');
    const seen = new Set();
    for (let s = 0; s < 4; s++) {
      if (initialHands[s].length !== initialHands[0].length) throw new Error('Unequal hand sizes');
      for (const c of initialHands[s]) {
        if (seen.has(c)) throw new Error('Duplicate card in record: ' + PC.cardCode(c));
        seen.add(c);
      }
    }

    const st = createRound({
      rules, boardNo, dealer, vul, hands: initialHands,
      initialMatchScores, rubberState, seed, puzzleId
    });

    if (rules.scoring === 'minibridge') {
      if (auctionRaw.length > 0) {
        const c = parseCall(auctionRaw[0].call);
        if (!c || c.type !== 'bid') throw new Error('Invalid mini-bridge contract');
        applyMiniBridgeContract(st, c.level, c.strain);
      }
    } else {
      for (const a of auctionRaw) applyBid(st, a.seat, a.call);
    }

    if (puzzleId && st.phase === 'play') {
      const pz = PUZZLES.find(x => x.id === puzzleId);
      if (pz && pz.type === 'play') {
        const inPlay = new Set(initialHands.flat());
        const prior = [];
        for (let id = 0; id < 52; id++) if (!inPlay.has(id)) prior.push(id);
        st.priorPlayedCards = prior;
        if (pz.firstLeadSeat != null && trickPlays.length === 0) st.turnSeat = pz.firstLeadSeat;
        if (pz.presetDummyRevealed) st.dummyRevealed = true;
        if (pz.knownVoids) st.voidSuits = pz.knownVoids.map(v => v.slice());
      }
    }

    for (const p of trickPlays) applyPlayCard(st, p.seat, p.card);
    return st;
  }

  // ---- 10 Classic Contract Bridge Puzzles ----
  function makeCards(listStr) {
    return listStr.trim().split(/\s+/).filter(Boolean).map(tok => {
      const norm = tok.replace(/^([CDHS])T$/i, '$110').replace(/^T([CDHS])$/i, '10$1');
      const id = PC.parseCard(norm);
      if (id < 0 || id > 51) throw new Error('Bad puzzle card token: ' + tok);
      return id;
    });
  }

  function fillRemainingFor52(known) {
    const used = new Set(known.flat());
    const rem = [];
    for (let id = 0; id < 52; id++) if (!used.has(id)) rem.push(id);
    const hands = known.map(h => h.slice());
    let ptr = 0;
    for (let s = 0; s < 4; s++) {
      while (hands[s].length < 13 && ptr < rem.length) hands[s].push(rem[ptr++]);
    }
    return hands;
  }

  const PUZZLES = [
    {
      id: 'p1-1nt-open',
      type: 'bidding',
      titleKey: 'pz1Title',
      goalKey: 'pz1Goal',
      dealer: 0,
      vul: 'none',
      expectedCall: '1N',
      hands: fillRemainingFor52([
        makeCards('SA S9 S7 S4 HA HQ H5 DK DJ D6 CQ C8 C4'), // 16 HCP (4+4+2+3+1+2), 4-3-3-3 -> 1NT!
        makeCards('SK SQ S5 S2 H8 H6 H3 DA DT D8 C9 C7 C3'),
        makeCards('SJ ST S6 H9 H4 H2 D9 D5 D3 CA C6 C5 C2'),
        []
      ]),
      auction: []
    },
    {
      id: 'p2-stayman',
      type: 'bidding',
      titleKey: 'pz2Title',
      goalKey: 'pz2Goal',
      dealer: 2,
      vul: 'none',
      expectedCall: '2C',
      hands: fillRemainingFor52([
        makeCards('SQ S8 S4 HK HJ H9 H5 DA D7 D4 CT C6 C2'), // 10 HCP, 4 Hearts -> Stayman 2C!
        makeCards('S9 S5 S3 H8 H4 H2 DK D9 D5 C9 C7 C4 C3'),
        makeCards('SA SK ST S7 HA HQ H6 DQ DT D2 CK CJ C5'), // Partner opened 1NT
        []
      ]),
      auction: [
        { seat: 2, call: '1N' },
        { seat: 3, call: 'P' }
      ]
    },
    {
      id: 'p3-jacoby-s',
      type: 'bidding',
      titleKey: 'pz3Title',
      goalKey: 'pz3Goal',
      dealer: 2,
      vul: 'ns',
      expectedCall: '2H',
      hands: fillRemainingFor52([
        makeCards('SQ ST S8 S5 S2 H9 H4 DJ D6 D3 C8 C6 C2'), // 5 Spades -> 2H Jacoby Transfer!
        makeCards('S7 S4 H8 H7 H3 D9 D8 D4 CA C9 C5 C4 C3'),
        makeCards('SA SK S6 HA HK H5 DA DK D2 CQ CJ CT C7'), // Partner opened 1NT
        []
      ]),
      auction: [
        { seat: 2, call: '1N' },
        { seat: 3, call: 'P' }
      ]
    },
    {
      id: 'p4-blackwood',
      type: 'bidding',
      titleKey: 'pz4Title',
      goalKey: 'pz4Goal',
      dealer: 0,
      vul: 'both',
      expectedCall: '4N',
      hands: fillRemainingFor52([
        makeCards('SA S4 HA HK HQ HJ H6 DA DK D5 CA CK C4'), // 21 HCP, Heart fit -> 4NT Blackwood!
        makeCards('SQ S9 S5 S2 H7 H2 D9 D8 D4 CQ C9 C6 C2'),
        makeCards('SK S8 S6 H9 H5 H4 H3 DQ DJ D7 C8 C7 C3'),
        []
      ]),
      auction: [
        { seat: 0, call: '1H' }, { seat: 1, call: 'P' },
        { seat: 2, call: '3H' }, { seat: 3, call: 'P' }
      ]
    },
    {
      id: 'p5-finesse-hq',
      type: 'play',
      titleKey: 'pz5Title',
      goalKey: 'pz5Goal',
      dealer: 0,
      vul: 'none',
      contract: { level: 3, strain: 4, doubled: 0, declarer: 0 }, // 3NT endgame: finesse West's HK!
      targetTricks: 3,
      expectedCard: PC.parseCard('H3'),
      acceptedCards: [PC.parseCard('H3'), PC.parseCard('H2')],
      hands: [
        makeCards('H3 H2 C3 C2'),      // S leads low H toward dummy's HA HQ
        makeCards('HK H6 D8 D7'),      // W holds HK!
        makeCards('HA HQ S5 S4'),      // N dummy
        makeCards('H9 H7 CK CQ')       // E stops clubs!
      ],
      firstLeadSeat: 0,
      presetDummyRevealed: true
    },
    {
      id: 'p6-draw-trumps',
      type: 'play',
      titleKey: 'pz6Title',
      goalKey: 'pz6Goal',
      dealer: 0,
      vul: 'none',
      contract: { level: 4, strain: 3, doubled: 0, declarer: 0 }, // 4S: draw enemy trumps before cashing CA/CK!
      targetTricks: 4,
      expectedCard: PC.parseCard('SA'),
      acceptedCards: [PC.parseCard('SA'), PC.parseCard('SK')],
      hands: [
        makeCards('SA SK CA CK'),      // S
        makeCards('ST S9 H8 H7'),      // W has 2 trumps! (and void in C -> would ruff CA/CK!)
        makeCards('S5 S4 D4 D3'),      // N dummy
        makeCards('H9 H6 C6 C5')       // E
      ],
      firstLeadSeat: 0,
      presetDummyRevealed: true
    },
    {
      id: 'p7-ruff-short',
      type: 'play',
      titleKey: 'pz7Title',
      goalKey: 'pz7Goal',
      dealer: 0,
      vul: 'none',
      contract: { level: 4, strain: 3, doubled: 0, declarer: 0 }, // 4S: MUST ruff losing H5/H4 in dummy BEFORE drawing trumps!
      targetTricks: 4,
      expectedCard: PC.parseCard('H5'),
      acceptedCards: [PC.parseCard('H5'), PC.parseCard('H4')],
      hands: [
        makeCards('SA SK H5 H4'),      // S has two losing hearts; drawing trumps leaves a losing heart!
        makeCards('S9 H9 H8 H7'),      // W holds hearts + S9
        makeCards('S5 S4 DA DK'),      // N dummy void in hearts -> ruff H5!
        makeCards('S8 HQ HJ HT')       // E holds hearts + S8
      ],
      firstLeadSeat: 0,
      presetDummyRevealed: true
    },
    {
      id: 'p8-hold-up',
      type: 'play',
      titleKey: 'pz8Title',
      goalKey: 'pz8Goal',
      dealer: 0,
      vul: 'none',
      contract: { level: 3, strain: 4, doubled: 0, declarer: 0 }, // 3NT: hold up HA on trick 1 to exhaust East's heart link!
      targetTricks: 2,
      expectedCard: PC.parseCard('H3'),
      acceptedCards: [PC.parseCard('H3')],
      hands: [
        makeCards('HA H3 DK DQ'),      // S MUST hold up HA on trick 1 so East's 2nd heart drops!
        makeCards('HQ HJ H8 H4'),      // W led HQ, holds only hearts waiting for East's return
        makeCards('H6 H5 DJ D3'),      // N dummy played H5
        makeCards('H9 H7 DA D2')       // E holds 2 hearts (H9 played, H7 left) + DA D2!
      ],
      openingTrick: [
        { seat: 1, card: PC.parseCard('HQ') },
        { seat: 2, card: PC.parseCard('H5') },
        { seat: 3, card: PC.parseCard('H9') }
      ],
      firstLeadSeat: 1,
      presetDummyRevealed: true
    },
    {
      id: 'p9-endplay-throwin',
      type: 'play',
      titleKey: 'pz9Title',
      goalKey: 'pz9Goal',
      dealer: 0,
      vul: 'none',
      contract: { level: 3, strain: 4, doubled: 0, declarer: 0 }, // 3NT: throw West in with H2 so West must lead from SK into SA-SQ!
      targetTricks: 2,
      expectedCard: PC.parseCard('H2'),
      acceptedCards: [PC.parseCard('H2')],
      hands: [
        makeCards('SA SQ H2'),         // S must throw West in with H2 (never lead SA!)
        makeCards('SK SJ HA'),         // W must win HA then exit S into SA-SQ!
        makeCards('S4 S3 H4'),         // N dummy
        makeCards('D9 D8 D7')          // E (known void in S, H, C; W known void in D, C)
      ],
      knownVoids: [
        [false, false, false, false],
        [true,  true,  false, false],  // West showed out of C, D
        [false, false, false, false],
        [true,  false, true,  true ]   // East showed out of C, H, S
      ],
      firstLeadSeat: 0,
      presetDummyRevealed: true
    },
    {
      id: 'p10-third-hand-high',
      type: 'play',
      titleKey: 'pz10Title',
      goalKey: 'pz10Goal',
      dealer: 2,
      vul: 'none',
      contract: { level: 3, strain: 4, doubled: 0, declarer: 1 }, // Defend 3NT! Third-hand high CA wins!
      targetTricks: 3,
      expectedCard: PC.parseCard('CA'),
      acceptedCards: [PC.parseCard('CA')],
      hands: [
        makeCards('CA C9 H5 H4'),      // S (Defender) plays 3rd
        makeCards('CK C3 S9 S8'),      // W (Declarer)
        makeCards('CQ C4 D8 D7'),      // N (Partner) led C4
        makeCards('C6 C5 D4 D3')       // E (Dummy) played C6
      ],
      openingTrick: [
        { seat: 2, card: PC.parseCard('C4') },
        { seat: 3, card: PC.parseCard('C6') }
      ],
      firstLeadSeat: 2,
      presetDummyRevealed: true
    }
  ];

  function loadPuzzleState(puzzleId) {
    const p = PUZZLES.find(x => x.id === puzzleId);
    if (!p) throw new Error('Unknown puzzle: ' + puzzleId);
    const st = createRound({
      rules: { scoring: 'duplicate', vulMode: p.vul },
      boardNo: 1,
      dealer: p.dealer,
      vul: p.vul,
      hands: p.hands,
      puzzleId: p.id,
      puzzleTargetTricks: p.targetTricks != null ? p.targetTricks : null
    });
    if (p.type === 'bidding') {
      for (const a of (p.auction || [])) applyBid(st, a.seat, a.call);
    } else {
      // Mark all cards NOT in the 4-trick endgame as prior public played cards
      // so CRN belief sampling reasons strictly over the remaining unseen pool.
      const inPlay = new Set(p.hands.flat());
      const prior = [];
      for (let id = 0; id < 52; id++) if (!inPlay.has(id)) prior.push(id);
      st.priorPlayedCards = prior;
      st.phase = 'play';
      st.contract = {
        passedOut: false,
        level: p.contract.level,
        strain: p.contract.strain,
        trumpSuit: p.contract.strain === 4 ? -1 : p.contract.strain,
        doubled: p.contract.doubled || 0,
        doubledBy: -1,
        redoubledBy: -1,
        declarer: p.contract.declarer,
        dummy: partnerOf(p.contract.declarer),
        leader: p.firstLeadSeat != null ? p.firstLeadSeat : nextSeat(p.contract.declarer),
        declaringTeam: teamOf(p.contract.declarer)
      };
      st.auction = [
        { seat: st.contract.declarer, call: makeBidCode(p.contract.level, p.contract.strain), note: 'Puzzle' },
        { seat: nextSeat(st.contract.declarer), call: 'P' },
        { seat: partnerOf(st.contract.declarer), call: 'P' },
        { seat: (st.contract.declarer + 3) & 3, call: 'P' }
      ];
      st.turnSeat = st.contract.leader;
      st.dummyRevealed = Boolean(p.presetDummyRevealed);
      for (let s = 0; s < 4; s++) st.hands[s] = sortHandBridge(st.hands[s], st.contract.trumpSuit);
      if (p.knownVoids) {
        st.voidSuits = p.knownVoids.map(v => v.slice());
      }
      if (p.openingTrick) {
        for (const play of p.openingTrick) {
          applyPlayCard(st, play.seat, play.card);
        }
      }
    }
    return { puzzle: p, state: st };
  }

  const api = {
    STRAINS,
    STRAIN_SYMBOLS,
    SEAT_LETTERS,
    BOARD_ROTATION,
    ALL_BIDS,
    DEFAULT_RULES,
    RULE_PRESETS,
    PUZZLES,
    normalizeRules,
    zeroSafe,
    teamOf,
    partnerOf,
    nextSeat,
    cardRank,
    suitOf,
    sortHandBridge,
    handSuitCounts,
    handBySuit,
    calcHCP,
    calcLengthPoints,
    calcSupportPoints,
    isBalanced,
    shapeString,
    countAces,
    countStoppers,
    parseCall,
    makeBidCode,
    formatCall,
    formatContract,
    bidIndex,
    boardInfo,
    isTeamVul,
    analyzeAuction,
    isCallLegal,
    legalCalls,
    computeMiniBridgeInfo,
    legalCardsForPlay,
    trickWinner,
    scoreContract,
    applyRubberResult,
    makeRng,
    shuffleDeck,
    dealHandsFromDeck,
    createRound,
    cloneState,
    applyBid,
    applyMiniBridgeContract,
    applyPlayCard,
    applyAction,
    buildVisibleState,
    sanitizeStateForPlayer,
    releaseDummyKeyBundle,
    unsealDummyHand,
    serializeRecord,
    parseRecord,
    loadPuzzleState
  };

  root.BridgeCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
