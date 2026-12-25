// Gate 3: Duplicate 2v2 Rotation AI Level Calibration (L1..L6) + P95 Latency Gate + 10/10 Puzzle Regression
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../bridge-core.js');
const AI = require('../bridge-ai.js');

const PAIRS = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6]];
const BOARDS_PER_PAIR = 120; // Duplicate 2v2: 120 boards * 2 orientations = 240 hands per pair (1,200 hands total!)

function playHand(initialHands, dealer, vul, nsLv, ewLv, latBucket) {
  const st = C.createRound({
    rules: { scoring: 'duplicate', vulMode: 'rotate16' },
    boardNo: 1,
    dealer,
    vul,
    hands: initialHands
  });

  // Auction phase
  while (st.phase === 'auction') {
    const lv = C.teamOf(st.turnSeat) === 0 ? nsLv : ewLv;
    const vs = C.buildVisibleState(st, st.turnSeat);
    const t0 = performance.now();
    const call = AI.chooseBid(vs, lv);
    const dt = performance.now() - t0;
    if (latBucket) latBucket[lv].push(dt);
    assert.ok(C.isCallLegal(st.auction, st.turnSeat, call), `Illegal bid L${lv}: ${call}`);
    C.applyBid(st, st.turnSeat, call);
  }

  // Play phase
  while (st.phase === 'play') {
    const seat = st.turnSeat;
    const lv = C.teamOf(seat) === 0 ? nsLv : ewLv;
    const isDummyTurn = seat === st.contract.dummy;
    const viewer = isDummyTurn ? st.contract.declarer : seat;
    const vs = C.buildVisibleState(st, viewer);
    const t0 = performance.now();
    const card = AI.chooseCard(vs, lv);
    const dt = performance.now() - t0;
    if (latBucket) latBucket[lv].push(dt);
    C.applyPlayCard(st, seat, card);
  }
  return st.result.nsDelta;
}

function p95(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
}

function scoreToImp(diff) {
  const a = Math.abs(diff);
  const table = [20,50,90,130,170,220,270,320,370,430,500,600,750,900,1100,1300,1500,1750,2000,2250,2500,3000,3500,4000];
  let imp = 24;
  for (let i = 0; i < table.length; i++) {
    if (a < table[i]) { imp = i; break; }
  }
  return diff >= 0 ? imp : -imp;
}

const lat = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] };
const rng = C.makeRng(20261226);
const results = [];

for (const [lo, hi] of PAIRS) {
  let hiScoreSum = 0;
  let hiImpSum = 0;
  let wins = 0;
  let ties = 0;
  for (let b = 0; b < BOARDS_PER_PAIR; b++) {
    const deck = C.shuffleDeck(rng);
    const hands = C.dealHandsFromDeck(deck);
    const bi = C.boardInfo(b + 1, 'rotate16', null);
    // Leg A: Hi sits NS, Lo sits EW
    const sA = playHand(hands, bi.dealer, bi.vul, hi, lo, lat);
    // Leg B: Lo sits NS, Hi sits EW (exact Duplicate seat swap!)
    const sB = playHand(hands, bi.dealer, bi.vul, lo, hi, lat);
    const netHi = (sA - sB) / 2;
    const imp = scoreToImp(sA - sB);
    hiScoreSum += netHi;
    hiImpSum += imp;
    if (netHi > 0) wins++;
    else if (netHi === 0) ties++;
  }
  const avgDiff = hiScoreSum / BOARDS_PER_PAIR;
  const avgImp = hiImpSum / BOARDS_PER_PAIR;
  const winRate = (wins + ties * 0.5) / BOARDS_PER_PAIR;
  results.push({ pair: `L${hi} vs L${lo}`, avgDiff: Math.round(avgDiff), avgImp: Number(avgImp.toFixed(2)), winRate: Number((winRate * 100).toFixed(1)) });
  console.log(`  L${hi} vs L${lo}: avgScore=${avgDiff.toFixed(1)}, avgIMP=${avgImp.toFixed(2)}, boardWin=${(winRate * 100).toFixed(1)}%`);
  assert.ok(avgDiff > 0, `Calibration inversion! L${hi} did not outperform L${lo} (avgScore=${avgDiff.toFixed(1)})`);
}

// Verify P95 latencies
const p95Report = {};
for (let lv = 1; lv <= 6; lv++) {
  const val = Number(p95(lat[lv]).toFixed(1));
  p95Report['L' + lv] = val;
  const cap = lv <= 5 ? 400 : 1000;
  assert.ok(val <= cap, `Latency gate failed L${lv}: P95=${val}ms > ${cap}ms`);
}

// Verify all 10 tactical/bidding puzzles align with L6 AI
let pzPass = 0;
for (const p of C.PUZZLES) {
  const { puzzle, state } = C.loadPuzzleState(p.id);
  const vs = C.buildVisibleState(state, state.turnSeat);
  if (puzzle.type === 'bidding') {
    const rec = AI.chooseBid(vs, 6);
    assert.equal(rec, puzzle.expectedCall, `Puzzle ${p.id} bid mismatch: ${rec} != ${puzzle.expectedCall}`);
  } else {
    const card = AI.chooseCard(vs, 6);
    const okList = puzzle.acceptedCards || [puzzle.expectedCard];
    assert.ok(okList.includes(card), `Puzzle ${p.id} play mismatch: ${card}`);
  }
  pzPass++;
}

console.log(`PASS calibrate-levels: pairs=${PAIRS.length} (monotonic=OK, ${PAIRS.length * BOARDS_PER_PAIR * 2} duplicate hands), puzzles=${pzPass}/10, P95ms=${JSON.stringify(p95Report)}`);
