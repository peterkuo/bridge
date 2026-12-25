// Gate 1: Independent Reference Model Differential Verification (2,000+ hands + scoring matrix + variants)
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../bridge-core.js');
const PC = require('../poker-cards.js');

// Completely independent reference WBF scoring formula (does NOT call bridge-core scoreContract)
function refScore(level, strain, doubled, declaringTeam, declarerTricks, vul, scoringMode) {
  const needed = 6 + level;
  const diff = declarerTricks - needed;
  const isRub = scoringMode === 'rubber';
  if (diff >= 0) {
    let base = 0;
    if (strain === 4) base = 40 + 30 * (level - 1);
    else if (strain === 2 || strain === 3) base = 30 * level;
    else base = 20 * level;
    const trick = base * (doubled === 2 ? 4 : doubled === 1 ? 2 : 1);
    const gameBonus = isRub ? 0 : (trick >= 100 ? (vul ? 500 : 300) : 50);
    const slam = level === 7 ? (vul ? 1500 : 1000) : level === 6 ? (vul ? 750 : 500) : 0;
    const insult = doubled === 2 ? 100 : doubled === 1 ? 50 : 0;
    let over = 0;
    if (diff > 0) {
      if (doubled === 0) over = diff * (strain <= 1 ? 20 : 30);
      else if (doubled === 1) over = diff * (vul ? 200 : 100);
      else over = diff * (vul ? 400 : 200);
    }
    const tot = trick + gameBonus + slam + insult + over;
    return declaringTeam === 0 ? tot : -tot;
  }
  const under = -diff;
  let pen = 0;
  if (doubled === 0) pen = under * (vul ? 100 : 50);
  else if (doubled === 1) {
    pen = vul ? (200 + (under - 1) * 300) : (under === 1 ? 100 : under === 2 ? 300 : under === 3 ? 500 : 500 + (under - 3) * 300);
  } else {
    const dbl = vul ? (200 + (under - 1) * 300) : (under === 1 ? 100 : under === 2 ? 300 : under === 3 ? 500 : 500 + (under - 3) * 300);
    pen = dbl * 2;
  }
  return declaringTeam === 0 ? -pen : pen;
}

// 1. Exhaustive WBF contract scoring check (level 1..7 x strain 0..4 x dbl 0..2 x vul 0..1 x tricks 0..13)
let scoreCases = 0;
for (let lvl = 1; lvl <= 7; lvl++) {
  for (let st = 0; st < 5; st++) {
    for (let dbl = 0; dbl <= 2; dbl++) {
      for (const vul of [false, true]) {
        for (const decTeam of [0, 1]) {
          for (let tr = 0; tr <= 13; tr++) {
            for (const mode of ['duplicate', 'minibridge', 'rubber']) {
              const res = C.scoreContract({ passedOut: false, level: lvl, strain: st, doubled: dbl, declaringTeam: decTeam }, tr, vul, mode);
              const expNs = refScore(lvl, st, dbl, decTeam, tr, vul, mode);
              assert.equal(res.nsDelta, expNs, `Score mismatch ${lvl}${C.STRAINS[st]}x${dbl} v=${vul} t=${tr} m=${mode}`);
              assert.equal(res.nsDelta + res.ewDelta, 0, 'Zero-sum violated');
              assert.ok(!Object.is(res.nsDelta, -0) && !Object.is(res.ewDelta, -0), '-0 detected!');
              scoreCases++;
            }
          }
        }
      }
    }
  }
}

// 2. Spot-check iconic official duplicate scores
const spot = [
  [{ level: 1, strain: 4, doubled: 0, declaringTeam: 0 }, 7, false, 90],
  [{ level: 2, strain: 2, doubled: 0, declaringTeam: 0 }, 8, false, 110],
  [{ level: 3, strain: 4, doubled: 0, declaringTeam: 0 }, 9, false, 400],
  [{ level: 3, strain: 4, doubled: 0, declaringTeam: 0 }, 9, true, 600],
  [{ level: 3, strain: 4, doubled: 0, declaringTeam: 0 }, 10, false, 430], // NT overtrick = 30, NOT 40!
  [{ level: 4, strain: 3, doubled: 0, declaringTeam: 0 }, 10, true, 620],
  [{ level: 2, strain: 0, doubled: 1, declaringTeam: 0 }, 8, false, 180], // 80 + 50 part + 50 insult = 180
  [{ level: 2, strain: 2, doubled: 1, declaringTeam: 0 }, 8, true, 670],  // 120 + 500 game + 50 insult = 670
  [{ level: 6, strain: 3, doubled: 0, declaringTeam: 0 }, 12, false, 980],
  [{ level: 6, strain: 4, doubled: 0, declaringTeam: 0 }, 12, true, 1440],
  [{ level: 7, strain: 4, doubled: 0, declaringTeam: 0 }, 13, false, 1520],
  [{ level: 7, strain: 4, doubled: 0, declaringTeam: 0 }, 13, true, 2220],
  [{ level: 4, strain: 2, doubled: 1, declaringTeam: 0 }, 8, false, -300],
  [{ level: 4, strain: 2, doubled: 1, declaringTeam: 0 }, 8, true, -500],
  [{ level: 4, strain: 2, doubled: 1, declaringTeam: 0 }, 6, false, -800],
  [{ level: 4, strain: 2, doubled: 2, declaringTeam: 0 }, 6, true, -2200],
  [{ level: 1, strain: 0, doubled: 2, declaringTeam: 0 }, 7, false, 560], // 80+300+100=480? Wait: 20*4=80 (<100 part=50) + 100 insult = 230!
];
spot[spot.length - 1][3] = 230;
for (const [c, tr, vul, exp] of spot) {
  const r = C.scoreContract(c, tr, vul, 'duplicate');
  assert.equal(r.nsDelta, exp, `Spot failed: ${JSON.stringify(c)} tr=${tr} vul=${vul}`);
}

