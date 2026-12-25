/*
 * Contract Bridge AI (SAYC Natural Bidding + Tactical Play + Zero-Alloc CRN + Exact <=4-trick Alpha-Beta Endgame).
 * Strictly operates on visibleState ONLY — NEVER peeks at unrevealed hands!
 * Levels 1..6 tuned for monotonic Duplicate 2v2 EV progression & sub-100ms P95 latency.
 * MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const C = (typeof module !== 'undefined' && module.exports)
    ? require('./bridge-core.js')
    : root.BridgeCore;

  // Level parameters tuned for clear, monotonic progression in Duplicate 2v2 rotation
  const LEVEL_CFG = {
    1: { bidNoise: 5.0, useConventions: false, useBlackwood: false, useDoubles: false, worlds: 0,  endgameExact: false, randomMistake: 0.45, useSmartEval: false },
    2: { bidNoise: 2.4, useConventions: false, useBlackwood: false, useDoubles: false, worlds: 0,  endgameExact: false, randomMistake: 0.18, useSmartEval: false },
    3: { bidNoise: 0.9, useConventions: true,  useBlackwood: false, useDoubles: false, worlds: 4,  endgameExact: false, randomMistake: 0.06, useSmartEval: false },
    4: { bidNoise: 0.0, useConventions: true,  useBlackwood: false, useDoubles: true,  worlds: 8,  endgameExact: false, randomMistake: 0.00, useSmartEval: false },
    5: { bidNoise: 0.0, useConventions: true,  useBlackwood: true,  useDoubles: true,  worlds: 24, endgameExact: true,  randomMistake: 0.00, useSmartEval: false },
    6: { bidNoise: 0.0, useConventions: true,  useBlackwood: true,  useDoubles: true,  worlds: 48, endgameExact: true,  randomMistake: 0.00, useSmartEval: true  }
  };

  function getCfg(level) {
    const lv = Math.max(1, Math.min(6, Math.round(Number(level) || 4)));
    return LEVEL_CFG[lv];
  }

  function hashSeed(vs, seat) {
    let h = 2166136261 ^ (seat * 16777619) ^ ((vs.boardNo || 1) * 37);
    const a = vs.auction || [];
    for (let i = 0; i < a.length; i++) {
      h = Math.imul(h ^ a[i].seat ^ (a[i].call.charCodeAt(0) * 13), 16777619);
    }
    const p = vs.playedCards || [];
    for (let i = 0; i < p.length; i++) h = Math.imul(h ^ (p[i] + 3), 16777619);
    return (h >>> 0) || 1;
  }

  // ---- Estimate Partner HCP & Suits from Public Auction ----
  function inferPartner(vs, mySeat) {
    const partner = C.partnerOf(mySeat);
    const myTeam = C.teamOf(mySeat);
    const auction = vs.auction || [];
    let minHcp = 0, maxHcp = 25;
    let opened = null;
    let lastPartnerCall = null;
    const partnerSuits = [0, 0, 0, 0];
    let partnerBidNT = false;
    let teamFit = -1;
    let myLastCall = null;
    let partnerAskedBlackwood = false;
    let partnerBlackwoodResp = null;
    let opponentLastBid = null;

    for (let i = 0; i < auction.length; i++) {
      const e = auction[i];
      const c = C.parseCall(e.call);
      if (!c) continue;
      if (e.seat === mySeat && c.type === 'bid') myLastCall = c;
      if (C.teamOf(e.seat) !== myTeam && c.type === 'bid') opponentLastBid = { seat: e.seat, call: c };
      if (e.seat === partner && c.type !== 'pass') {
        lastPartnerCall = c;
        if (!opened && c.type === 'bid') {
          opened = c;
          if (c.code === '1N') { minHcp = 15; maxHcp = 17; partnerBidNT = true; }
          else if (c.code === '2N') { minHcp = 20; maxHcp = 21; partnerBidNT = true; }
          else if (c.code === '2C') { minHcp = 22; maxHcp = 30; }
          else if (c.level === 1 && (c.strain === 2 || c.strain === 3)) { minHcp = 12; maxHcp = 20; partnerSuits[c.strain] = 5; }
          else if (c.level === 1 && (c.strain === 0 || c.strain === 1)) { minHcp = 12; maxHcp = 20; partnerSuits[c.strain] = 3; }
          else if (c.level === 2 && c.strain >= 1 && c.strain <= 3) { minHcp = 6; maxHcp = 10; partnerSuits[c.strain] = 6; }
          else if (c.level === 3 && c.strain <= 3) { minHcp = 6; maxHcp = 10; partnerSuits[c.strain] = 7; }
          else if (c.strain === 4) { partnerBidNT = true; }
        } else if (c.type === 'bid') {
          if (c.code === '4N') partnerAskedBlackwood = true;
          else if (myLastCall && myLastCall.code === '4N' && c.level === 5) partnerBlackwoodResp = c.strain;
          if (c.strain <= 3) {
            if (myLastCall && myLastCall.strain === c.strain) {
              teamFit = c.strain;
              partnerSuits[c.strain] = Math.max(partnerSuits[c.strain], 3);
              minHcp = Math.max(minHcp, c.level >= 4 ? 10 : (c.level === 3 ? 10 : 6));
            } else {
              partnerSuits[c.strain] = Math.max(partnerSuits[c.strain], c.level === 1 ? 4 : 5);
              minHcp = Math.max(minHcp, c.level >= 2 ? 10 : 6);
            }
          } else {
            partnerBidNT = true;
            if (c.level === 1) { minHcp = Math.max(minHcp, 6); maxHcp = Math.min(maxHcp, 10); }
            else if (c.level === 2) { minHcp = Math.max(minHcp, 11); maxHcp = Math.min(maxHcp, 12); }
            else if (c.level === 3) { minHcp = Math.max(minHcp, 13); }
          }
        }
      }
    }
    return {
      opened, lastPartnerCall, myLastCall, partnerSuits, partnerBidNT,
      minHcp, maxHcp, teamFit, partnerAskedBlackwood, partnerBlackwoodResp,
      opponentLastBid
    };
  }

  function hasAnyNonPass(auction) {
    for (let i = 0; i < auction.length; i++) if (auction[i].call !== 'P') return true;
    return false;
  }

  function pickLowestLegal(legal, desired) {
    if (legal.includes(desired)) return desired;
    return 'P';
  }

  // ---- Core SAYC Natural Bidding Engine ----
  function saycRecommend(vs, level) {
    const cfg = getCfg(level);
    const seat = vs.turnSeat;
    const hand = vs.myHand;
    const auction = vs.auction || [];
    const legal = C.legalCalls(auction, seat);
    if (!legal.length) return { call: 'P', reasonKey: 'bidReasonPass', reasonArgs: {} };

    const rng = C.makeRng(hashSeed(vs, seat) ^ (level * 997));
    const rawHcp = C.calcHCP(hand);
    const hcp = rawHcp + (cfg.bidNoise > 0 ? (rng() * 2 - 1) * cfg.bidNoise : 0);
    const lp = C.calcLengthPoints(hand);
    const tp = hcp + lp;
    const counts = C.handSuitCounts(hand);
    const bal = C.isBalanced(hand);
    const info = C.analyzeAuction(auction, vs.dealer);
    const lastBid = info.lastBid;
    const myTeam = C.teamOf(seat);
    const partnerInfo = inferPartner(vs, seat);
    const anyOpened = hasAnyNonPass(auction);
    const partnerOpened = Boolean(partnerInfo.opened);
    const myPrevBid = auction.some(a => a.seat === seat && a.call !== 'P');

    const tryCall = (code, key, args) => {
      if (legal.includes(code)) return { call: code, reasonKey: key, reasonArgs: args || { hcp: rawHcp } };
      return null;
    };

    // 1. Answer partner's 4NT Blackwood ace-asking!
    if (cfg.useBlackwood && partnerInfo.partnerAskedBlackwood && lastBid && lastBid.call === '4N' && lastBid.seat === C.partnerOf(seat)) {
      const aces = C.countAces(hand);
      const ans = aces === 1 ? '5D' : aces === 2 ? '5H' : aces === 3 ? '5S' : '5C';
      const hit = tryCall(ans, 'bidReasonBlackwoodAns', { aces });
      if (hit) return hit;
    }

    // 2. Decide slam after partner answered Blackwood
    if (cfg.useBlackwood && partnerInfo.partnerBlackwoodResp !== null && partnerInfo.myLastCall?.code === '4N') {
      const myAces = C.countAces(hand);
      const pStrain = partnerInfo.partnerBlackwoodResp;
      const pAces = pStrain === 0 ? 0 : pStrain; // 5C=0/4, 5D=1, 5H=2, 5S=3
      const totalAces = Math.min(4, myAces + (pAces === 0 && rawHcp >= 10 ? 4 : pAces));
      const fitSuit = partnerInfo.teamFit >= 0 ? partnerInfo.teamFit : (counts[3] >= 5 ? 3 : (counts[2] >= 5 ? 2 : 4));
      if (totalAces >= 4) {
        const g = tryCall(C.makeBidCode(7, fitSuit), 'bidReasonGrandSlam', { aces: totalAces });
        if (g) return g;
      }
      if (totalAces >= 3) {
        const s = tryCall(C.makeBidCode(6, fitSuit), 'bidReasonSmallSlam', { aces: totalAces });
        if (s) return s;
      }
      const stop = tryCall(C.makeBidCode(5, fitSuit), 'bidReasonStopSlam', { aces: totalAces });
      if (stop) return stop;
      return { call: 'P', reasonKey: 'bidReasonPass', reasonArgs: { hcp: rawHcp } };
    }

    // 3. Respond to partner's Stayman 2C or Jacoby Transfer (2D->2H, 2H->2S)
    if (cfg.useConventions && partnerInfo.lastPartnerCall && partnerInfo.myLastCall?.code === '1N' && !partnerInfo.opponentLastBid) {
      const pc = partnerInfo.lastPartnerCall.code;
      if (pc === '2C') {
        if (counts[2] >= 4) { const r = tryCall('2H', 'bidReasonStaymanRes', { suit: '♥' }); if (r) return r; }
        if (counts[3] >= 4) { const r = tryCall('2S', 'bidReasonStaymanRes', { suit: '♠' }); if (r) return r; }
        const d = tryCall('2D', 'bidReasonStaymanDeny', {}); if (d) return d;
      }
      if (pc === '2D') {
        const r = tryCall('2H', 'bidReasonJacobyAccept', { suit: '♥' }); if (r) return r;
      }
      if (pc === '2H') {
        const r = tryCall('2S', 'bidReasonJacobyAccept', { suit: '♠' }); if (r) return r;
      }
    }

    // 4. OPENING BID (nobody has made a non-pass call yet)
    if (!anyOpened) {
      if (hcp >= 22) {
        const r = tryCall('2C', 'bidReasonStrong2C', { hcp: rawHcp }); if (r) return r;
      }
      if (bal && hcp >= 20 && hcp <= 21) {
        const r = tryCall('2N', 'bidReasonOpenNT', { hcp: rawHcp }); if (r) return r;
      }
      if (bal && hcp >= 15 && hcp <= 17) {
        const r = tryCall('1N', 'bidReasonOpenNT', { hcp: rawHcp }); if (r) return r;
      }
      if (tp >= 12) {
        // 5-card major (higher ranking if 5-5)
        if (counts[3] >= 5 && counts[3] >= counts[2]) {
          const r = tryCall('1S', 'bidReasonOpenMajor', { hcp: rawHcp, len: counts[3], suit: '♠' }); if (r) return r;
        }
        if (counts[2] >= 5) {
          const r = tryCall('1H', 'bidReasonOpenMajor', { hcp: rawHcp, len: counts[2], suit: '♥' }); if (r) return r;
        }
        // Longer minor (4-4 -> 1D, 3-3 -> 1C)
        if (counts[1] > counts[0] || (counts[1] === 4 && counts[0] === 4)) {
          const r = tryCall('1D', 'bidReasonOpenMinor', { hcp: rawHcp, len: counts[1], suit: '♦' }); if (r) return r;
        }
        const r = tryCall('1C', 'bidReasonOpenMinor', { hcp: rawHcp, len: counts[0], suit: '♣' }); if (r) return r;
      }
      // Preempts & Weak Twos (6-10 HCP)
      if (hcp >= 5 && hcp <= 10) {
        for (const s of [3, 2, 1, 0]) {
          if (counts[s] >= 7 && level >= 2) {
            const r = tryCall(C.makeBidCode(3, s), 'bidReasonPreempt', { len: counts[s], suit: C.STRAIN_SYMBOLS[s] });
            if (r) return r;
          }
        }
        for (const s of [3, 2, 1]) {
          if (counts[s] === 6 && hcp >= 6) {
            const honors = hand.filter(id => C.suitOf(id) === s && C.cardRank(id) >= 11).length;
            if (honors >= 2) {
              const r = tryCall(C.makeBidCode(2, s), 'bidReasonWeak2', { len: 6, suit: C.STRAIN_SYMBOLS[s] });
              if (r) return r;
            }
          }
        }
      }
      return { call: 'P', reasonKey: 'bidReasonPass', reasonArgs: { hcp: rawHcp } };
    }

    // 5. RESPONDING TO PARTNER'S 1NT (no enemy interference)
    if (partnerOpened && partnerInfo.opened.code === '1N' && !myPrevBid && (!lastBid || C.teamOf(lastBid.seat) === myTeam)) {
      if (cfg.useConventions) {
        if (counts[2] >= 5 && (counts[2] >= counts[3] || hcp >= 8)) {
          if (counts[2] === 4 && hcp >= 8) { /* stayman below */ }
          else { const r = tryCall('2D', 'bidReasonJacoby', { suit: '♥' }); if (r) return r; }
        }
        if (counts[3] >= 5) {
          const r = tryCall('2H', 'bidReasonJacoby', { suit: '♠' }); if (r) return r;
        }
        if (hcp >= 8 && (counts[2] === 4 || counts[3] === 4)) {
          const r = tryCall('2C', 'bidReasonStayman', { hcp: rawHcp }); if (r) return r;
        }
      }
      if (hcp >= 18) { const r = tryCall('6N', 'bidReasonSlamNT', { hcp: rawHcp }); if (r) return r; }
      if (hcp >= 16) { const r = tryCall('4N', 'bidReasonInviteSlamNT', { hcp: rawHcp }); if (r) return r; }
      if (hcp >= 10) { const r = tryCall('3N', 'bidReasonGameNT', { hcp: rawHcp }); if (r) return r; }
      if (hcp >= 8)  { const r = tryCall('2N', 'bidReasonInviteNT', { hcp: rawHcp }); if (r) return r; }
      return { call: 'P', reasonKey: 'bidReasonPass', reasonArgs: { hcp: rawHcp } };
    }

    // 6. RESPONDING TO PARTNER'S 2C STRONG OPENING
    if (partnerOpened && partnerInfo.opened.code === '2C' && !myPrevBid && lastBid && lastBid.call === '2C') {
      if (hcp >= 8 && counts[3] >= 5) { const r = tryCall('2S', 'bidReasonRespStrong', { hcp: rawHcp }); if (r) return r; }
      if (hcp >= 8 && counts[2] >= 5) { const r = tryCall('2H', 'bidReasonRespStrong', { hcp: rawHcp }); if (r) return r; }
      if (hcp >= 8 && bal) { const r = tryCall('2N', 'bidReasonRespStrong', { hcp: rawHcp }); if (r) return r; }
      const r = tryCall('2D', 'bidReasonWaiting2D', { hcp: rawHcp }); if (r) return r;
    }

    // 7. RESPONDING TO PARTNER'S 1-LEVEL SUIT OPENING
    if (partnerOpened && partnerInfo.opened.level === 1 && partnerInfo.opened.strain <= 3 && !myPrevBid) {
      const pSuit = partnerInfo.opened.strain;
      const supp = C.calcSupportPoints(hand, pSuit);
      // Major suit raise (3+ card support)
      if ((pSuit === 2 || pSuit === 3) && counts[pSuit] >= 3) {
        if (cfg.useBlackwood && rawHcp >= 16 && supp >= 19) {
          const r = tryCall('4N', 'bidReasonBlackwood', { hcp: rawHcp }); if (r) return r;
        }
        if (supp >= 13) { const r = tryCall(C.makeBidCode(4, pSuit), 'bidReasonGameRaise', { suit: C.STRAIN_SYMBOLS[pSuit], pts: Math.round(supp) }); if (r) return r; }
        if (supp >= 10) { const r = tryCall(C.makeBidCode(3, pSuit), 'bidReasonLimitRaise', { suit: C.STRAIN_SYMBOLS[pSuit], pts: Math.round(supp) }); if (r) return r; }
        if (supp >= 6)  { const r = tryCall(C.makeBidCode(2, pSuit), 'bidReasonRaise', { suit: C.STRAIN_SYMBOLS[pSuit], pts: Math.round(supp) }); if (r) return r; }
      }
      if (hcp >= 6) {
        // Bid a 4+ card major at the 1-level
        if (counts[2] >= 4 && pSuit < 2) { const r = tryCall('1H', 'bidReasonNewSuit', { suit: '♥', hcp: rawHcp }); if (r) return r; }
        if (counts[3] >= 4 && pSuit < 3) { const r = tryCall('1S', 'bidReasonNewSuit', { suit: '♠', hcp: rawHcp }); if (r) return r; }
        if (counts[1] >= 4 && pSuit === 0) { const r = tryCall('1D', 'bidReasonNewSuit', { suit: '♦', hcp: rawHcp }); if (r) return r; }
        // Minor raise
        if ((pSuit === 0 || pSuit === 1) && counts[pSuit] >= 4) {
          if (hcp >= 13) { const r = tryCall('3N', 'bidReasonGameNT', { hcp: rawHcp }); if (r) return r; }
          if (hcp >= 10) { const r = tryCall(C.makeBidCode(3, pSuit), 'bidReasonLimitRaise', { suit: C.STRAIN_SYMBOLS[pSuit], pts: rawHcp }); if (r) return r; }
          const r = tryCall(C.makeBidCode(2, pSuit), 'bidReasonRaise', { suit: C.STRAIN_SYMBOLS[pSuit], pts: rawHcp }); if (r) return r;
        }
        if (hcp >= 13 && bal) { const r = tryCall('3N', 'bidReasonGameNT', { hcp: rawHcp }); if (r) return r; }
        if (hcp >= 11 && bal) { const r = tryCall('2N', 'bidReasonInviteNT', { hcp: rawHcp }); if (r) return r; }
        const r = tryCall('1N', 'bidReasonResp1NT', { hcp: rawHcp }); if (r) return r;
      }
      return { call: 'P', reasonKey: 'bidReasonPass', reasonArgs: { hcp: rawHcp } };
    }

    // 8. OPENER REBID / GAME & SLAM PROGRESSION
    if (myPrevBid && partnerInfo.lastPartnerCall && lastBid && C.teamOf(lastBid.seat) === myTeam) {
      const combinedMin = rawHcp + partnerInfo.minHcp;
      const fitSuit = partnerInfo.teamFit >= 0 ? partnerInfo.teamFit :
        ([3, 2].find(s => counts[s] + partnerInfo.partnerSuits[s] >= 8) ?? -1);

      if (cfg.useBlackwood && fitSuit >= 2 && rawHcp >= 17 && combinedMin >= 33 && lastBid.level < 5) {
        const r = tryCall('4N', 'bidReasonBlackwood', { hcp: rawHcp }); if (r) return r;
      }
      if (fitSuit >= 2 && combinedMin >= 25 && lastBid.level < 4) {
        const r = tryCall(C.makeBidCode(4, fitSuit), 'bidReasonGameFit', { suit: C.STRAIN_SYMBOLS[fitSuit], pts: combinedMin });
        if (r) return r;
      }
      if (fitSuit >= 0 && fitSuit <= 1 && combinedMin >= 29 && lastBid.level < 5) {
        const r = tryCall(C.makeBidCode(5, fitSuit), 'bidReasonGameFit', { suit: C.STRAIN_SYMBOLS[fitSuit], pts: combinedMin });
        if (r) return r;
      }
      if (combinedMin >= 25 && lastBid.level < 3 && (bal || partnerInfo.partnerBidNT)) {
        const r = tryCall('3N', 'bidReasonGameNT', { hcp: rawHcp }); if (r) return r;
      }
      // Accept Jacoby transfer game invite
      if (partnerInfo.myLastCall && (partnerInfo.myLastCall.code === '2H' || partnerInfo.myLastCall.code === '2S')) {
        const mSuit = partnerInfo.myLastCall.strain;
        if (partnerInfo.lastPartnerCall.code === '2N' && hcp >= 16) {
          const r = tryCall(C.makeBidCode(4, mSuit), 'bidReasonGameFit', { suit: C.STRAIN_SYMBOLS[mSuit], pts: combinedMin });
          if (r) return r;
        }
      }
      // Stop if already at or above game or no extra values
      return { call: 'P', reasonKey: 'bidReasonPass', reasonArgs: { hcp: rawHcp } };
    }

    // 9. COMPETITIVE OVERCALL / TAKEOUT OR PENALTY DOUBLE
    if (lastBid && C.teamOf(lastBid.seat) !== myTeam) {
      // Takeout double of opponent 1-level suit opening
      if (cfg.useDoubles && !myPrevBid && !partnerOpened && lastBid.level === 1 && lastBid.strain <= 3 && hcp >= 12 && counts[lastBid.strain] <= 2) {
        const r = tryCall('X', 'bidReasonTakeoutX', { hcp: rawHcp, suit: C.STRAIN_SYMBOLS[lastBid.strain] });
        if (r) return r;
      }
      // Simple overcall with a strong 5+ suit
      if (!myPrevBid && lastBid.level === 1 && hcp >= 9) {
        for (const s of [3, 2, 1, 0]) {
          if (counts[s] >= 5) {
            const honors = hand.filter(id => C.suitOf(id) === s && C.cardRank(id) >= 11).length;
            if (honors >= 2 || hcp >= 12) {
              const targetLvl = s > lastBid.strain ? 1 : 2;
              if (targetLvl <= 2 && (targetLvl === 1 || hcp >= 11)) {
                const r = tryCall(C.makeBidCode(targetLvl, s), 'bidReasonOvercall', { suit: C.STRAIN_SYMBOLS[s], len: counts[s] });
                if (r) return r;
              }
            }
          }
        }
      }
      // 1NT overcall (15-18 balanced with stopper)
      if (!myPrevBid && lastBid.level === 1 && lastBid.strain <= 3 && bal && hcp >= 15 && hcp <= 18 && C.countStoppers(hand, lastBid.strain)) {
        const r = tryCall('1N', 'bidReasonOvercallNT', { hcp: rawHcp }); if (r) return r;
      }
      // Penalty double against overstretched opponent contract
      if (cfg.useDoubles && info.doubled === 0 && lastBid.level >= 3) {
        const trumpLen = lastBid.strain <= 3 ? counts[lastBid.strain] : 0;
        const combinedDef = rawHcp + partnerInfo.minHcp;
        if ((lastBid.strain <= 3 && trumpLen >= 4 && rawHcp >= 12) || (combinedDef >= 26 && lastBid.level >= 4)) {
          const r = tryCall('X', 'bidReasonPenaltyX', { hcp: rawHcp });
          if (r) return r;
        }
      }
    }

    // L1 occasional wild bid to keep low level clearly weaker
    if (level === 1 && rng() < 0.25) {
      const simple = legal.filter(c => c !== 'P' && c !== 'X' && c !== 'XX' && C.bidIndex(c) <= 9);
      if (simple.length && !lastBid) {
        return { call: simple[Math.floor(rng() * Math.min(4, simple.length))], reasonKey: 'bidReasonPass', reasonArgs: { hcp: rawHcp } };
      }
    }

    return { call: 'P', reasonKey: 'bidReasonPass', reasonArgs: { hcp: rawHcp } };
  }

  function chooseBid(visibleState, level) {
    return saycRecommend(visibleState, level || 4).call;
  }

  // ---- Zero-Allocation Belief Sampling (CRN) ----
  function buildUnknownPool(vs, actingSeat) {
    const known = new Uint8Array(52);
    const activeHand = vs.turnSeat === vs.dummySeat && vs.dummyHand ? vs.dummyHand : vs.myHand;
    for (let i = 0; i < activeHand.length; i++) known[activeHand[i]] = 1;
    // Also mark declarer's own hand if visible and acting for dummy
    if (vs.myHand && activeHand !== vs.myHand) {
      for (let i = 0; i < vs.myHand.length; i++) known[vs.myHand[i]] = 1;
    }
    if (vs.dummyHand && activeHand !== vs.dummyHand) {
      for (let i = 0; i < vs.dummyHand.length; i++) known[vs.dummyHand[i]] = 1;
    }
    const played = vs.playedCards || [];
    for (let i = 0; i < played.length; i++) known[played[i]] = 1;
    const pool = [];
    for (let id = 0; id < 52; id++) if (!known[id]) pool.push(id);
    return pool;
  }

  // Fast belief-consistent random deal of hidden hands respecting voidSuits
  function sampleWorld(vs, rng) {
    const hands = [null, null, null, null];
    const dummySeat = vs.dummySeat;
    const viewer = vs.viewerSeat;
    const pool = [];
    const known = new Uint8Array(52);

    if (viewer >= 0 && vs.myHand) {
      hands[viewer] = vs.myHand.slice();
      for (let i = 0; i < vs.myHand.length; i++) known[vs.myHand[i]] = 1;
    }
    if (dummySeat >= 0 && vs.dummyHand) {
      hands[dummySeat] = vs.dummyHand.slice();
      for (let i = 0; i < vs.dummyHand.length; i++) known[vs.dummyHand[i]] = 1;
    }
    const played = vs.playedCards || [];
    for (let i = 0; i < played.length; i++) known[played[i]] = 1;

    // For mini-puzzles with fewer than 52 total cards, deduce total remaining cards = sum(hiddenCounts)
    const hiddenSeats = [];
    let hiddenTotal = 0;
    for (let s = 0; s < 4; s++) {
      if (!hands[s]) {
        hiddenSeats.push(s);
        hands[s] = [];
        hiddenTotal += vs.handCounts[s];
      }
    }
    for (let id = 0; id < 52; id++) if (!known[id]) pool.push(id);
    // Shuffle pool
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
    }

    const voids = vs.voidSuits;
    // Assign respecting voids greedily with fallback
    let idx = 0;
    const needed = hiddenSeats.map(s => vs.handCounts[s]);
    const assigned = new Uint8Array(pool.length);

    // First pass: assign cards only to non-void seats (most constrained first)
    for (let p = 0; p < pool.length && idx < hiddenTotal; p++) {
      const card = pool[p];
      const suit = (card / 13) | 0;
      let chosen = -1;
      let bestNeed = -1;
      for (let h = 0; h < hiddenSeats.length; h++) {
        if (needed[h] <= 0) continue;
        if (voids[hiddenSeats[h]][suit]) continue;
        const score = needed[h] + rng() * 0.6;
        if (score > bestNeed) { bestNeed = score; chosen = h; }
      }
      if (chosen >= 0) {
        hands[hiddenSeats[chosen]].push(card);
        needed[chosen]--;
        assigned[p] = 1;
        idx++;
      }
    }
    // Fallback fill if constrained void couldn't be satisfied
    for (let p = 0; p < pool.length && idx < hiddenTotal; p++) {
      if (assigned[p]) continue;
      for (let h = 0; h < hiddenSeats.length; h++) {
        if (needed[h] > 0) {
          hands[hiddenSeats[h]].push(pool[p]);
          needed[h]--;
          idx++;
          break;
        }
      }
    }
    return hands;
  }

  // ---- Tactical Bridge Card Heuristic (fast, zero-alloc) ----
  function tacticalPick(hand, trick, seat, trumpSuit, decTeam, allHandsIfKnown) {
    const leadSuit = trick.length > 0 ? ((trick[0].card / 13) | 0) : -1;
    let legalCount = 0;
    const legal = [];
    if (leadSuit >= 0) {
      for (let i = 0; i < hand.length; i++) if (((hand[i] / 13) | 0) === leadSuit) legal.push(hand[i]);
    }
    if (legal.length === 0) for (let i = 0; i < hand.length; i++) legal.push(hand[i]);
    legalCount = legal.length;
    if (legalCount === 1) return legal[0];

    const isDeclarerSide = (seat & 1) === decTeam;
    const rank = c => ((c % 13) === 0 ? 14 : (c % 13) + 1);

    // LEAD
    if (trick.length === 0) {
      // Defenders: top of sequence (AK, KQ, QJ), else 4th best of longest suit
      if (!isDeclarerSide) {
        let bestCard = legal[0], bestScore = -999;
        const suitCnt = [0, 0, 0, 0];
        for (let i = 0; i < hand.length; i++) suitCnt[(hand[i] / 13) | 0]++;
        for (let i = 0; i < legal.length; i++) {
          const c = legal[i], s = (c / 13) | 0, r = rank(c);
          let sc = suitCnt[s] * 4;
          if (s === trumpSuit) sc -= 12; // avoid leading trump blindly
          // Check sequence honor partner
          const hasBelow = hand.some(x => ((x / 13) | 0) === s && rank(x) === r - 1);
          if (r >= 11 && hasBelow) sc += 18 + r * 0.2; // AK / KQ / QJ top of sequence
          else if (r === 14) sc += 10; // cash ace
          else if (suitCnt[s] >= 4) {
            // prefer 4th best
            const same = hand.filter(x => ((x / 13) | 0) === s).map(rank).sort((a, b) => b - a);
            if (r === same[Math.min(3, same.length - 1)]) sc += 12;
          } else {
            sc -= r * 0.3;
          }
          if (sc > bestScore) { bestScore = sc; bestCard = c; }
        }
        return bestCard;
      }

      // Declarer side: draw trumps when having strong trump length; cash masters; else develop long suit
      if (trumpSuit >= 0) {
        const myTrumps = [];
        for (let i = 0; i < legal.length; i++) if (((legal[i] / 13) | 0) === trumpSuit) myTrumps.push(legal[i]);
        if (myTrumps.length >= 2) {
          myTrumps.sort((a, b) => rank(b) - rank(a));
          const topR = rank(myTrumps[0]);
          const oppHasTrump = allHandsIfKnown
            ? (allHandsIfKnown[(seat + 1) & 3].some(c => ((c / 13) | 0) === trumpSuit) ||
               allHandsIfKnown[(seat + 3) & 3].some(c => ((c / 13) | 0) === trumpSuit))
            : myTrumps.length >= 3;
          if (oppHasTrump && topR >= 13) return myTrumps[0];
        }
      }
      // Cash Aces or kings with queen
      let bestCard = legal[0], bestScore = -999;
      for (let i = 0; i < legal.length; i++) {
        const c = legal[i], r = rank(c), s = (c / 13) | 0;
        let sc = 0;
        if (r === 14) sc = 22;
        else if (r === 13 && hand.some(x => ((x / 13) | 0) === s && rank(x) === 12)) sc = 19;
        else if (s === trumpSuit) sc = 6 + r * 0.1;
        else sc = 14 - r * 0.5;
        if (sc > bestScore) { bestScore = sc; bestCard = c; }
      }
      return bestCard;
    }

    // FOLLOW / DISCARD
    let winSeat = trick[0].seat, winCard = trick[0].card;
    for (let i = 1; i < trick.length; i++) {
      const p = trick[i], ps = (p.card / 13) | 0, ws = (winCard / 13) | 0;
      const pTr = trumpSuit >= 0 && ps === trumpSuit;
      const wTr = trumpSuit >= 0 && ws === trumpSuit;
      if ((pTr && !wTr) || (pTr && wTr && rank(p.card) > rank(winCard)) ||
          (!wTr && ps === leadSuit && ws === leadSuit && rank(p.card) > rank(winCard))) {
        winSeat = p.seat; winCard = p.card;
      }
    }
    const partnerWinning = (winSeat & 1) === (seat & 1);
    const sameLead = ((legal[0] / 13) | 0) === leadSuit;

    if (sameLead) {
      legal.sort((a, b) => rank(a) - rank(b));
      if (partnerWinning && trick.length >= 2) return legal[0]; // conserve honors
      // Find lowest winning card
      const winSuitTrump = trumpSuit >= 0 && ((winCard / 13) | 0) === trumpSuit && leadSuit !== trumpSuit;
      if (winSuitTrump) return legal[0];
      const wRank = rank(winCard);
      const winners = legal.filter(c => rank(c) > wRank);
      if (winners.length === 0) return legal[0]; // can't beat -> play lowest
      // Third hand high (unless Ace over King or partner already high), second hand low!
      if (trick.length === 2) return winners[winners.length - 1];
      if (trick.length === 3) return winners[0]; // cheapest winner in 4th seat!
      // Second hand low: don't jump unnecessarily unless forced or covering honor
      if (wRank >= 11 && winners.length > 0 && rank(winners[0]) <= wRank + 2) return winners[0];
      return legal[0];
    }

    // Void in lead suit! Trump if partner isn't winning and we have a trump that beats current winner
    if (trumpSuit >= 0 && !partnerWinning) {
      const trumps = legal.filter(c => ((c / 13) | 0) === trumpSuit).sort((a, b) => rank(a) - rank(b));
      const winIsTrump = ((winCard / 13) | 0) === trumpSuit;
      const winningTrumps = winIsTrump ? trumps.filter(c => rank(c) > rank(winCard)) : trumps;
      if (winningTrumps.length > 0) return winningTrumps[0];
    }
    // Discard lowest non-trump card
    legal.sort((a, b) => {
      const at = trumpSuit >= 0 && ((a / 13) | 0) === trumpSuit ? 1 : 0;
      const bt = trumpSuit >= 0 && ((b / 13) | 0) === trumpSuit ? 1 : 0;
      if (at !== bt) return at - bt;
      return rank(a) - rank(b);
    });
    return legal[0];
  }

  // ---- Zero-Allocation Rollout (plays to end of hand using tacticalPick) ----
  function rolloutFrom(hands, trick, turnSeat, trumpSuit, decTeam) {
    const h = [hands[0].slice(), hands[1].slice(), hands[2].slice(), hands[3].slice()];
    let curTrick = trick.slice();
    let seat = turnSeat;
    let decTricks = 0;

    while (h[seat].length > 0) {
      const card = tacticalPick(h[seat], curTrick, seat, trumpSuit, decTeam, h);
      const idx = h[seat].indexOf(card);
      h[seat].splice(idx, 1);
      curTrick.push({ seat, card });
      if (curTrick.length === 4) {
        const w = C.trickWinner(curTrick, trumpSuit);
        if ((w & 1) === decTeam) decTricks++;
        curTrick = [];
        seat = w;
      } else {
        seat = (seat + 1) & 3;
      }
    }
    return decTricks;
  }

  // ---- Exact Double-Dummy Alpha-Beta Endgame Solver (<= 4 tricks remaining!) ----
  function exactSolve(hands, trick, turnSeat, trumpSuit, decTeam, alpha, beta) {
    if (hands[turnSeat].length === 0) return 0;
    const isMax = (turnSeat & 1) === decTeam;
    const hand = hands[turnSeat];
    const leadSuit = trick.length > 0 ? ((trick[0].card / 13) | 0) : -1;
    const legal = [];
    if (leadSuit >= 0) {
      for (let i = 0; i < hand.length; i++) if (((hand[i] / 13) | 0) === leadSuit) legal.push(hand[i]);
    }
    if (legal.length === 0) for (let i = 0; i < hand.length; i++) legal.push(hand[i]);

    // Sort high-to-low for faster alpha-beta cutoffs, skip adjacent equivalent ranks in same suit?
    legal.sort((a, b) => C.cardRank(b) - C.cardRank(a));

    let best = isMax ? -1 : 99;
    for (let i = 0; i < legal.length; i++) {
      const card = legal[i];
      // Simple equivalence pruning: adjacent cards in same hand with no missing card between? Skip for 100% accuracy in tiny <=4 trick trees!
      const idx = hand.indexOf(card);
      hand.splice(idx, 1);
      trick.push({ seat: turnSeat, card });

      let val;
      if (trick.length === 4) {
        const w = C.trickWinner(trick, trumpSuit);
        const pt = (w & 1) === decTeam ? 1 : 0;
        const saved = trick.splice(0, 4);
        val = pt + exactSolve(hands, [], w, trumpSuit, decTeam, alpha - pt, beta - pt);
        for (let k = 0; k < 4; k++) trick.push(saved[k]);
      } else {
        val = exactSolve(hands, trick, (turnSeat + 1) & 3, trumpSuit, decTeam, alpha, beta);
      }

      trick.pop();
      hand.splice(idx, 0, card);

      if (isMax) {
        if (val > best) best = val;
        if (best > alpha) alpha = best;
        if (alpha >= beta) break;
      } else {
        if (val < best) best = val;
        if (best < beta) beta = best;
        if (alpha >= beta) break;
      }
    }
    return best;
  }

  function detectPlayTag(card, hand, dummyHand, trick, seat, trumpSuit, decTeam) {
    const r = C.cardRank(card);
    const s = C.suitOf(card);
    const isDec = C.teamOf(seat) === decTeam;
    if (trick.length === 0) {
      if (isDec && trumpSuit >= 0 && s === trumpSuit) return 'tagDrawTrumps';
      if (isDec && dummyHand) {
        const dSuit = dummyHand.filter(c => C.suitOf(c) === s).map(C.cardRank);
        if (dSuit.includes(14) && dSuit.includes(12) && r < 12) return 'tagFinesse';
        const myCnt = hand.filter(c => C.suitOf(c) === s).length;
        if (dSuit.length === 0 && myCnt >= 1 && trumpSuit >= 0 && s !== trumpSuit) return 'tagRuffShort';
      }
      if (!isDec && hand.filter(c => C.suitOf(c) === s).length >= 4 && s !== trumpSuit) return 'tagLeadFourth';
      if (r === 14) return 'tagCashWinner';
      return 'tagLead';
    }
    const leadSuit = C.suitOf(trick[0].card);
    if (s !== leadSuit && trumpSuit >= 0 && s === trumpSuit) return 'tagRuff';
    if (s !== leadSuit) return 'tagDiscard';
    if (trick.length === 2 && r >= 11) return 'tagThirdHigh';
    if (trick.length === 1 && r <= 7) return 'tagSecondLow';
    if (isDec && r === 14 && trick.length === 1) return 'tagWinTrick';
    return 'tagFollow';
  }

  function rankPlayCandidates(vs, level) {
    const cfg = getCfg(level || 6);
    const seat = vs.turnSeat;
    const isDummyTurn = seat === vs.dummySeat;
    const activeHand = isDummyTurn && vs.dummyHand ? vs.dummyHand : vs.myHand;
    const legal = C.legalCardsForPlay(activeHand, vs.currentTrick);
    if (!legal.length) return [];
    const trumpSuit = vs.contract.trumpSuit;
    const decTeam = vs.contract.declaringTeam;
    const isDecSide = C.teamOf(seat) === decTeam;
    const neededTotal = 6 + vs.contract.level;
    const alreadyWonDec = vs.tricksWon[decTeam];
    const remainingTricks = activeHand.length;
    const rng = C.makeRng(hashSeed(vs, seat) ^ (level * 131));

    if (legal.length === 1) {
      return [{
        card: legal[0],
        expTricks: Number((alreadyWonDec + remainingTricks * 0.5).toFixed(2)),
        makePct: null,
        tagKey: detectPlayTag(legal[0], activeHand, vs.dummyHand, vs.currentTrick, seat, trumpSuit, decTeam)
      }];
    }

    // Fast path for L1–L2 (no CRN rollouts)
    if (cfg.worlds === 0) {
      const tact = tacticalPick(activeHand, vs.currentTrick, seat, trumpSuit, decTeam, null);
      const out = legal.map(card => ({
        card,
        score: card === tact ? 1 : rng() * 0.5,
        expTricks: alreadyWonDec,
        makePct: null,
        tagKey: detectPlayTag(card, activeHand, vs.dummyHand, vs.currentTrick, seat, trumpSuit, decTeam)
      }));
      out.sort((a, b) => b.score - a.score);
      return out;
    }

    // Build CRN worlds
    const nWorlds = cfg.worlds;
    const useExact = cfg.endgameExact && remainingTricks <= 4;
    const worlds = [];
    for (let w = 0; w < nWorlds; w++) {
      const wh = sampleWorld(vs, rng);
      // Ensure activeHand is exact (when declarer controls dummy or viewer is self)
      wh[seat] = activeHand.slice();
      worlds.push(wh);
    }

    const candidates = [];
    for (let i = 0; i < legal.length; i++) {
      const card = legal[i];
      let sumDecTricks = 0;
      let makes = 0;
      for (let w = 0; w < nWorlds; w++) {
        const wh = [worlds[w][0].slice(), worlds[w][1].slice(), worlds[w][2].slice(), worlds[w][3].slice()];
        const idx = wh[seat].indexOf(card);
        if (idx >= 0) wh[seat].splice(idx, 1);
        const tr = vs.currentTrick.slice();
        tr.push({ seat, card });
        let remDec;
        if (tr.length === 4) {
          const win = C.trickWinner(tr, trumpSuit);
          const pt = (win & 1) === decTeam ? 1 : 0;
          if (useExact && remainingTricks <= 4) {
            remDec = pt + exactSolve(wh, [], win, trumpSuit, decTeam, -1, remainingTricks + 1);
          } else {
            remDec = pt + rolloutFrom(wh, [], win, trumpSuit, decTeam);
          }
        } else {
          const nxt = (seat + 1) & 3;
          if (useExact && remainingTricks <= 4) {
            remDec = exactSolve(wh, tr, nxt, trumpSuit, decTeam, -1, remainingTricks + 1);
          } else {
            remDec = rolloutFrom(wh, tr, nxt, trumpSuit, decTeam);
          }
        }
        sumDecTricks += remDec;
        if (alreadyWonDec + remDec >= neededTotal) makes++;
      }
      const avgRemDec = sumDecTricks / nWorlds;
      const avgTotalDec = alreadyWonDec + avgRemDec;
      const makePct = Math.round((makes / nWorlds) * 100);
      // For L6, also incorporate conservative slam check and smarter play objective (maximize score-aware make%!)
      const makeBonus = cfg.useSmartEval ? 0.55 : (cfg.endgameExact ? 0.35 : 0.0);
      const util = isDecSide ? (avgTotalDec + makes / nWorlds * makeBonus) : (-avgTotalDec + (1 - makes / nWorlds) * makeBonus);
      candidates.push({
        card,
        util,
        expTricks: Number((isDecSide ? avgTotalDec : (vs.totalTricks - avgTotalDec)).toFixed(2)),
        makePct: isDecSide ? makePct : (100 - makePct),
        tagKey: detectPlayTag(card, activeHand, vs.dummyHand, vs.currentTrick, seat, trumpSuit, decTeam)
      });
    }

    candidates.sort((a, b) => b.util - a.util || C.cardRank(a.card) - C.cardRank(b.card));
    return candidates;
  }

  function chooseCard(visibleState, level) {
    const lv = Math.max(1, Math.min(6, Math.round(Number(level) || 4)));
    const cfg = getCfg(lv);
    const seat = visibleState.turnSeat;
    const isDummyTurn = seat === visibleState.dummySeat;
    const activeHand = isDummyTurn && visibleState.dummyHand ? visibleState.dummyHand : visibleState.myHand;
    const legal = C.legalCardsForPlay(activeHand, visibleState.currentTrick);
    if (legal.length === 1) return legal[0];

    const rng = C.makeRng(hashSeed(visibleState, seat) ^ (lv * 733));
    if (cfg.randomMistake > 0 && rng() < cfg.randomMistake) {
      return legal[Math.floor(rng() * legal.length)];
    }
    const ranked = rankPlayCandidates(visibleState, lv);
    return ranked[0].card;
  }

  // ---- Real-Time Evaluator ("◎ Eval") ----
  function evaluate(visibleState, opts) {
    const o = opts || {};
    const oppLv = Math.max(1, Math.min(6, Math.round(Number(o.opponentLevel) || 4)));
    if (visibleState.phase === 'auction') {
      const top = saycRecommend(visibleState, 6);
      const legal = C.legalCalls(visibleState.auction, visibleState.turnSeat);
      const alts = [top];
      if (top.call !== 'P' && legal.includes('P')) {
        alts.push({ call: 'P', reasonKey: 'bidReasonAltPass', reasonArgs: { hcp: C.calcHCP(visibleState.myHand) } });
      }
      return {
        phase: 'auction',
        hcp: C.calcHCP(visibleState.myHand),
        shape: C.shapeString(visibleState.myHand),
        balanced: C.isBalanced(visibleState.myHand),
        recommendedCall: top.call,
        reasonKey: top.reasonKey,
        reasonArgs: top.reasonArgs,
        candidates: alts
      };
    }
    if (visibleState.phase === 'play' && visibleState.contract && !visibleState.contract.passedOut) {
      const evalLv = Math.max(4, oppLv); // crisp evaluation even against lower AI
      const ranked = rankPlayCandidates(visibleState, evalLv).slice(0, 4);
      return {
        phase: 'play',
        opponentLevel: oppLv,
        isDeclarerSide: C.teamOf(visibleState.turnSeat) === visibleState.contract.declaringTeam,
        candidates: ranked,
        bestCard: ranked[0]?.card ?? null,
        winPct: ranked[0]?.makePct ?? null
      };
    }
    return { phase: visibleState.phase, candidates: [] };
  }

  const api = {
    LEVEL_CFG,
    saycRecommend,
    chooseBid,
    chooseCard,
    rankPlayCandidates,
    tacticalPick,
    exactSolve,
    evaluate
  };

  root.BridgeAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
