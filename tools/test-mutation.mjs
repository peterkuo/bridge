// Gate 4: Isolated Targeted Mutation Testing (12 P0/P1 mutants — requires 100% KILLED)
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

const root = resolve('.');
const baseCore = readFileSync(join(root, 'bridge-core.js'), 'utf8');
const baseAI = readFileSync(join(root, 'bridge-ai.js'), 'utf8');
const basePC = readFileSync(join(root, 'poker-cards.js'), 'utf8');
const baseMP = readFileSync(join(root, 'mental-poker.js'), 'utf8');
const baseP2P = readFileSync(join(root, 'p2p-net.js'), 'utf8');

const mutants = [
  { id: 'M01_NT_BASE_30', file: 'bridge-core.js', from: '40 + (level - 1) * 30', to: '30 + (level - 1) * 30', test: 'test-differential.mjs' },
  { id: 'M02_NT_OVERTRICK_40', file: 'bridge-core.js', from: 'delta * ((strain === 0 || strain === 1) ? 20 : 30)', to: 'delta * (strain === 4 ? 40 : (strain <= 1 ? 20 : 30))', test: 'test-differential.mjs' },
  { id: 'M03_SLAM_SMALL_BONUS', file: 'bridge-core.js', from: "level === 6 ? (vul ? 750 : 500)", to: "level === 6 ? (vul ? 700 : 450)", test: 'test-differential.mjs' },
  { id: 'M04_INSULT_MISSING', file: 'bridge-core.js', from: 'const insultBonus = doubled === 2 ? 100 : (doubled === 1 ? 50 : 0);', to: 'const insultBonus = 0;', test: 'test-differential.mjs' },
  { id: 'M05_DBL_NV_UNDER2', file: 'bridge-core.js', from: 'else if (under === 2) penalty = 300;', to: 'else if (under === 2) penalty = 200;', test: 'test-differential.mjs' },
  { id: 'M06_RDBL_MULT', file: 'bridge-core.js', from: 'if (doubled === 2) penalty *= 2;', to: 'if (doubled === 2) penalty *= 3;', test: 'test-differential.mjs' },
  { id: 'M07_DECLARER_LAST_BIDDER', file: 'bridge-core.js', from: 'if (firstStrainBidder[t][c.strain] === -1) firstStrainBidder[t][c.strain] = seat;', to: 'firstStrainBidder[t][c.strain] = seat;', test: 'test-properties.mjs' },
  { id: 'M08_DOUBLE_OWN_TEAM', file: 'bridge-core.js', from: 'return info.lastBid !== null && info.doubled === 0 && teamOf(info.lastBid.seat) !== teamOf(seat);', to: 'return info.lastBid !== null && info.doubled === 0;', test: 'test-properties.mjs' },
  { id: 'M09_DUMMY_NO_REVEAL', file: 'bridge-core.js', from: 'state.dummyRevealed = true;', to: 'state.dummyRevealed = false;', test: 'test-properties.mjs' },
  { id: 'M10_PASSOUT_3_PASS', file: 'bridge-core.js', from: 'const passedOut = auction.length === 4 && !lastBid && passRun === 4;', to: 'const passedOut = auction.length === 3 && !lastBid && passRun === 3;', test: 'test-properties.mjs' },
  { id: 'M11_PEEK_HANDS_LEAK', file: 'bridge-core.js', from: 'dummyHand: canSeeDummy ? state.hands[dummySeat].slice() : null,', to: 'dummyHand: dummySeat >= 0 ? state.hands[dummySeat].slice() : null,', test: 'test-properties.mjs' },
  { id: 'M12_SKIP_FOLLOW_SUIT', file: 'bridge-core.js', from: 'return follow.length > 0 ? follow : hand.slice();', to: 'return hand.slice();', test: 'test-differential.mjs' }
];

let killed = 0;
for (const m of mutants) {
  const dir = mkdtempSync(join(tmpdir(), 'brg-mut-'));
  try {
    const mutated = baseCore.replace(m.from, m.to);
    assert.notEqual(mutated, baseCore, `Mutant pattern missing: ${m.id}`);
    writeFileSync(join(dir, 'bridge-core.js'), mutated);
    writeFileSync(join(dir, 'bridge-ai.js'), baseAI);
    writeFileSync(join(dir, 'poker-cards.js'), basePC);
    writeFileSync(join(dir, 'mental-poker.js'), baseMP);
    writeFileSync(join(dir, 'p2p-net.js'), baseP2P);
    writeFileSync(join(dir, m.test), readFileSync(join(root, 'tools', m.test), 'utf8')
      .replaceAll("'../", "'./"));
    let survived = false;
    try {
      execFileSync(process.execPath, [join(dir, m.test)], { stdio: 'pipe', timeout: 25000 });
      survived = true;
    } catch {
      killed++;
    }
    assert.equal(survived, false, `Mutant SURVIVED: ${m.id}`);
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

console.log(`PASS mutation: ${killed}/${mutants.length} KILLED (100%)`);