// 3. Independent trick winner + 2,000 random simulated hands across Duplicate / Mini-Bridge / Rubber
function refWinner(trick, trump) {
  const leadSuit = Math.floor(trick[0].card / 13);
  const rank = id => (id % 13 === 0 ? 14 : (id % 13) + 1);
  let best = trick[0];
  for (let i = 1; i < trick.length; i++) {
    const c = trick[i];
    const cs = Math.floor(c.card / 13), bs = Math.floor(best.card / 13);
    const ct = trump >= 0 && cs === trump, bt = trump >= 0 && bs === trump;
    if ((ct && !bt) || (ct && bt && rank(c.card) > rank(best.card)) ||
        (!bt && !ct && cs === leadSuit && rank(c.card) > rank(best.card))) {
      best = c;
    }
  }
  return best.seat;
}

const rng = C.makeRng(20261225);
let rubbersCompleted = 0;
let rubberState = null;
for (let g = 0; g < 2000; g++) {
  const mode = g % 5 === 0 ? 'minibridge' : (g % 5 === 1 ? 'rubber' : 'duplicate');
  const vulMode = g % 3 === 0 ? 'rotate16' : (g % 3 === 1 ? 'none' : 'both');
  const st = C.createRound({
    rules: { scoring: mode, vulMode },
    boardNo: g + 1,
    rng,
    rubberState: mode === 'rubber' ? rubberState : null
  });
  if (mode === 'minibridge') {
    C.applyMiniBridgeContract(st, st.miniBridge.suggestedLevel, st.miniBridge.suggestedStrain);
  } else {
    // Valid random auction ending in 3 passes (or 4 passes passed-out)
    let steps = 0;
    while (st.phase === 'auction' && steps < 16) {
      const legal = C.legalCalls(st.auction, st.turnSeat);
      const pick = (steps >= 4 || rng() < 0.65) ? 'P' : legal[Math.floor(rng() * Math.min(6, legal.length))];
      C.applyBid(st, st.turnSeat, pick);
      steps++;
    }
    while (st.phase === 'auction') C.applyBid(st, st.turnSeat, 'P');
  }
  // Verify first-bidder-of-strain declarer rule independently
  if (!st.contract.passedOut) {
    if (mode !== 'minibridge') {
      const decTeam = st.contract.declaringTeam;
      const firstHit = st.auction.find(a => {
        const p = C.parseCall(a.call);
        return p.type === 'bid' && C.teamOf(a.seat) === decTeam && p.strain === st.contract.strain;
      });
      assert.equal(st.contract.declarer, firstHit.seat, 'Declarer must be first bidder of strain in declaring team!');
      assert.equal(st.contract.dummy, (st.contract.declarer + 2) & 3);
      assert.equal(st.contract.leader, (st.contract.declarer + 1) & 3);
    }
    while (st.phase === 'play') {
      const hand = st.hands[st.turnSeat];
      const legal = C.legalCardsForPlay(hand, st.currentTrick);
      if (st.currentTrick.length > 0) {
        const lSuit = Math.floor(st.currentTrick[0].card / 13);
        const hasLeadSuit = hand.some(id => Math.floor(id / 13) === lSuit);
        if (hasLeadSuit) {
          assert.ok(legal.every(id => Math.floor(id / 13) === lSuit), 'Must follow lead suit when holding it!');
        }
      }
      const card = legal[Math.floor(rng() * legal.length)];
      const beforeDummy = st.dummyRevealed;
      C.applyPlayCard(st, st.turnSeat, card);
      if (!beforeDummy && st.tricks.length === 0 && st.currentTrick.length === 1) {
        assert.equal(st.dummyRevealed, true, 'Dummy MUST reveal right after opening lead!');
      }
    }
    assert.equal(st.tricks.length, 13);
    assert.equal(st.tricksWon[0] + st.tricksWon[1], 13);
    for (const tr of st.tricks) {
      assert.equal(tr.winner, refWinner(tr.plays, st.contract.trumpSuit), 'Trick winner mismatch!');
    }
    // Check terminal round-trip record serialization
    const rec = C.serializeRecord(st);
    const parsed = C.parseRecord(rec);
    assert.equal(parsed.phase, 'done');
    assert.deepEqual(parsed.matchScores, st.matchScores, 'BRIDGE-RECORD v1 replay score mismatch!');
    assert.equal(parsed.tricksWon[0], st.tricksWon[0]);
    if (mode === 'rubber') {
      rubberState = st.rubberState.rubberOver ? null : st.rubberState;
      if (st.rubberState.rubberOver) rubbersCompleted++;
    }
  } else {
    assert.equal(st.result.nsDelta, 0);
    assert.equal(st.result.ewDelta, 0);
  }
}
assert.ok(rubbersCompleted >= 10, 'Expected rubber completions across 2,000 games');
console.log(`PASS differential: scores=${scoreCases}, spot=${spot.length}, games=2000 (rubbers=${rubbersCompleted}), record-roundtrip=OK`);
