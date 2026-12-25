// Gate 5: Mental Poker 257-bit SRA + Dummy 13-Card Key Reveal + Spectator Zero-Leak + P2P Adversarial Tests
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MP = require('../mental-poker.js');
const C = require('../bridge-core.js');
const P2P = require('../p2p-net.js');

const PLAYERS = ['S', 'W', 'N', 'E'];

// 1. Full 4-player SRA 13-card deal + opening lead -> dummy public key reveal -> post-round verification
const round = MP.runFullProtocol(PLAYERS, { deckSize: 52, handSize: 13 });
const hands = round.dealHands();
const allDealt = PLAYERS.flatMap(p => hands[p]);
assert.equal(allDealt.length, 52);
assert.equal(new Set(allDealt).size, 52, 'SRA deal must yield 52 distinct cards');

// Simulate Bridge dummy reveal (North=idx 2 is Dummy): all 4 players release keys ONLY for dummy's 13 slots
const dummySlots = round.plan.hands['N'];
assert.equal(dummySlots.length, 13);
const dummyBundles = round.participants.map(p => C.releaseDummyKeyBundle(p, dummySlots));
const lookup = MP.buildCardLookup(52);
const unsealedDummy = C.unsealDummyHand(MP, round.relockedDeck, dummySlots, dummyBundles, lookup);
assert.deepEqual(unsealedDummy, hands['N'], 'Unsealed dummy 13 cards MUST match North dealt hand identically!');

// Verify that West/East keys for North do NOT leak South/West/East private slots
assert.equal(dummyBundles[0].slots.every(s => !round.plan.hands['S'].includes(s)), true);
assert.equal(dummyBundles[0].slots.every(s => !round.plan.hands['W'].includes(s)), true);
assert.equal(dummyBundles[0].slots.every(s => !round.plan.hands['E'].includes(s)), true);

// 2. Post-round full proof bundle verification
const proof = round.buildProofBundle();
const verified = MP.verifyProofBundle(proof);
assert.equal(verified.ok, true, 'Honest proof bundle must verify!');
assert.equal(verified.deckOrder.length, 52);

// 3. Adversarial tampering detection (shuffle tamper, relock tamper, forged key)
const badShuffle = structuredClone(proof);
badShuffle.shuffleTranscript[1][0] = badShuffle.shuffleTranscript[1][1];
assert.equal(MP.verifyProofBundle(badShuffle).ok, false, 'Shuffle tampering MUST be detected!');

const badRelock = structuredClone(proof);
badRelock.relockTranscript[2][5] = badRelock.relockTranscript[2][6];
assert.equal(MP.verifyProofBundle(badRelock).ok, false, 'Relock tampering MUST be detected!');

const badKey = structuredClone(proof);
badKey.participants[0].cardKeys[0].d = '3';
assert.equal(MP.verifyProofBundle(badKey).ok, false, 'Forged decrypt key MUST be detected!');

// 4. Key handover for voluntary leave (AI takes over cleanly)
const pSouth = round.participants[0];
const southSlots = round.plan.hands['S'].slice(0, 5);
const bundle = MP.exportRemainingKeys(pSouth, southSlots);
const cloneP = { deckSize: 52, cardKeys: Array.from({ length: 52 }, () => ({ e: null, d: null })) };
MP.importSeatKeys(cloneP, bundle);
for (const sl of southSlots) assert.equal(cloneP.cardKeys[sl].d, pSouth.cardKeys[sl].d);

// 5. P2P prefix, spectator zero-leak filter, room code normalization
assert.equal(P2P.PEER_PREFIX, 'taione-brg-');
assert.equal(P2P.MAX_SPECTATORS, 8);
assert.equal(P2P.RECONNECT_WINDOW_MS, 90000);
assert.equal(P2P.normalizeRoomCode('ab-34!'), 'AB34');

assert.equal(P2P.filterForSpectator({ type: 'private_hand', cards: [0, 1] }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_hand_private', hand: [1, 2] }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_key_handover', keys: {} }), null);
assert.equal(P2P.filterForSpectator({ type: 'dummy_key_bundle', keys: {} }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'private', d: 'abc' }), null);
assert.ok(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'public', d: 'abc' }));
const hiddenDummySync = P2P.filterForSpectator({ type: 'state_sync', state: { dummyRevealed: false, dummyHand: [1, 2, 3], hands: [[0]] } });
assert.equal(hiddenDummySync.state.dummyHand, null, 'Spectator sync MUST strip dummyHand before opening lead!');
assert.equal(hiddenDummySync.state.hands, null, 'Spectator sync MUST strip hands!');
const revealedSync = P2P.filterForSpectator({ type: 'state_sync', state: { dummyRevealed: true, dummyHand: [1, 2, 3] } });
assert.deepEqual(revealedSync.state.dummyHand, [1, 2, 3], 'After opening lead, spectator MAY see revealed dummy!');

// 6. Replay/duplicate msgId rejection in PeerTransport
const t = new P2P.PeerTransport({ mode: 'local', roomCode: 'BR99', isHost: true });
assert.equal(t._markSeen({ msgId: 'dup-1' }), true);
assert.equal(t._markSeen({ msgId: 'dup-1' }), false, 'Duplicate msgId must be rejected!');
t.close();

console.log('PASS crypto-p2p: sra-52-deal=OK, dummy-13-key-reveal=OK, tamper-3/3-caught=OK, handover=OK, prefix=taione-brg-, spec-zero-leak=OK');
