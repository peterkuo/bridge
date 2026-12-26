// 1,000-Game Headless Stability Stress Test for Contract Bridge
// Covers KNOWN_BUGS.md #1~#22: state machine, 52-card & zero-sum conservation,
// reqId idempotency, stale seq & controllerEpoch rejection, reconnect takeover,
// JSON serialization round-trip symmetry, cloneState priorPlayedCards preservation,
// strict per-seat/spectator isolation, standalone P2P filterForSpectator, and heap stability.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Invariants, runStressTest } from '../../webapp-kit/tools/shared-invariants.mjs';

const require = createRequire(import.meta.url);
const C = require('../bridge-core.js');
const AI = require('../bridge-ai.js');
const P2P = require('../p2p-net.js');

// ---------------------------------------------------------------------------
// Pre-flight targeted regression assertions (KNOWN_BUGS #6, #13, #15, #17, #19, #20)
// ---------------------------------------------------------------------------
{
  // #20 reject boolean/null/'' in Mini-Bridge numeric entry
  const mb = C.createRound({ rules: { scoring: 'minibridge', vulMode: 'none' }, boardNo: 1, rng: C.makeRng(7) });
  assert.throws(() => C.applyMiniBridgeContract(mb, null, 0));
  assert.throws(() => C.applyMiniBridgeContract(mb, false, 0));
  assert.throws(() => C.applyMiniBridgeContract(mb, 1, ''));
  assert.throws(() => C.applyMiniBridgeContract(mb, 1, false));
  assert.throws(() => C.applyMiniBridgeContract(mb, 1, null));
  assert.equal(C.isCallLegal(mb.auction, NaN, 'P'), false);
  assert.equal(C.isCallLegal(mb.auction, null, 'P'), false);

  // #6 cloneState preserves priorPlayedCards on endgame puzzles
  const { state: pz } = C.loadPuzzleState('p5-finesse-hq');
  assert.ok(Array.isArray(pz.priorPlayedCards) && pz.priorPlayedCards.length === 36);
  const cloned = C.cloneState(pz);
  assert.deepEqual(cloned.priorPlayedCards, pz.priorPlayedCards);
  pz.priorPlayedCards.pop();
  assert.equal(cloned.priorPlayedCards.length, 36, 'cloneState must deep-copy priorPlayedCards');

  // #15 terminal reqId/seq/controllerEpoch check BEFORE phase === 'done' throw
  const passBoard = C.createRound({ boardNo: 1, dealer: 0, vul: 'none', rng: C.makeRng(99) });
  C.applyAction(passBoard, { type: 'bid', seat: 0, call: 'P', reqId: 'p0' });
  C.applyAction(passBoard, { type: 'bid', seat: 1, call: 'P', reqId: 'p1' });
  C.applyAction(passBoard, { type: 'bid', seat: 2, call: 'P', reqId: 'p2' });
  C.applyAction(passBoard, { type: 'bid', seat: 3, call: 'P', reqId: 'p3' });
  assert.equal(passBoard.phase, 'done');
  const doneSnap = JSON.stringify(passBoard);
  assert.equal(JSON.stringify(C.applyAction(passBoard, { type: 'bid', seat: 3, call: 'P', reqId: 'p3' })), doneSnap);
  assert.equal(JSON.stringify(C.applyAction(passBoard, { type: 'bid', seat: 3, call: 'P', seq: 1 })), doneSnap);
  passBoard.controllerEpoch = 2;
  const epochSnap = JSON.stringify(passBoard);
  assert.equal(JSON.stringify(C.applyAction(passBoard, { type: 'bid', seat: 3, call: 'P', controllerEpoch: 1 })), epochSnap);
  assert.throws(() => C.applyAction(passBoard, { type: 'bid', seat: 0, call: 'P', reqId: 'new-after-done', seq: 99, controllerEpoch: 2 }));

  // #19 standalone P2P filterForSpectator without globalThis.MentalPoker
  const savedMP = globalThis.MentalPoker;
  delete globalThis.MentalPoker;
  try {
    assert.equal(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'private', d: 'x' }), null);
    assert.ok(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'public', d: 'x' }));
    assert.equal(P2P.filterForSpectator({ type: 'proof', data: {} }), null);
    assert.equal(P2P.filterForSpectator({ type: 'mp_proof', data: {} }), null);
    assert.equal(P2P.filterForSpectator({ type: 'bid', seat: 0, call: '1N', note: '16 HCP' }).note, null);
    const syn = P2P.filterForSpectator({
      type: 'state_sync',
      state: {
        phase: 'play',
        dummyRevealed: false,
        hands: [[0], [1], [2], [3]],
        initialHands: [[0], [1], [2], [3]],
        dummyHand: [2],
        showdownHands: [[0], [1], [2], [3]],
        seed: 123,
        cryptoProof: { secret: true },
        processedReqIds: ['r1']
      }
    });
    assert.equal(syn.state.seed, null);
    assert.equal(syn.state.cryptoProof, null);
    assert.equal(syn.state.initialHands, null);
    assert.equal(syn.state.dummyHand, null);
    assert.equal(syn.state.hands, null);
    assert.equal(syn.state.showdownHands, null);
    assert.equal(syn.state.processedReqIds, null);
  } finally {
    if (savedMP !== undefined) globalThis.MentalPoker = savedMP;
  }
}

