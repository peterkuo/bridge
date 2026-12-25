// Gate 2: Property-Based Invariants, Illegal Bid/Play Guards, Strict AI Vision Isolation & Dummy Reveal
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../bridge-core.js');
const AI = require('../bridge-ai.js');
const PC = require('../poker-cards.js');

const rng = C.makeRng(90909);

// 1. Auction legality edge cases (X / XX / insufficient bids / passed-out / first bidder declarer)
{
  const s = C.createRound({ boardNo: 1, dealer: 0, vul: 'none', rng });
  assert.equal(C.isCallLegal(s.auction, 0, 'X'), false, 'Cannot double with no bid');
  assert.equal(C.isCallLegal(s.auction, 0, 'XX'), false, 'Cannot redouble with no bid');
  C.applyBid(s, 0, '1H');
  assert.equal(C.isCallLegal(s.auction, 1, '1D'), false, 'Insufficient bid 1D over 1H');
  assert.equal(C.isCallLegal(s.auction, 1, '1H'), false, 'Insufficient bid 1H over 1H');
  assert.equal(C.isCallLegal(s.auction, 2, 'X'), false, 'Cannot double own partnership contract!');
  assert.equal(C.isCallLegal(s.auction, 0, 'X'), false, 'Cannot double own contract!');
  assert.equal(C.isCallLegal(s.auction, 1, 'X'), true, 'Opponent can double 1H');
  C.applyBid(s, 1, 'X');
  assert.equal(C.isCallLegal(s.auction, 2, 'X'), false, 'Cannot double a double');
  assert.equal(C.isCallLegal(s.auction, 2, 'XX'), true, 'Declaring side can redouble X');
  C.applyBid(s, 2, 'XX');
  assert.equal(C.isCallLegal(s.auction, 3, 'XX'), false, 'Cannot redouble a redouble');
  assert.equal(C.isCallLegal(s.auction, 3, 'X'), false, 'Opponent cannot double XX');
  C.applyBid(s, 3, 'P');
  C.applyBid(s, 0, 'P');
  C.applyBid(s, 1, 'P');
  assert.equal(s.phase, 'play');
  assert.equal(s.contract.doubled, 2);
  assert.equal(s.contract.declarer, 0);
  assert.equal(s.contract.dummy, 2);
  assert.equal(s.contract.leader, 1);

  // Declarer first-bidder rule when North bids 1S and South jumps to 4S -> North is declarer!
  const s2 = C.createRound({ boardNo: 1, dealer: 2, vul: 'none', rng });
  C.applyBid(s2, 2, '1S');
  C.applyBid(s2, 3, 'P');
  C.applyBid(s2, 0, '4S');
  C.applyBid(s2, 1, 'P');
  C.applyBid(s2, 2, 'P');
  C.applyBid(s2, 3, 'P');
  assert.equal(s2.contract.declarer, 2, 'North bid Spades first -> North must be declarer!');
  assert.equal(s2.contract.dummy, 0, 'South must be dummy!');
  assert.equal(s2.contract.leader, 3, 'East (LHO of North) leads!');

  // Passed-out after 4 consecutive passes
  const s3 = C.createRound({ boardNo: 1, dealer: 0, vul: 'both', rng });
  for (let i = 0; i < 4; i++) C.applyBid(s3, i, 'P');
  assert.equal(s3.phase, 'done');
  assert.equal(s3.contract.passedOut, true);
  assert.equal(s3.result.nsDelta, 0);
  assert.equal(s3.result.ewDelta, 0);
}

// 2. Deck conservation, Strict AI Vision Isolation & Undo Symmetry over 120 random rounds
for (let r = 0; r < 120; r++) {
  const st = C.createRound({ boardNo: r + 1, rng });
  // Conservation check: 52 unique cards
  const all = new Set(st.hands.flat());
  assert.equal(all.size, 52);
  for (const id of all) assert.ok(id >= 0 && id <= 51);

  // Verify Undo/Snapshot symmetry during auction & play
  const snap0 = C.cloneState(st);
  const firstCall = AI.chooseBid(C.buildVisibleState(st, st.turnSeat), 4);
  C.applyBid(st, st.turnSeat, firstCall);
  assert.equal(snap0.auction.length, 0);
  assert.equal(st.auction.length, 1);

  while (st.phase === 'auction') {
    const vs = C.buildVisibleState(st, st.turnSeat);
    // Strict vision isolation: NO hidden hands exposed!
    assert.equal('hands' in vs, false);
    assert.equal('initialHands' in vs, false);
    assert.equal(vs.dummyHand, null);
    assert.equal(vs.showdownHands, null);
    const call = AI.chooseBid(vs, (r % 6) + 1);
    assert.ok(C.isCallLegal(st.auction, st.turnSeat, call), 'AI chose illegal call: ' + call);
    C.applyBid(st, st.turnSeat, call);
  }

  if (st.phase === 'play') {
    // Before opening lead: spectator and defenders MUST NOT see dummy hand!
    const preLeaderVs = C.buildVisibleState(st, st.contract.leader);
    const preSpecVs = C.buildVisibleState(st, -1);
    assert.equal(preLeaderVs.dummyHand, null, 'Opening leader must NOT see dummy before leading!');
    assert.equal(preSpecVs.dummyHand, null, 'Spectator must NOT see dummy before opening lead!');
    assert.deepEqual(preSpecVs.myHand, [], 'Spectator must have empty hand!');

    while (st.phase === 'play') {
      const seat = st.turnSeat;
      const isDummyTurn = seat === st.contract.dummy;
      const viewer = isDummyTurn ? st.contract.declarer : seat;
      const vs = C.buildVisibleState(st, viewer);
      assert.equal('hands' in vs, false);
      if (st.dummyRevealed) {
        assert.ok(Array.isArray(vs.dummyHand), 'Dummy must be revealed after opening lead!');
      }
      const before = C.cloneState(st);
      const card = AI.chooseCard(vs, (r % 6) + 1);
      C.applyPlayCard(st, seat, card);

      // Verify card conservation at every single ply
      const remaining = st.hands.flat().concat(st.currentTrick.map(p => p.card), st.tricks.flatMap(t => t.plays.map(p => p.card)));
      assert.equal(new Set(remaining).size, 52);
      assert.equal(remaining.length, 52);

      // Verify cloneState (Undo basis) remained untouched
      assert.equal(before.hands.flat().length, st.hands.flat().length + 1);
    }
  }
  assert.equal(st.phase, 'done');
  assert.throws(() => C.applyPlayCard(st, 0, 0), 'Terminal state must reject further plays!');
  assert.throws(() => C.applyBid(st, 0, 'P'), 'Terminal state must reject further bids!');
}

// 3. Puzzle card sanity & 52-card codec check
const seenCodes = new Set();
for (let id = 0; id < 52; id++) {
  const code = PC.cardCode(id);
  assert.ok(!seenCodes.has(code));
  seenCodes.add(code);
  assert.equal(PC.parseCard(code), id);
}
for (const p of C.PUZZLES) {
  const all = p.hands.flat();
  assert.equal(new Set(all).size, all.length, 'Duplicate card in puzzle ' + p.id);
}

console.log('PASS properties: auction-rules=OK, 120-rounds-conservation=OK, zero-peek=OK, terminal-lock=OK, puzzles-unique=OK');
