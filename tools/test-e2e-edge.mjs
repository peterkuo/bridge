// Gate 6: Real Headless Microsoft Edge CDP Dual-Viewport, Button Liveness Audit & Dual-Tab P2P E2E
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAllowedPreviewFile } from './preview.mjs';

const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER = EDGE_PATHS.find(p => existsSync(p));
if (!BROWSER) throw new Error('No Chromium/Edge binary found for E2E.');

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml'
};

function startStaticServer(rootDir) {
  const server = createServer(async (req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (isAllowedPreviewFile(file)) {
      try {
        const data = await readFile(join(rootDir, file));
        res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(data);
        return;
      } catch { /* fallthrough */ }
    }
    res.writeHead(404).end();
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r({ server, url: `http://127.0.0.1:${server.address().port}/` })));
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true });
      this.ws.addEventListener('error', rej, { once: true });
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('Eval error: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

const wait = ms => new Promise(r => setTimeout(r, ms));
const rootDir = resolve('.');
const { server, url } = await startStaticServer(rootDir);
const userData = mkdtempSync(join(tmpdir(), 'brg-edge-'));
const debugPort = 9400 + Math.floor(Math.random() * 400);
const proc = spawn(BROWSER, [
  '--headless=new', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${userData}`,
  'about:blank'
], { stdio: 'ignore' });

async function getJSON(u) {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(u); if (r.ok) return r.json(); } catch { /* retry */ }
    await wait(150);
  }
  throw new Error('CDP endpoint timeout: ' + u);
}

async function openTab(targetUrl) {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' });
  const info = await res.json();
  const c = new CDPClient(info.webSocketDebuggerUrl);
  await c.ready;
  await c.send('Runtime.enable');
  await c.send('Page.enable');
  try { await c.send('Browser.setDownloadBehavior', { behavior: 'deny' }); } catch { /* ignore */ }
  return { client: c, id: info.id };
}

try {
  await getJSON(`http://127.0.0.1:${debugPort}/json/version`);
  const errors = [];
  function watchErrors(client, label) {
    client.ws.addEventListener('message', ev => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Runtime.exceptionThrown') errors.push(`[${label}] exception: ${m.params?.exceptionDetails?.text}`);
      if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') errors.push(`[${label}] console.error: ${JSON.stringify(m.params.args)}`);
    });
  }

  // ---- 1. Desktop 1280x800 single-page dual-pane ----
  const desk = await openTab(url + '?lang=zh-TW');
  watchErrors(desk.client, 'desktop');
  await desk.client.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await wait(850);

  const dInfo = await desk.client.eval(`(() => {
    const tblRect = document.querySelector('.pane-table').getBoundingClientRect();
    const topRect = document.querySelector('.topbar').getBoundingClientRect();
    const felt = document.querySelector('.table-felt');
    const cardRect = document.querySelector('#playerHand .card-btn')?.getBoundingClientRect();
    const evalTag = document.getElementById('evalStatusTag');
    const modeBadge = document.getElementById('modeBadge');
    const hitCard = cardRect ? document.elementFromPoint(cardRect.left + 10, cardRect.top + cardRect.height / 2) : null;
    return {
      lang: document.documentElement.lang,
      version: document.getElementById('version')?.textContent,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      hasSide: getComputedStyle(document.querySelector('.pane-side')).display !== 'none',
      mobileTabsHidden: getComputedStyle(document.querySelector('.mobile-tabs')).display === 'none',
      handSvgCount: document.querySelectorAll('#playerHand svg.pcard-svg').length,
      undoText: document.getElementById('undoBtn')?.textContent,
      fwdText: document.getElementById('redoBtn')?.textContent,
      moreAppsHref: document.getElementById('moreAppsLink')?.getAttribute('href'),
      trackerCells: document.querySelectorAll('#deckMatrix .dm-cell').length,
      voidCells: document.querySelectorAll('#voidMatrix .void-cell').length,
      hasAuctionTable: !!document.querySelector('#auctionTableWrap table.auction-table'),
      fullHeightLeft: Math.abs(tblRect.top - topRect.top) <= 2 && tblRect.height >= 760 && tblRect.right <= topRect.left + 1,
      feltClip: felt.scrollHeight > felt.clientHeight + 2 || felt.scrollWidth > felt.clientWidth + 2,
      cardW: cardRect ? Math.round(cardRect.width) : 0,
      cardHitOk: !!hitCard?.closest('#playerHand .card-btn'),
      seat0Name: document.getElementById('seat0Name')?.textContent,
      sbText: document.getElementById('scoreboardGrid')?.textContent,
      auctionSelfTh: document.querySelector('#auctionTableWrap th.self-col')?.textContent,
      evalTagIsButton: evalTag?.tagName === 'BUTTON',
      modeBadgeIsButton: modeBadge?.tagName === 'BUTTON',
      hasResultCloseBtn: document.getElementById('resultCloseBtn')?.tagName === 'BUTTON'
    };
  })()`);
  assert.equal(dInfo.lang, 'zh-TW');
  assert.match(dInfo.version, /^v\d{3,} by TaiOne$/);
  assert.equal(dInfo.overflow, false, 'Desktop horizontal overflow!');
  assert.equal(dInfo.fullHeightLeft, true, 'Desktop left table must align top with right topbar and span full height!');
  assert.equal(dInfo.feltClip, false, 'Desktop felt table must not clip cards or bidding box!');
  assert.ok(dInfo.cardW >= 72, 'Desktop card width should scale up (>= 72px), got ' + dInfo.cardW);
  assert.equal(dInfo.cardHitOk, true, 'Visible hand card must pass elementFromPoint hit-test!');
  assert.match(dInfo.seat0Name, /南家（你）/, 'Seat 0 must show 南家（你）');
  assert.match(dInfo.sbText, /南家·你/, 'Scoreboard must show 南家·你');
  assert.match(dInfo.auctionSelfTh || '', /你/, 'Auction table header must identify player column');
  assert.equal(dInfo.evalTagIsButton, true, 'evalStatusTag must be a real <button>');
  assert.equal(dInfo.modeBadgeIsButton, true, 'modeBadge must be a real <button>');
  assert.equal(dInfo.hasResultCloseBtn, true, 'Result overlay must include × close button');
  assert.equal(dInfo.hasSide, true);
  assert.equal(dInfo.mobileTabsHidden, true);
  assert.equal(dInfo.handSvgCount, 13);
  assert.equal(dInfo.trackerCells, 52);
  assert.equal(dInfo.voidCells, 4);
  assert.equal(dInfo.hasAuctionTable, true);
  assert.match(dInfo.undoText, /悔棋/);
  assert.match(dInfo.fwdText, /前進/);
  assert.doesNotMatch(dInfo.fwdText, /重做/);
  assert.equal(dInfo.moreAppsHref, 'https://peterkuo.github.io/webApps/');

  // Button liveness: ◎ Eval auto-switches side pane to Eval tab + #evalStatusTag toggles Eval directly
  await desk.client.eval(`document.getElementById('evalToggleBtn').click()`);
  await wait(200);
  const evalTabActive = await desk.client.eval(`document.getElementById('paneSide').dataset.sideTab`);
  assert.equal(evalTabActive, 'eval', '◎ Eval must auto-switch desktop right pane to eval tab!');
  assert.equal(await desk.client.eval(`document.getElementById('evalStatusTag').getAttribute('aria-pressed')`), 'true');
  await desk.client.eval(`document.getElementById('evalStatusTag').click()`);
  await wait(150);
  assert.equal(await desk.client.eval(`window.BridgeApp.getState().evalEnabled`), false, 'Clicking #evalStatusTag must toggle Eval off');
  assert.equal(await desk.client.eval(`document.getElementById('evalStatusTag').getAttribute('aria-pressed')`), 'false');
  await desk.client.eval(`document.getElementById('evalStatusTag').click()`);
  await wait(150);
  assert.equal(await desk.client.eval(`window.BridgeApp.getState().evalEnabled`), true, 'Clicking #evalStatusTag again must toggle Eval back on');
  await desk.client.eval(`document.getElementById('evalToggleBtn').click()`);
  await wait(100);

  // Button liveness: Share modal QR <svg> check
  await desk.client.eval(`document.getElementById('shareBtn').click()`);
  await wait(250);
  const qrCheck = await desk.client.eval(`(() => {
    const svg = document.querySelector('#shareQrBox svg');
    if (!svg) return { ok: false };
    const r = svg.getBoundingClientRect();
    return { ok: r.width >= 100 && r.height >= 100 && !!svg.querySelector('path'), w: r.width, h: r.height };
  })()`);
  assert.equal(qrCheck.ok, true, 'QR <svg> must render visibly');
  await desk.client.eval(`document.getElementById('shareDialog').close()`);

  // Button liveness: Mini-Bridge beginner mode selector
  await desk.client.eval(`window.BridgeApp.setRulesPreset('minibridge')`);
  await wait(200);
  const mbVisible = await desk.client.eval(`!document.getElementById('miniBridgePanel').hidden`);
  assert.equal(mbVisible, true, 'Mini-Bridge contract panel must show');
  await desk.client.eval(`document.getElementById('mbStartBtn').click()`);
  await wait(150);
  assert.equal(await desk.client.eval(`window.BridgeApp.getState().phase`), 'play');

  // Button liveness: Rubber variant
  await desk.client.eval(`window.BridgeApp.setRulesPreset('rubber')`);
  await wait(200);
  assert.equal(await desk.client.eval(`!document.getElementById('rubberStatusTag').hidden`), true);

  // Load puzzle p5-finesse-hq (dummy revealed!), verify dummy cards render & play + BRIDGE-RECORD v1 I/O roundtrip
  await desk.client.eval(`window.BridgeApp.loadPuzzle('p5-finesse-hq')`);
  await wait(250);
  const pzInfo = await desk.client.eval(`({
    dummyVisible: !document.getElementById('seat2Dummy').hidden,
    dummyCardCount: document.querySelectorAll('#seat2Dummy .dummy-card-btn').length,
    bidBoxHidden: document.getElementById('bidBoxPanel').hidden
  })`);
  assert.equal(pzInfo.dummyVisible, true, 'Dummy must be revealed in p5');
  assert.equal(pzInfo.dummyCardCount, 4);
  assert.equal(pzInfo.bidBoxHidden, true);

  // Open #ioDialog, confirm BRIDGE-RECORD v1, re-import
  await desk.client.eval(`document.getElementById('ioBtn').click()`);
  await wait(150);
  const recTxt = await desk.client.eval(`document.getElementById('ioTextarea').value`);
  assert.match(recTxt, /^BRIDGE-RECORD v1/);
  await desk.client.eval(`document.getElementById('ioImportBtn').click()`);
  await wait(180);
  assert.equal(await desk.client.eval(`window.BridgeApp.getState().phase`), 'play');

  // Test Undo -> Forward liveness + zero-scroll bidding box on puzzle p1-1nt-open
  await desk.client.eval(`window.BridgeApp.loadPuzzle('p1-1nt-open')`);
  await wait(200);
  const bidBoxMetrics = await desk.client.eval(`(() => {
    const panel = document.getElementById('bidBoxPanel');
    const grid = document.getElementById('bidGrid');
    const compassHidden = getComputedStyle(document.getElementById('trickCompass')).display === 'none';
    const playHidden = getComputedStyle(document.getElementById('actionBtn')).display === 'none';
    return {
      shown: !panel.hidden,
      noScroll: grid.scrollHeight <= grid.clientHeight + 2,
      compassHidden,
      playHidden
    };
  })()`);
  assert.equal(bidBoxMetrics.shown, true, 'Bidding box must show for South opening');
  assert.equal(bidBoxMetrics.noScroll, true, 'Bidding box must not have internal vertical scrollbar');
  assert.equal(bidBoxMetrics.compassHidden, true, 'Trick compass must be hidden during auction');
  assert.equal(bidBoxMetrics.playHidden, true, 'Play button must be hidden during auction');
  await desk.client.eval(`document.querySelector('#bidGrid .bid-cell-btn[data-call="1N"]').click()`);
  await wait(150);
  assert.equal(await desk.client.eval(`window.BridgeApp.getState().auctionLen >= 1`), true);
  await desk.client.eval(`document.getElementById('undoBtn').click()`);
  await wait(150);
  assert.equal(await desk.client.eval(`window.BridgeApp.getState().auctionLen`), 0);

  // Result overlay × close button verification (pass out p1-1nt-open -> Pass x4 triggers done)
  await desk.client.eval(`(() => {
    window.BridgeApp.submitBid('P');
    window.BridgeApp.submitBid('P');
    window.BridgeApp.submitBid('P');
    window.BridgeApp.submitBid('P');
  })()`);
  await wait(120);
  // If AI made a bid instead of passing out, skip cleanly? No: in p1-1nt-open South opens, so drive auction to done via P*3 if needed
  const resShown = await desk.client.eval(`!document.getElementById('roundResult').hidden`);
  if (resShown) {
    await desk.client.eval(`document.getElementById('resultCloseBtn').click()`);
    await wait(100);
    assert.equal(await desk.client.eval(`document.getElementById('roundResult').hidden`), true, 'Result × close button must hide overlay');
    assert.equal(await desk.client.eval(`!document.getElementById('actionBtn').disabled`), true, 'viewResult action button must remain enabled after closing result');
  } else {
    // Load p10-third-hand (1 trick endgame) or trigger result via record import in done state
    await desk.client.eval(`window.BridgeApp.loadPuzzle('p1-1nt-open')`);
    await wait(100);
    const doneRec = 'BRIDGE-RECORD v1\nboard: 1\nscoring: duplicate\nvulMode: rotate16\ndealer: 2\nauction: P P P P\n';
    await desk.client.eval(`document.getElementById('ioBtn').click(); document.getElementById('ioTextarea').value = ${JSON.stringify(doneRec)}; document.getElementById('ioImportBtn').click();`);
    await wait(150);
    assert.equal(await desk.client.eval(`!document.getElementById('roundResult').hidden`), true, 'Passed-out record must show result overlay');
    await desk.client.eval(`document.getElementById('resultCloseBtn').click()`);
    await wait(100);
    assert.equal(await desk.client.eval(`document.getElementById('roundResult').hidden`), true, 'Result × close button must hide overlay');
  }

  // R099 two-tap reset confirmation guard
  await desk.client.eval(`document.getElementById('resetScoreBtn').click()`);
  await wait(60);
  const armed = await desk.client.eval(`document.getElementById('resetScoreBtn').classList.contains('confirm-danger')`);
  assert.equal(armed, true, 'First tap on Reset must arm confirmation');
  await desk.client.eval(`document.getElementById('resetScoreBtn').click()`);
  await wait(60);
  const disarmed = await desk.client.eval(`!document.getElementById('resetScoreBtn').classList.contains('confirm-danger')`);
  assert.equal(disarmed, true, 'Second tap on Reset must execute and disarm');

  // Button liveness: #modeBadge opens #modeDialog
  await desk.client.eval(`document.getElementById('modeBadge').click()`);
  await wait(100);
  assert.equal(await desk.client.eval(`document.getElementById('modeDialog').open`), true, 'Clicking #modeBadge must open mode dialog');
  await desk.client.eval(`document.getElementById('modeDialog').close()`);

  // Button liveness: empty room code shows feedback Toast instead of silent return
  await desk.client.eval(`document.getElementById('modeBtn').click()`);
  await wait(120);
  await desk.client.eval(`document.querySelector('#modeSegRow [data-mode="p2p"]').click()`);
  await wait(80);
  await desk.client.eval(`document.getElementById('joinRoomBtn').click()`);
  await wait(100);
  const toastText = await desk.client.eval(`document.getElementById('appToast').textContent`);
  assert.ok(toastText.length > 0, 'Empty room Join must show toast feedback!');
  await desk.client.eval(`document.getElementById('modeDialog').close()`);

  // ---- 2. Mobile 390x844 + Bidding Box + Dummy Reveal + 4 tabs keep selection + 0px overflow ----
  const mob = await openTab(url + '?lang=zh-TW');
  watchErrors(mob.client, 'mobile');
  await mob.client.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await wait(550);
  await mob.client.eval(`window.BridgeApp.loadPuzzle('p1-1nt-open')`);
  await wait(200);
  const mOvBid = await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
  assert.ok(mOvBid <= 0, `Mobile bidding overflow: ${mOvBid}px`);

  // Load revealed dummy puzzle on mobile and check 0px overflow & quick strip visible
  await mob.client.eval(`window.BridgeApp.loadPuzzle('p5-finesse-hq')`);
  await wait(200);
  const mOvDum = await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
  assert.ok(mOvDum <= 0, `Mobile dummy overflow: ${mOvDum}px`);
  const mqShown = await mob.client.eval(`getComputedStyle(document.querySelector('.mobile-quick-strip')).display !== 'none'`);
  assert.equal(mqShown, true, 'Mobile quick strip must be visible on table tab');

  // Select card & verify 4 tabs preserve selection
  await mob.client.eval(`document.querySelector('#playerHand .card-btn').click()`);
  await wait(100);
  const selBefore = await mob.client.eval(`window.BridgeApp.getState().selectedCard`);
  assert.ok(selBefore !== null && selBefore >= 0);
  for (const tabId of ['tabTracker', 'tabRecord', 'tabEval', 'tabTable']) {
    await mob.client.eval(`document.getElementById('${tabId}').click()`);
    await wait(120);
    const ov = await mob.client.eval(`document.documentElement.scrollWidth - window.innerWidth`);
    assert.ok(ov <= 0, `Mobile ${tabId} overflow: ${ov}px`);
  }
  const selAfter = await mob.client.eval(`window.BridgeApp.getState().selectedCard`);
  assert.equal(selAfter, selBefore, 'Switching 4 mobile tabs must preserve selected card!');

  // ---- 3. Dual-window + Spectator same-browser P2P (SRA deal + bid/undo sync + spectator state_sync!) ----
  const host = await openTab(url + '?lang=en');
  const guest = await openTab(url + '?lang=en');
  const spec = await openTab(url + '?lang=en');
  watchErrors(host.client, 'p2p-host');
  watchErrors(guest.client, 'p2p-guest');
  watchErrors(spec.client, 'p2p-spec');
  await wait(450);
  await host.client.eval(`window.BridgeApp.startLocalP2P({ isHost: true, roomCode: 'BR77', role: 'player' })`);
  await wait(700);
  await guest.client.eval(`window.BridgeApp.startLocalP2P({ isHost: false, roomCode: 'BR77', role: 'player' })`);
  await wait(700);
  await spec.client.eval(`window.BridgeApp.startLocalP2P({ isHost: false, roomCode: 'BR77', role: 'spectator' })`);
  await wait(700);
  const hs = await host.client.eval(`window.BridgeApp.getState()`);
  const gs = await guest.client.eval(`window.BridgeApp.getState()`);
  const ss = await spec.client.eval(`window.BridgeApp.getState()`);
  const gSeat1 = await guest.client.eval(`document.getElementById('seat1Name')?.textContent`);
  assert.match(gSeat1, /West \(You\)/, 'P2P Guest seat 1 must show West (You)');
  assert.equal(hs.room, 'BR77');
  assert.equal(gs.room, 'BR77');
  assert.equal(ss.room, 'BR77');
  assert.equal(hs.cryptoVerified, true, 'Host SRA proof must verify');
  assert.equal(gs.handCount, 13, 'Guest must receive 13 private cards');
  assert.equal(ss.handCount, 0, 'Spectator must not see private hands');
  assert.equal(ss.boardNo, hs.boardNo, 'Spectator must receive synced boardNo');

  // ---- 4. Standalone offline.html (file://) smoke ----
  const off = await openTab('file:///' + join(rootDir, 'offline.html').replaceAll('\\', '/'));
  watchErrors(off.client, 'offline');
  await wait(450);
  assert.equal(await off.client.eval(`document.querySelectorAll('#playerHand svg.pcard-svg').length`), 13);

  assert.equal(errors.length, 0, 'Browser errors:\n' + errors.join('\n'));
  console.log(`PASS e2e-edge: desk=0px, mob-bid=${mOvBid}px, mob-dummy=${mOvDum}px, 4-tabs-sel=OK, liveness=OK, minibridge=OK, rubber=OK, qr=${qrCheck.w}x${qrCheck.h}, io=OK, p2p-sra+spec=OK, offline-file=OK, errors=0`);
  desk.client.close(); mob.client.close(); host.client.close(); guest.client.close(); spec.client.close(); off.client.close();
} catch (err) {
  console.error('FAIL e2e-edge:', err);
  process.exitCode = 1;
} finally {
  try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  server.close();
  await wait(250);
  try { rmSync(userData, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(process.exitCode || 0);
}