// ---------------------------------------------------------------------------
// Strict per-seat & spectator isolation check tailored for Contract Bridge
// ---------------------------------------------------------------------------
function assertBridgeIsolation(state) {
  const showAll = state.phase === 'done';
  const dummySeat = state.contract && !state.contract.passedOut ? state.contract.dummy : -1;
  for (const viewer of [-1, 0, 1, 2, 3]) {
    const payload = C.sanitizeStateForPlayer(state, viewer, { showdown: showAll });
    assert.equal(payload.seed, null, 'seed leaked');
    assert.equal(payload.cryptoProof, null, 'cryptoProof leaked');
    assert.equal('processedReqIds' in payload, false, 'processedReqIds leaked');
    for (const entry of payload.auction) {
      assert.equal('note' in entry, false, 'private auction note leaked');
    }
    if (viewer === -1) {
      assert.deepEqual(payload.myHand, [], 'spectator myHand must be empty');
    } else {
      assert.equal(payload.myHand.length, state.hands[viewer].length);
    }
    const canSeeDummy = dummySeat >= 0 && (state.dummyRevealed || showAll || viewer === dummySeat);
    if (!canSeeDummy) {
      assert.equal(payload.dummyHand, null, `viewer ${viewer} leaked unrevealed dummyHand`);
    }
    for (let s = 0; s < 4; s++) {
      assert.equal(payload.handCounts[s], state.hands[s].length);
      const allowed = showAll || s === viewer || (canSeeDummy && s === dummySeat);
      if (!allowed) {
        assert.deepEqual(payload.hands[s], [], `viewer ${viewer} leaked seat ${s} hand`);
      }
      if (!showAll) {
        assert.deepEqual(payload.initialHands[s], [], `viewer ${viewer} leaked initialHands[${s}]`);
      }
    }
    if (!showAll) {
      assert.equal(payload.showdownHands, null, `viewer ${viewer} leaked showdownHands before done`);
    }
  }
}

// ---------------------------------------------------------------------------
// 1,000-Game Adapter for shared-invariants.mjs
// ---------------------------------------------------------------------------
const PUZZLE_IDS = C.PUZZLES.filter(p => p.type === 'play').map(p => p.id);
let rubberCarry = null;

const adapter = {
  createGame(seed) {
    const idx = seed - 20261226;
    if (idx >= 0 && idx % 50 === 49) {
      return C.loadPuzzleState(PUZZLE_IDS[Math.floor(idx / 50) % PUZZLE_IDS.length]).state;
    }
    const scoring = idx % 5 === 0 ? 'minibridge' : (idx % 5 === 1 ? 'rubber' : 'duplicate');
    const vulMode = idx % 3 === 0 ? 'rotate16' : (idx % 3 === 1 ? 'none' : 'both');
    const initScores = scoring === 'rubber' ? [0, 0] : [((idx % 7) - 3) * 100, -((idx % 7) - 3) * 100];
    return C.createRound({
      rules: { scoring, vulMode },
      boardNo: Math.max(1, idx + 1),
      rng: C.makeRng(seed),
      seed,
      initialMatchScores: initScores,
      rubberState: scoring === 'rubber' ? rubberCarry : null
    });
  },

  isGameOver(state) {
    return state.phase === 'done';
  },

  getCurrentActor(state) {
    if (state.phase === 'play' && state.contract && !state.contract.passedOut && state.turnSeat === state.contract.dummy) {
      return state.contract.declarer;
    }
    return state.turnSeat;
  },

  getTotalResources(state) {
    return state.matchScores[0] + state.matchScores[1];
  },

  generateRandomAction(state, _actorId, stepSeed) {
    const rng = C.makeRng(stepSeed);
    if (state.phase === 'minibridge_select') {
      const mb = state.miniBridge;
      return { type: 'minibridge', seat: state.turnSeat, level: mb.suggestedLevel, strain: mb.suggestedStrain };
    }
    if (state.phase === 'auction') {
      const legal = C.legalCalls(state.auction, state.turnSeat);
      if (state.auction.length >= 6 || rng() < 0.55) {
        return { type: 'bid', seat: state.turnSeat, call: 'P', note: 'stress-note' };
      }
      const cap = Math.min(legal.length, 6);
      return { type: 'bid', seat: state.turnSeat, call: legal[Math.floor(rng() * cap)], note: 'stress-note' };
    }
    const legal = C.legalCardsForPlay(state.hands[state.turnSeat], state.currentTrick);
    if (stepSeed % 97 === 0) {
      const viewer = state.turnSeat === state.contract.dummy ? state.contract.declarer : state.turnSeat;
      const vs = C.buildVisibleState(state, viewer);
      const card = AI.chooseCard(vs, 2);
      return { type: 'play', seat: state.turnSeat, card };
    }
    return { type: 'play', seat: state.turnSeat, card: legal[Math.floor(rng() * legal.length)] };
  },

  applyAction(state, action) {
    const next = C.cloneState(state);
    return C.applyAction(next, action);
  },

  simulateReconnectTakeover(state, actorId) {
    const next = C.cloneState(state);
    return C.applyAction(next, { type: 'reconnect_takeover', seat: actorId });
  },

  sanitizeStateForPlayer(state, viewerSeat) {
    return C.sanitizeStateForPlayer(state, viewerSeat, { showdown: state.phase === 'done' });
  },

  deriveUIState(state, viewerSeat) {
    const vs = C.buildVisibleState(state, viewerSeat);
    const known = new Set([...vs.playedCards, ...vs.myHand, ...(vs.dummyHand || [])]);
    return {
      phase: vs.phase,
      turnSeat: vs.turnSeat,
      counts: vs.handCounts,
      unseen: Math.max(0, 52 - known.size),
      hcp: C.calcHCP(vs.myHand)
    };
  },

  serialize(state) {
    return JSON.stringify(state);
  },

  deserialize(raw) {
    return JSON.parse(raw);
  },

  checkCustomInvariants(state, expectedTotal) {
    // 52-card conservation (including priorPlayedCards for endgame puzzles)
    const cards = [
      ...state.hands.flat(),
      ...state.currentTrick.map(p => p.card),
      ...state.tricks.flatMap(t => t.plays.map(p => p.card)),
      ...(state.priorPlayedCards || [])
    ];
    assert.equal(cards.length, 52, `Expected 52 cards, got ${cards.length}`);
    assert.equal(new Set(cards).size, 52, 'Duplicate card detected');
    for (const c of cards) {
      assert.ok(Number.isInteger(c) && c >= 0 && c <= 51, `Invalid card id: ${c}`);
    }

    // Tricks conservation
    assert.equal(state.tricksWon[0] + state.tricksWon[1], state.tricks.length);
    assert.ok(state.tricks.length <= state.totalTricks);

    // Zero-sum & no -0
    assert.equal(state.matchScores[0] + state.matchScores[1], expectedTotal);
    assert.equal(Object.is(state.matchScores[0], -0), false);
    assert.equal(Object.is(state.matchScores[1], -0), false);

    // Dummy reveal invariant on standard boards
    if (!state.puzzleId && state.phase === 'play' && state.tricks.length === 0 && state.currentTrick.length === 0) {
      assert.equal(state.dummyRevealed, false, 'Dummy must remain hidden before opening lead');
    }

    // Terminal result invariants
    if (state.phase === 'done') {
      assert.ok(state.result !== null, 'Terminal state missing result');
      assert.equal(state.result.nsDelta + state.result.ewDelta, 0);
      assert.equal(Object.is(state.result.nsDelta, -0), false);
      assert.equal(Object.is(state.result.ewDelta, -0), false);
      assert.equal(state.currentTrick.length, 0);
    }

    // Strict per-seat & spectator isolation check periodically
    if ((state.seq || 0) % 5 === 0 || state.phase === 'done') {
      assertBridgeIsolation(state);
    }
  },

  cleanup(state) {
    if (state.rules.scoring === 'rubber' && state.rubberState) {
      rubberCarry = state.rubberState.rubberOver ? null : state.rubberState;
    }
    if (state.boardNo % 100 === 0 && globalThis.gc) globalThis.gc();
  }
};

runStressTest(adapter, {
  games: 1000,
  maxActionsPerGame: 160,
  baseSeed: 20261226,
  allowedStates: ['minibridge_select', 'auction', 'play', 'done'],
  allowNegativeChips: true,
  maxHeapGrowthMB: 50,
  secretKeys: ['hands', 'initialHands', 'myHand', 'dummyHand', 'showdownHands', 'seed', 'cryptoProof', 'proof', 'deck', 'wall', 'stock', 'holeCards', 'hand', 'processedReqIds'],
  label: 'bridge'
});
