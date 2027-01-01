/*
 * Contract Bridge Web App Controller.
 * Strictly zero dead controls, full Undo/Forward symmetry, AI consent-free undo / human consent undo,
 * SAYC Bidding Box, Dummy reveal & declarer control, 4x13 card tracker, Evaluation auto-tab,
 * Mental Poker SRA dummy-key P2P flow, pass-and-play curtain, QR share, and BRIDGE-RECORD v1 I/O.
 * MIT License (c) 2026 TaiOne.
 */
'use strict';

(() => {
  const C = window.BridgeCore;
  const AI = window.BridgeAI;
  const PC = window.PokerCards;
  const MP = window.MentalPoker;

  const STORE_STATE = 'bridge:v1:state';
  const STORE_LANG = 'bridge:v1:lang';

  // Safe browser storage wrapper (handles private mode / quota errors)
  function storeGet(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }
  function storeSet(key, val) {
    try { localStorage.setItem(key, val); } catch { /* ignore quota */ }
  }
  function storeRemove(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }

  // ---- Persistent Settings & Separated Solo/Multi Scoreboards ----
  const defaultPrefs = {
    schemaVersion: 1,
    level: 4,
    felt: 'pine',
    shellTheme: 'warm',
    shellCustomColor: '#e6dfd3',
    sideWidth: 344,
    fourColor: false,
    rules: { scoring: 'duplicate', vulMode: 'rotate16' },
    assistPolicy: 'off', // 'off' | 'all' | 'seat0'
    statsSolo: { boards: 0, nsWins: 0, ewWins: 0, nsTotal: 0, ewTotal: 0 },
    statsMulti: { boards: 0, nsWins: 0, ewWins: 0, nsTotal: 0, ewTotal: 0 }
  };

  function loadPrefs() {
    try {
      const raw = storeGet(STORE_STATE);
      if (!raw) return structuredClone(defaultPrefs);
      const parsed = JSON.parse(raw);
      return Object.assign(structuredClone(defaultPrefs), parsed, {
        rules: C.normalizeRules(parsed.rules),
        statsSolo: Object.assign({}, defaultPrefs.statsSolo, parsed.statsSolo),
        statsMulti: Object.assign({}, defaultPrefs.statsMulti, parsed.statsMulti)
      });
    } catch {
      return structuredClone(defaultPrefs);
    }
  }

  const prefs = loadPrefs();
  function savePrefs() { storeSet(STORE_STATE, JSON.stringify(prefs)); }

  // ---- Runtime App State ----
  let lang = 'en';
  let mode = 'solo'; // 'solo' | 'local' | 'p2p'
  let seats = ['human', 'ai', 'ai', 'ai']; // 'human' | 'ai'
  let seatLevels = [4, 4, 4, 4];
  let boardNo = 1;
  let sortMode = 'suit'; // 'suit' | 'rank'
  let state = null;
  let undoStack = [];
  let redoStack = [];
  let selectedCard = null;
  let hintedCard = null;
  let evalEnabled = false;
  let evalCache = null;
  let evalCacheKey = '';
  let aiTimer = null;
  let resultHiddenForReview = false;
  let reviewTrickIdx = -1;
  let resetConfirmArmed = false;
  let resetConfirmTimer = null;
  let pendingUndoReq = null;
  let activePuzzle = null;
  let rubberCarry = null;
  let declarerTakeover = false; // allows South human to play North AI's declarer hands if desired
  let pendingCurtainSeat = -1;
  let revealedForSeat = -1;
  let moveLogItems = [];
  let toastTimer = null;
  let controllerEpoch = 0;
  let actionSeq = 0;
  let pendingAction = false;
  let lastRecordedResult = null;
  let lastReqCounter = 0;

  // P2P state
  let p2p = null;
  let p2pRole = 'player';
  let p2pMySeat = 0;
  let p2pPeers = new Map();
  let p2pTokenToSeat = new Map();
  let p2pRoomCode = '';
  let p2pCryptoVerified = false;
  let p2pDummyKeysOpen = false;
  let p2pLastRoundObj = null;
  let p2pReconnectTimers = new Map();
  let p2pSyncedSeq = -1;

  function nextReqId(prefix) {
    return (prefix || 'act') + ':' + (++lastReqCounter) + ':' + Date.now().toString(36);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function cleanup(opts) {
    const o = opts || {};
    clearTimeout(aiTimer);
    aiTimer = null;
    clearTimeout(toastTimer);
    toastTimer = null;
    clearTimeout(resetConfirmTimer);
    resetConfirmTimer = null;
    resetConfirmArmed = false;
    pendingUndoReq = null;
    evalCache = null;
    evalCacheKey = '';
    for (const timer of p2pReconnectTimers.values()) clearTimeout(timer);
    p2pReconnectTimers.clear();
    controllerEpoch += 1;
    pendingAction = false;
    if (o.closeP2P && p2p) {
      const oldP2P = p2p;
      p2p = null;
      if (o.voluntary) oldP2P.leaveVoluntarily();
      else oldP2P.close();
      p2pPeers.clear();
      p2pTokenToSeat.clear();
      p2pLastRoundObj = null;
      p2pCryptoVerified = false;
      p2pDummyKeysOpen = false;
    }
    if (o.resetMode) {
      mode = 'solo';
      seats = ['human', 'ai', 'ai', 'ai'];
      p2pRoomCode = '';
      if ($('p2pRoomInfo')) $('p2pRoomInfo').hidden = true;
      if ($('p2pLeaveRow')) $('p2pLeaveRow').hidden = true;
    }
  }

  function syncP2PState() {
    if (!p2p?.isHost || !state) return;
    const isShowdown = state.phase === 'done';
    for (const [pid, meta] of p2pPeers) {
      const viewerSeat = meta.role === 'player' && Number.isInteger(meta.seat) ? meta.seat : -1;
      const sanitized = C.sanitizeStateForPlayer(state, viewerSeat, { showdown: isShowdown });
      p2p.sendTo(pid, {
        type: 'state_sync',
        state: sanitized,
        cryptoVerified: p2pCryptoVerified
      });
    }
  }

  // ---- DOM Helpers ----
  const $ = id => document.getElementById(id);
  const t = (key, vars) => {
    const dict = messages[lang] || messages.en;
    let s = dict[key] ?? messages.en[key] ?? '';
    if (vars) {
      for (const [k, v] of Object.entries(vars)) s = s.replaceAll('{' + k + '}', String(v));
    }
    return s;
  };

  function toast(msg) {
    const el = $('appToast');
    if (!el) return;
    el.textContent = msg;
    try {
      if (typeof el.showPopover === 'function') {
        if (el.matches(':popover-open')) el.hidePopover();
        el.showPopover();
      } else {
        el.hidden = false;
      }
    } catch {
      el.hidden = false;
    }
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      try {
        if (typeof el.hidePopover === 'function' && el.matches(':popover-open')) el.hidePopover();
      } catch { /* ignore */ }
    }, 2000);
  }

  function applyBoldMarkdown(el, text) {
    el.textContent = '';
    const parts = String(text || '').split(/(\*\*[^*]+\*\*)/g);
    for (const part of parts) {
      if (part.startsWith('**') && part.endsWith('**')) {
        const b = document.createElement('strong');
        b.textContent = part.slice(2, -2);
        el.append(b);
      } else if (part) {
        el.append(document.createTextNode(part));
      }
    }
  }

  // ---- Language Management ----
  function resolveInitialLang() {
    const params = new URLSearchParams(location.search);
    const qLang = params.get('lang');
    if (qLang && messages[qLang]) return qLang;
    const saved = storeGet(STORE_LANG);
    if (saved && messages[saved]) return saved;
    return detectLanguage(navigator.languages, navigator.language);
  }

  function buildLanguageSelect() {
    const sel = $('language');
    sel.replaceChildren();
    const autoOpt = document.createElement('option');
    autoOpt.value = 'auto';
    autoOpt.textContent = t('auto');
    sel.append(autoOpt);
    for (const [code, dict] of Object.entries(messages)) {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = dict.name;
      sel.append(opt);
    }
    const saved = storeGet(STORE_LANG);
    sel.value = saved && messages[saved] ? saved : 'auto';
  }

  function applyLanguage(newLang) {
    lang = messages[newLang] ? newLang : 'en';
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = t('appTitle');
    const verEl = $('version');
    if (verEl && typeof RELEASE === 'string') verEl.textContent = RELEASE + ' by TaiOne';
    if ($('resultCloseBtn')) $('resultCloseBtn').setAttribute('aria-label', t('close'));
    const swatchKeys = {
      warm: 'shellWarm', parchment: 'shellParchment', moss: 'shellMoss',
      stone: 'shellStone', pineDark: 'shellPineDark', walnut: 'shellWalnut'
    };
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      const label = t(swatchKeys[btn.dataset.swatch] || 'shellWarm');
      if (label) { btn.setAttribute('aria-label', label); btn.title = label; }
    });
    const shellGrp = $('helpShellSwatches');
    if (shellGrp) shellGrp.setAttribute('aria-label', t('shellTheme'));
    const customInp = $('helpShellColor');
    if (customInp) customInp.setAttribute('aria-label', t('shellCustom'));
    const customWrap = customInp?.closest('.shell-swatch-custom');
    if (customWrap) customWrap.title = t('shellCustom');

    for (const el of document.querySelectorAll('[data-text]')) {
      const key = el.dataset.text;
      const val = t(key);
      if (el.closest('.help-sections')) applyBoldMarkdown(el, val);
      else el.textContent = val;
    }
    buildLanguageSelect();
    buildLevelSelect();
    renderAll();
  }

  function buildLevelSelect() {
    const sel = $('levelSelect');
    sel.replaceChildren();
    for (let n = 1; n <= 6; n++) {
      const opt = document.createElement('option');
      opt.value = String(n);
      opt.textContent = t('aiLevel', { n });
      sel.append(opt);
    }
    sel.value = String(prefs.level);
  }

  const SHELL_PRESETS = {
    warm: { tone: 'light', bg: '#f4f1e8' },
    parchment: { tone: 'light', bg: '#ded8ca' },
    moss: { tone: 'light', bg: '#d1ddd5' },
    stone: { tone: 'light', bg: '#d7dcd9' },
    pineDark: { tone: 'dark', bg: '#17211d' },
    walnut: { tone: 'dark', bg: '#1e1b18' }
  };
  const SHELL_CUSTOM_VARS = ['--bg', '--surface', '--surface-2', '--line', '--ink', '--muted', '--accent', '--accent-ink', '--danger'];
  function parseHexColor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
  }
  function mixRgb(a, b, r) {
    return [a[0] + (b[0] - a[0]) * r, a[1] + (b[1] - a[1]) * r, a[2] + (b[2] - a[2]) * r];
  }
  function relLum(rgb) {
    const f = c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }
  function contrastRatio(a, b) {
    const l1 = relLum(a), l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function applyShellTheme() {
    const root = document.documentElement;
    const theme = prefs.shellTheme || 'warm';
    const customHex = parseHexColor(prefs.shellCustomColor) ? prefs.shellCustomColor : '#e6dfd3';
    for (const v of SHELL_CUSTOM_VARS) root.style.removeProperty(v);
    let metaBg = '#f4f1e8';
    if (theme === 'custom') {
      const bg = parseHexColor(customHex);
      const isDark = relLum(bg) < 0.25;
      const white = [255, 255, 255], black = [0, 0, 0];
      const surface = isDark ? mixRgb(bg, white, 0.065) : mixRgb(bg, white, relLum(bg) > 0.78 ? 0.55 : 0.28);
      const surface2 = isDark ? mixRgb(bg, white, 0.13) : mixRgb(bg, black, 0.075);
      const line = isDark ? mixRgb(bg, white, 0.26) : mixRgb(bg, black, 0.18);
      let ink = isDark ? [237, 244, 240] : [22, 24, 21];
      if (contrastRatio(ink, bg) < 7 || contrastRatio(ink, surface) < 7) {
        ink = contrastRatio(white, bg) >= contrastRatio(black, bg) ? white : black;
      }
      const tone = relLum(ink) > 0.5 ? 'dark' : 'light';
      let muted = mixRgb(ink, surface, 0.28);
      if (contrastRatio(muted, surface) < 4.8) muted = mixRgb(ink, surface, 0.16);
      root.dataset.shell = 'custom';
      root.dataset.themeTone = tone;
      root.style.setProperty('--bg', rgbToHex(bg));
      root.style.setProperty('--surface', rgbToHex(surface));
      root.style.setProperty('--surface-2', rgbToHex(surface2));
      root.style.setProperty('--line', rgbToHex(line));
      root.style.setProperty('--ink', rgbToHex(ink));
      root.style.setProperty('--muted', rgbToHex(muted));
      root.style.setProperty('--accent', tone === 'dark' ? '#83d4ad' : '#284a3b');
      root.style.setProperty('--accent-ink', tone === 'dark' ? '#102019' : '#f7f4ec');
      root.style.setProperty('--danger', tone === 'dark' ? '#ff8a80' : '#a8261c');
      metaBg = rgbToHex(bg);
    } else {
      const preset = SHELL_PRESETS[theme] || SHELL_PRESETS.warm;
      root.dataset.shell = SHELL_PRESETS[theme] ? theme : 'warm';
      root.dataset.themeTone = preset.tone;
      metaBg = preset.bg;
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', metaBg);
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      const on = btn.dataset.swatch === (SHELL_PRESETS[theme] ? theme : (theme === 'custom' ? '' : 'warm'));
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', String(on));
    });
    const customInp = $('helpShellColor');
    if (customInp) customInp.value = customHex;
    const customWrap = customInp?.closest('.shell-swatch-custom');
    if (customWrap) customWrap.classList.toggle('active', theme === 'custom');
  }
  function clampSideWidth(w) {
    const maxW = Math.min(640, Math.max(300, Math.round(window.innerWidth * 0.5)));
    return Math.max(300, Math.min(maxW, Math.round(Number(w) || 344)));
  }
  function applySideWidth(w) {
    const clamped = clampSideWidth(w);
    document.documentElement.style.setProperty('--side-w', clamped + 'px');
    const rz = $('paneResizer');
    if (rz) {
      rz.setAttribute('aria-valuenow', String(clamped));
      rz.setAttribute('aria-valuemax', String(Math.min(640, Math.max(300, Math.round(window.innerWidth * 0.5)))));
    }
    return clamped;
  }
  function initPaneResizer() {
    applySideWidth(prefs.sideWidth || 344);
    const rz = $('paneResizer');
    if (!rz) return;
    let dragging = false, startX = 0, startW = 344;
    rz.addEventListener('pointerdown', ev => {
      if (window.innerWidth < 960) return;
      dragging = true; startX = ev.clientX; startW = clampSideWidth(prefs.sideWidth || 344);
      rz.classList.add('dragging'); rz.setPointerCapture?.(ev.pointerId); ev.preventDefault();
    });
    rz.addEventListener('pointermove', ev => {
      if (!dragging) return;
      const isRtl = document.documentElement.dir === 'rtl';
      prefs.sideWidth = applySideWidth(startW + (isRtl ? (ev.clientX - startX) : (startX - ev.clientX)));
    });
    const endDrag = () => { if (!dragging) return; dragging = false; rz.classList.remove('dragging'); savePrefs(); };
    rz.addEventListener('pointerup', endDrag);
    rz.addEventListener('pointercancel', endDrag);
    rz.addEventListener('dblclick', () => { prefs.sideWidth = applySideWidth(344); savePrefs(); });
    rz.addEventListener('keydown', ev => {
      const step = ev.shiftKey ? 32 : 16;
      const isRtl = document.documentElement.dir === 'rtl';
      let next = null;
      if (ev.key === 'ArrowLeft') next = (prefs.sideWidth || 344) + (isRtl ? -step : step);
      else if (ev.key === 'ArrowRight') next = (prefs.sideWidth || 344) + (isRtl ? step : -step);
      else if (ev.key === 'Home') next = 344;
      if (next != null) { ev.preventDefault(); prefs.sideWidth = applySideWidth(next); savePrefs(); }
    });
    window.addEventListener('resize', () => { if (window.innerWidth >= 960) applySideWidth(prefs.sideWidth || 344); });
  }

  function applyAppearance() {
    document.documentElement.dataset.felt = prefs.felt || 'pine';
    if ($('feltSelect')) $('feltSelect').value = prefs.felt || 'pine';
    if ($('helpFeltSelect')) $('helpFeltSelect').value = prefs.felt || 'pine';
    if ($('helpAiSpeedSelect')) $('helpAiSpeedSelect').value = prefs.aiSpeed || 'normal';
    if ($('fourColorToggle')) $('fourColorToggle').checked = Boolean(prefs.fourColor);
    if ($('helpFourColor')) $('helpFourColor').checked = Boolean(prefs.fourColor);
    applyShellTheme();
  }

  // ---- Turn & Human Control Logic ----
  function isHumanSeat(seat) {
    if (mode === 'p2p') {
      if (p2pRole === 'spectator') return false;
      return seat === p2pMySeat;
    }
    return seats[seat] === 'human';
  }

  function countHumanSeats() {
    if (mode === 'p2p') return Math.max(1, p2pPeers.size + (p2pRole === 'player' ? 1 : 0));
    return seats.filter(s => s === 'human').length;
  }

  function isPassAndPlay() {
    return mode === 'local' && seats.filter(s => s === 'human').length >= 2;
  }

  function getActiveViewerSeat() {
    if (mode === 'p2p') return p2pRole === 'spectator' ? -1 : p2pMySeat;
    if (isPassAndPlay()) {
      const turn = state.turnSeat;
      if (state.phase === 'play' && state.contract && turn === state.contract.dummy) {
        return isHumanSeat(state.contract.declarer) ? state.contract.declarer : turn;
      }
      return isHumanSeat(turn) ? turn : seats.indexOf('human');
    }
    return 0;
  }

  function canHumanActNow() {
    if (!state || state.phase === 'done') return false;
    if (mode === 'p2p' && p2pRole === 'spectator') return false;
    if (state.phase === 'minibridge_select') {
      if (mode === 'p2p') return p2p?.isHost;
      return true;
    }
    const turn = state.turnSeat;
    if (state.phase === 'auction') return isHumanSeat(turn);
    if (state.phase === 'play') {
      const c = state.contract;
      if (!c) return false;
      // Dummy is ALWAYS controlled by Declarer!
      if (turn === c.dummy) {
        if (isHumanSeat(c.declarer)) return true;
        if (mode === 'solo' && c.declaringTeam === 0 && declarerTakeover) return true;
        return false;
      }
      if (isHumanSeat(turn)) return true;
      // Solo takeover when partner North AI is declarer
      if (mode === 'solo' && turn === c.declarer && c.declaringTeam === 0 && declarerTakeover) return true;
      return false;
    }
    return false;
  }

  function getActingControllerSeat() {
    if (!state || state.phase !== 'play' || !state.contract) return state?.turnSeat ?? 0;
    const turn = state.turnSeat;
    if (turn === state.contract.dummy) return state.contract.declarer;
    return turn;
  }

  function getSelfSeat() {
    if (mode === 'p2p') return p2pRole === 'player' && Number.isInteger(p2pMySeat) ? p2pMySeat : -1;
    if (mode === 'local') {
      const humans = seats.map((v, i) => v === 'human' ? i : -1).filter(i => i >= 0);
      if (humans.length === 1) return humans[0];
      return getActiveViewerSeat();
    }
    return 0;
  }

  function seatDisplayName(seat) {
    const base = t('seat' + seat);
    if (seat === getSelfSeat()) return t('seatYou', { seat: base });
    return base;
  }

  function teamDisplayName(team) {
    const base = team === 0 ? t('teamNSBase') : t('teamEWBase');
    const selfSeat = getSelfSeat();
    if (selfSeat >= 0) {
      const selfTeam = (selfSeat === 0 || selfSeat === 2) ? 0 : 1;
      if (team === selfTeam) return t('teamSelf', { team: base, seat: t('seat' + selfSeat) });
      return t('teamOpp', { team: base });
    }
    return base;
  }

  function evalAllowedNow() {
    if (mode === 'solo' || activePuzzle) return true;
    if (prefs.assistPolicy === 'all') return true;
    if (prefs.assistPolicy === 'seat0' && getActiveViewerSeat() === 0) return true;
    return false;
  }

  // ---- Snapshots / Undo / Forward ----
  function pushUndo() {
    undoStack.push({
      state: C.cloneState(state),
      log: moveLogItems.slice()
    });
    if (undoStack.length > 250) undoStack.shift();
    redoStack = [];
  }

  function hasRemoteHumanPeer() {
    if (!p2p?.isHost) return false;
    for (const meta of p2pPeers.values()) {
      if (meta.role === 'player') return true;
    }
    return false;
  }

  function performUndo() {
    if (mode === 'p2p' && p2pRole === 'spectator') {
      toast(t('notYourTurn'));
      return;
    }
    if (mode === 'p2p' && !p2p?.isHost) {
      p2p?.sendTo(p2p.hostPeerId, { type: 'undo_req', fromSeat: p2pMySeat, reqId: nextReqId('undo') });
      toast(t('waitingFor', { name: seatDisplayName(0) }));
      return;
    }
    if (!undoStack.length) {
      toast(t('nothingToUndo'));
      return;
    }
    if (mode === 'p2p' && hasRemoteHumanPeer()) {
      const reqId = nextReqId('undo');
      let targetSeat = 1;
      for (const [pid, meta] of p2pPeers.entries()) {
        if (meta.role === 'player') {
          targetSeat = meta.seat;
          p2p.sendTo(pid, { type: 'undo_req', fromSeat: p2pMySeat, reqId });
          break;
        }
      }
      pendingUndoReq = { reqId, awaitingRemote: true };
      toast(t('waitingFor', { name: seatDisplayName(targetSeat) }));
      return;
    }
    if (isPassAndPlay()) {
      openUndoConsent();
      return;
    }
    executeUndoNow();
  }

  function executeUndoNow() {
    clearTimeout(aiTimer);
    aiTimer = null;
    const wasDone = state?.phase === 'done';
    const prevSeq = Math.max(actionSeq, state?.seq || 0);
    // In solo mode, pop back until it's a human turn (or initial state)
    const steps = mode === 'solo' ? undoStack.length : 1;
    let applied = false;
    for (let i = 0; i < steps; i++) {
      if (!undoStack.length) break;
      const snap = undoStack.pop();
      redoStack.push({ state: C.cloneState(state), log: moveLogItems.slice() });
      state = snap.state;
      moveLogItems = snap.log;
      applied = true;
      if (mode !== 'solo' || canHumanActNow() || !undoStack.length) break;
    }
    selectedCard = null;
    hintedCard = null;
    resultHiddenForReview = false;
    reviewTrickIdx = -1;
    evalCache = null;
    evalCacheKey = '';
    if (applied) {
      controllerEpoch += 1;
      actionSeq = prevSeq + 1;
      state.seq = actionSeq;
      state.controllerEpoch = controllerEpoch;
      if (wasDone && state.phase !== 'done' && lastRecordedResult) {
        const b = prefs[lastRecordedResult.bucketKey];
        b.boards = Math.max(0, b.boards - 1);
        b.nsTotal -= lastRecordedResult.nsDelta;
        b.ewTotal -= lastRecordedResult.ewDelta;
        b.nsWins = Math.max(0, b.nsWins - lastRecordedResult.nsWin);
        b.ewWins = Math.max(0, b.ewWins - lastRecordedResult.ewWin);
        rubberCarry = lastRecordedResult.prevRubberCarry;
        lastRecordedResult = null;
        savePrefs();
      }
      if (mode === 'p2p' && p2p?.isHost) syncP2PState();
      toast(t('undoAccepted'));
      renderAll();
      scheduleAI();
    }
  }

  function performForward() {
    if (mode === 'p2p' && !p2p?.isHost) {
      toast(t('notYourTurn'));
      return;
    }
    if (!redoStack.length) {
      toast(t('nothingToForward'));
      return;
    }
    clearTimeout(aiTimer);
    aiTimer = null;
    const prevSeq = Math.max(actionSeq, state?.seq || 0);
    const snap = redoStack.pop();
    undoStack.push({ state: C.cloneState(state), log: moveLogItems.slice() });
    state = snap.state;
    moveLogItems = snap.log;
    controllerEpoch += 1;
    actionSeq = prevSeq + 1;
    state.seq = actionSeq;
    state.controllerEpoch = controllerEpoch;
    selectedCard = null;
    hintedCard = null;
    resultHiddenForReview = false;
    reviewTrickIdx = -1;
    evalCache = null;
    evalCacheKey = '';
    if (mode === 'p2p' && p2p?.isHost) syncP2PState();
    renderAll();
    // Resume only at the live end of solo history. Earlier positions stay paused.
    if (mode === 'solo' && !redoStack.length) scheduleAI();
  }

  function openUndoConsent(requesterSeat) {
    const dlg = $('undoReqDialog');
    const seatIdx = Number.isInteger(requesterSeat) && requesterSeat >= 0 ? requesterSeat : (getActiveViewerSeat() >= 0 ? getActiveViewerSeat() : 0);
    const actor = seatDisplayName(seatIdx);
    $('undoReqDesc').textContent = t('undoRequestDesc', { name: actor });
    if (!dlg.open) dlg.showModal();
  }

  // ---- Start Round / Puzzle / P2P Deal ----
  function startNewBoard(opts) {
    const o = opts || {};
    clearTimeout(aiTimer);
    aiTimer = null;
    controllerEpoch += 1;
    actionSeq = Math.max(actionSeq, state?.seq || 0) + 1;
    activePuzzle = null;
    selectedCard = null;
    hintedCard = null;
    resultHiddenForReview = false;
    reviewTrickIdx = -1;
    evalCache = null;
    evalCacheKey = '';
    declarerTakeover = false;
    lastRecordedResult = null;
    undoStack = [];
    redoStack = [];
    moveLogItems = [];
    if (!o.keepRoundObj) p2pLastRoundObj = null;
    p2pCryptoVerified = false;
    p2pDummyKeysOpen = false;
    p2pSyncedSeq = -1;
    if (!o.keepBoardNo) boardNo = o.boardNo != null ? o.boardNo : boardNo + 1;
    if (o.resetRubber) rubberCarry = null;

    const matchScores = o.initialMatchScores || [0, 0];
    state = C.createRound({
      rules: prefs.rules,
      boardNo,
      hands: o.hands || null,
      deck: o.deck || null,
      initialMatchScores: matchScores,
      rubberState: prefs.rules.scoring === 'rubber' ? rubberCarry : null
    });
    state.seq = actionSeq;
    state.controllerEpoch = controllerEpoch;

    if (o.cryptoVerified) p2pCryptoVerified = true;
    revealedForSeat = -1;
    pendingCurtainSeat = -1;
    updateCurtainIfNeeded();
    renderAll();
    scheduleAI();
  }

  function loadPuzzleById(id) {
    cleanup({ closeP2P: true });
    try {
      const { puzzle, state: st } = C.loadPuzzleState(id);
      activePuzzle = puzzle;
      state = st;
      actionSeq = Math.max(actionSeq, state?.seq || 0) + 1;
      state.seq = actionSeq;
      state.controllerEpoch = controllerEpoch;
      mode = 'solo';
      seats = ['human', 'ai', 'ai', 'ai'];
      lastRecordedResult = null;
      undoStack = [];
      redoStack = [];
      moveLogItems = [];
      selectedCard = null;
      hintedCard = null;
      resultHiddenForReview = false;
      evalCache = null;
      declarerTakeover = false;
      revealedForSeat = -1;
      pendingCurtainSeat = -1;
      $('puzzleDialog')?.close();
      switchTableTab();
      toast(t('puzzleLoaded', { t: t(puzzle.titleKey) }));
      renderAll();
      scheduleAI();
    } catch (e) {
      toast(String(e.message || e));
    }
  }

  function updateCurtainIfNeeded() {
    if (!isPassAndPlay() || !state || state.phase === 'done') {
      pendingCurtainSeat = -1;
      $('passCurtain').hidden = true;
      return;
    }
    const viewer = getActiveViewerSeat();
    if (viewer >= 0 && isHumanSeat(viewer) && revealedForSeat !== viewer) {
      pendingCurtainSeat = viewer;
      $('curtainTitle').textContent = t('passCurtainTitle');
      $('curtainDesc').textContent = t('passCurtainDesc', { name: t('seat' + viewer) });
      $('passCurtain').hidden = false;
    } else {
      pendingCurtainSeat = -1;
      $('passCurtain').hidden = true;
    }
  }

  // ---- Move Execution ----
  function submitBid(callCode, note, fromRemote, meta) {
    if (!state || state.phase !== 'auction') return false;
    if (pendingAction && !fromRemote) return false;
    const m = meta || {};
    const seat = state.turnSeat;
    if (!fromRemote && mode === 'p2p' && !p2p?.isHost) {
      if (p2pRole !== 'player' || seat !== p2pMySeat) {
        toast(t('notYourTurn'));
        return false;
      }
      if (!C.isCallLegal(state.auction, seat, callCode)) {
        toast(t('illegalCall'));
        return false;
      }
      pendingAction = true;
      try {
        p2p.sendTo(p2p.hostPeerId, {
          type: 'bid_req',
          call: callCode,
          reqId: m.reqId || nextReqId('bid'),
          seq: state.seq || 0,
          controllerEpoch: state.controllerEpoch || 0
        });
      } finally {
        pendingAction = false;
      }
      return true;
    }
    if (!C.isCallLegal(state.auction, seat, callCode)) {
      if (!fromRemote) toast(t('illegalCall'));
      return false;
    }
    if (!fromRemote && mode === 'p2p' && p2pRole === 'player' && seat !== p2pMySeat) {
      toast(t('notYourTurn'));
      return false;
    }
    const reqId = m.reqId || nextReqId('bid');
    const prevSeq = state.seq || 0;
    const prevSnap = C.cloneState(state);
    const prevLog = moveLogItems.slice();
    pendingAction = true;
    try {
      C.applyAction(state, {
        type: 'bid',
        seat,
        call: callCode,
        note: mode === 'p2p' ? null : (note || null),
        reqId,
        seq: m.seq,
        controllerEpoch: m.controllerEpoch
      });
    } catch {
      if (!fromRemote) toast(t('illegalCall'));
      return false;
    } finally {
      pendingAction = false;
    }
    if ((state.seq || 0) === prevSeq) return false;
    actionSeq = Math.max(actionSeq, state.seq || 0);
    undoStack.push({ state: prevSnap, log: prevLog });
    if (undoStack.length > 250) undoStack.shift();
    redoStack = [];
    const safeNote = mode === 'p2p' ? null : (note || null);
    moveLogItems.push(`${seatDisplayName(seat)}: ${C.formatCall(callCode)}` + (safeNote ? ` — ${safeNote}` : ''));
    evalCache = null;
    hintedCard = null;

    // Puzzle check on bidding puzzles
    if (activePuzzle && activePuzzle.type === 'bidding' && seat === 0) {
      if (callCode === activePuzzle.expectedCall) {
        toast(t('puzzleSolved'));
      } else {
        toast(t('puzzleTryAgain'));
      }
    }

    if (mode === 'p2p' && p2p?.isHost) syncP2PState();
    updateCurtainIfNeeded();
    renderAll();
    scheduleAI();
    return true;
  }

  function submitCard(cardId, fromRemote, meta) {
    if (!state || state.phase !== 'play') return false;
    if (pendingAction && !fromRemote) return false;
    const m = meta || {};
    const seat = state.turnSeat;
    if (!fromRemote && mode === 'p2p' && !p2p?.isHost) {
      const ctrl = getActingControllerSeat();
      if (p2pRole !== 'player' || ctrl !== p2pMySeat) {
        toast(t('notYourTurn'));
        return false;
      }
      const legal = C.legalCardsForPlay(state.hands[seat], state.currentTrick);
      if (!legal.includes(cardId)) {
        toast(t('mustFollowSuit'));
        return false;
      }
      pendingAction = true;
      try {
        p2p.sendTo(p2p.hostPeerId, {
          type: 'play_req',
          card: cardId,
          reqId: m.reqId || nextReqId('play'),
          seq: state.seq || 0,
          controllerEpoch: state.controllerEpoch || 0
        });
      } finally {
        pendingAction = false;
      }
      return true;
    }
    const legal = C.legalCardsForPlay(state.hands[seat], state.currentTrick);
    if (!legal.includes(cardId)) {
      if (!fromRemote) toast(t('mustFollowSuit'));
      return false;
    }
    if (!fromRemote && mode === 'p2p' && p2pRole === 'player') {
      const ctrl = getActingControllerSeat();
      if (ctrl !== p2pMySeat) {
        toast(t('notYourTurn'));
        return false;
      }
    }
    const wasDummyHidden = !state.dummyRevealed;
    const reqId = m.reqId || nextReqId('play');
    const prevSeq = state.seq || 0;
    const prevSnap = C.cloneState(state);
    const prevLog = moveLogItems.slice();
    pendingAction = true;
    try {
      C.applyAction(state, {
        type: 'play',
        seat,
        card: cardId,
        reqId,
        seq: m.seq,
        controllerEpoch: m.controllerEpoch
      });
    } catch {
      if (!fromRemote) toast(t('mustFollowSuit'));
      return false;
    } finally {
      pendingAction = false;
    }
    if ((state.seq || 0) === prevSeq) return false;
    actionSeq = Math.max(actionSeq, state.seq || 0);
    undoStack.push({ state: prevSnap, log: prevLog });
    if (undoStack.length > 250) undoStack.shift();
    redoStack = [];
    moveLogItems.push(`${seatDisplayName(seat)}: ${PC.cardLabel(cardId)}`);
    selectedCard = null;
    hintedCard = null;
    evalCache = null;

    // Opening lead just revealed dummy! In P2P, publish Dummy's 13 SRA decrypt key count & hand.
    if (wasDummyHidden && state.dummyRevealed) {
      p2pDummyKeysOpen = true;
      if (mode === 'p2p' && p2p?.isHost && p2pLastRoundObj) {
        const dSeat = state.contract.dummy;
        const dPid = ['S', 'W', 'N', 'E'][dSeat];
        const dSlots = p2pLastRoundObj.plan.hands[dPid];
        const pIdx = Number.isInteger(p2pMySeat) && p2pMySeat >= 0 ? p2pMySeat : 0;
        const bundle = C.releaseDummyKeyBundle(p2pLastRoundObj.participants[pIdx] || p2pLastRoundObj.participants[0], dSlots);
        p2p.broadcast({
          type: 'dummy_revealed',
          dummySeat: dSeat,
          dummyHand: state.hands[dSeat].slice(),
          slots: dSlots,
          keysSampleCount: Object.keys(bundle.keys).length
        });
      }
    }

    if (state.phase === 'done') {
      recordBoardResult();
      if (p2p && p2pLastRoundObj) {
        const proof = p2pLastRoundObj.buildProofBundle();
        p2pCryptoVerified = MP.verifyProofBundle(proof).ok;
      }
    }

    if (mode === 'p2p' && p2p?.isHost) syncP2PState();
    updateCurtainIfNeeded();
    renderAll();
    scheduleAI();
    return true;
  }

  function recordBoardResult() {
    if (!state || !state.result || activePuzzle) return;
    if (lastRecordedResult && lastRecordedResult.boardNo === state.boardNo) return;
    const prevRubberCarry = rubberCarry ? JSON.parse(JSON.stringify(rubberCarry)) : null;
    if (state.rules.scoring === 'rubber' && state.rubberState) {
      rubberCarry = state.rubberState.rubberOver ? null : state.rubberState;
    }
    const bucketKey = mode === 'solo' ? 'statsSolo' : 'statsMulti';
    const bucket = prefs[bucketKey];
    let nsDelta = state.result.nsDelta;
    let ewDelta = state.result.ewDelta;
    if (state.rules.scoring === 'rubber' && state.rubberState?.rubberOver && state.rubberState.rubberBonus) {
      const bonus = state.rubberState.rubberBonus;
      if (state.rubberState.rubberWinner === 0) {
        nsDelta += bonus;
        ewDelta -= bonus;
      } else if (state.rubberState.rubberWinner === 1) {
        ewDelta += bonus;
        nsDelta -= bonus;
      }
    }
    const nsWin = nsDelta > 0 ? 1 : 0;
    const ewWin = ewDelta > 0 ? 1 : 0;
    bucket.boards += 1;
    bucket.nsTotal += nsDelta;
    bucket.ewTotal += ewDelta;
    bucket.nsWins += nsWin;
    bucket.ewWins += ewWin;
    lastRecordedResult = {
      boardNo: state.boardNo,
      bucketKey,
      nsDelta,
      ewDelta,
      nsWin,
      ewWin,
      prevRubberCarry
    };
    savePrefs();
  }

  let aiPendingRun = null;
  const AI_SPEED_MS = {
    slow:   { play: 1400, bid: 1000, lead: 1400 },
    normal: { play: 900,  bid: 700,  lead: 1000 },
    fast:   { play: 450,  bid: 350,  lead: 900  }
  };
  function currentSpeedTiming() {
    return AI_SPEED_MS[prefs.aiSpeed] || AI_SPEED_MS.normal;
  }
  function setAiWaitingFlag(waiting) {
    const felt = document.querySelector('.table-felt');
    if (!felt) return;
    if (waiting) felt.dataset.aiWaiting = '1';
    else delete felt.dataset.aiWaiting;
  }
  function flushPendingPacing() {
    if (aiTimer && aiPendingRun) {
      const fn = aiPendingRun;
      clearTimeout(aiTimer);
      aiTimer = null;
      aiPendingRun = null;
      setAiWaitingFlag(false);
      fn();
      return true;
    }
    return false;
  }

  function scheduleAI() {
    clearTimeout(aiTimer);
    aiTimer = null;
    aiPendingRun = null;
    setAiWaitingFlag(false);
    if (!state || state.phase === 'done' || state.phase === 'minibridge_select') return;
    if (pendingCurtainSeat >= 0) return;
    if (mode === 'p2p' && !p2p?.isHost) return; // Host drives AI seats transparently
    if (canHumanActNow()) return;

    const actSeat = state.phase === 'auction' ? state.turnSeat : getActingControllerSeat();
    const schedEpoch = controllerEpoch;
    const schedSeq = state.seq || 0;
    const schedBoard = state.boardNo;
    const timing = currentSpeedTiming();
    const delay = state.phase === 'auction' ? timing.bid : (state.currentTrick.length === 0 ? timing.lead : timing.play);
    const runMove = () => {
      aiTimer = null;
      aiPendingRun = null;
      setAiWaitingFlag(false);
      if (schedEpoch !== controllerEpoch) return;
      if (!state || state.phase === 'done' || state.boardNo !== schedBoard || (state.seq || 0) !== schedSeq) return;
      if (pendingCurtainSeat >= 0 || canHumanActNow()) return;
      const lv = mode === 'solo' ? prefs.level : (seatLevels[actSeat] || prefs.level);
      if (state.phase === 'auction') {
        const vs = C.buildVisibleState(state, state.turnSeat);
        const rec = AI.saycRecommend(vs, lv);
        submitBid(rec.call, t(rec.reasonKey, rec.reasonArgs));
      } else if (state.phase === 'play') {
        const vs = C.buildVisibleState(state, actSeat);
        const card = AI.chooseCard(vs, lv);
        submitCard(card);
      }
    };
    aiPendingRun = runMove;
    setAiWaitingFlag(true);
    aiTimer = setTimeout(runMove, delay);
  }

  // ---- Build & Render UI ----
  function renderCardHtml(cardId, extraClass, clickable, label) {
    const svg = PC.renderCardSVG(cardId, {
      fourColor: Boolean(prefs.fourColor),
      selected: cardId === selectedCard,
      hinted: cardId === hintedCard
    });
    const dis = clickable ? '' : ' disabled';
    return `<button type="button" class="${extraClass}" data-card="${cardId}" aria-label="${label || PC.cardLabel(cardId)}"${dis}>${svg}</button>`;
  }

  function renderTopMeta() {
    const badgeKey = activePuzzle ? 'modePuzzle'
      : mode === 'p2p' ? (p2pRole === 'spectator' ? 'modeSpectate' : 'modeP2P')
      : mode === 'local' ? 'modeLocal' : 'modeSolo';
    $('modeBadge').textContent = t(badgeKey);
    const ruleName = prefs.rules.scoring === 'minibridge' ? t('presetMini')
      : prefs.rules.scoring === 'rubber' ? t('presetRubber') : t('presetDuplicate');
    $('ruleTag').textContent = ruleName;
    $('boardTag').textContent = `${t('boardLabel', { n: state.boardNo })} · ${t('dealerLabel', { s: C.SEAT_LETTERS[state.dealer] })}`;

    const vulKey = state.vul === 'both' ? 'vulBoth' : state.vul === 'ns' ? 'vulNS' : state.vul === 'ew' ? 'vulEW' : 'vulNone';
    const vulEl = $('vulTag');
    vulEl.textContent = t(vulKey);
    vulEl.classList.toggle('vul-hot', state.vul !== 'none');

    const ctEl = $('contractTag');
    if (state.contract) {
      if (state.contract.passedOut) {
        ctEl.textContent = t('passedOut');
        ctEl.classList.remove('active');
      } else {
        const isV = C.isTeamVul(state.vul, state.contract.declaringTeam);
        ctEl.textContent = C.formatContract(state.contract, isV);
        ctEl.classList.add('active');
      }
    } else {
      ctEl.textContent = t('contractNone');
      ctEl.classList.remove('active');
    }

    const cb = $('cryptoBadge');
    if (mode === 'p2p') {
      cb.hidden = false;
      cb.textContent = p2pCryptoVerified ? t('cryptoVerified') : (p2pDummyKeysOpen ? t('dummyKeyVerified') : t('cryptoPending'));
      $('hostAiBadge').hidden = false;
      $('hostAiBadge').textContent = t('hostAiNote');
    } else {
      cb.hidden = true;
      $('hostAiBadge').hidden = true;
    }

    // Puzzle banner
    if (activePuzzle) {
      $('puzzleBanner').hidden = false;
      $('puzzleTitle').textContent = `${t(activePuzzle.titleKey)} — ${t('puzzleGoalLabel', { goal: t(activePuzzle.goalKey) })}`;
    } else {
      $('puzzleBanner').hidden = true;
    }
  }

  function renderDummySpread(seat, containerEl, canPlayDummy) {
    const cards = state.hands[seat] || [];
    const trump = state.contract?.trumpSuit ?? -1;
    const suitOrder = trump >= 0 ? [trump, ...[3, 2, 1, 0].filter(s => s !== trump)] : [3, 2, 1, 0];
    const groups = suitOrder.map(s => ({ s, list: cards.filter(c => C.suitOf(c) === s).sort((a, b) => C.cardRank(b) - C.cardRank(a)) }))
      .filter(g => g.list.length > 0);
    const legal = canPlayDummy ? C.legalCardsForPlay(cards, state.currentTrick) : [];

    containerEl.classList.toggle('dummy-active', canPlayDummy);
    containerEl.innerHTML = groups.map(g => {
      const cls = g.s === trump ? 'dummy-suit-group is-trump' : 'dummy-suit-group';
      return `<span class="${cls}">${g.list.map(id => {
        const clickable = canPlayDummy && legal.includes(id);
        return renderCardHtml(id, 'dummy-card-btn' + (id === selectedCard ? ' selected' : '') + (id === hintedCard ? ' hinted' : ''), clickable, PC.cardLabel(id));
      }).join('')}</span>`;
    }).join('');

    for (const btn of containerEl.querySelectorAll('.dummy-card-btn')) {
      btn.onclick = () => {
        const cid = Number(btn.dataset.card);
        if (!canPlayDummy) return;
        if (selectedCard === cid) {
          submitCard(cid);
        } else {
          selectedCard = cid;
          renderAll();
        }
      };
    }
  }

  function renderSeats() {
    const lastCallBySeat = ['', '', '', ''];
    for (const a of state.auction) lastCallBySeat[a.seat] = C.formatCall(a.call);

    const c = state.contract && !state.contract.passedOut ? state.contract : null;
    const dummyTurn = c && state.phase === 'play' && state.turnSeat === c.dummy;
    const humanCtrlDummy = dummyTurn && canHumanActNow();

    for (let s = 0; s < 4; s++) {
      const seatEl = $('seat' + s);
      if (seatEl) seatEl.classList.toggle('active-turn', state.phase !== 'done' && state.turnSeat === s);
      $('seat' + s + 'Name').textContent = seatDisplayName(s);
      const roleEl = $('seat' + s + 'Role');
      if (c && c.declarer === s) {
        roleEl.textContent = t('roleDeclarer');
        roleEl.className = 'seat-role role-dec';
      } else if (c && c.dummy === s) {
        roleEl.textContent = t('roleDummy');
        roleEl.className = 'seat-role role-dum';
      } else {
        roleEl.textContent = isHumanSeat(s) ? t('roleHuman') : t('roleAI');
        roleEl.className = 'seat-role';
      }
      $('seat' + s + 'LastCall').textContent = lastCallBySeat[s];
      const sCount = state.handCounts?.[s] ?? state.hands[s].length;
      $('seat' + s + 'Count').textContent = String(sCount);

      if (s !== 0) {
        const dummyEl = $('seat' + s + 'Dummy');
        const backsEl = $('seat' + s + 'Backs');
        const showDummyHere = c && c.dummy === s && (state.dummyRevealed || state.phase === 'done');
        if (showDummyHere) {
          dummyEl.hidden = false;
          backsEl.hidden = true;
          renderDummySpread(s, dummyEl, humanCtrlDummy && c.dummy === s);
        } else {
          dummyEl.hidden = true;
          backsEl.hidden = false;
          const cnt = Math.min(13, sCount);
          backsEl.innerHTML = Array.from({ length: cnt }, () => PC.renderMiniBack()).join('');
        }
      }
    }

    // Center arena banner & trick compass
    const banner = $('turnBanner');
    const takeOverBtn = $('takeOverBtn');
    takeOverBtn.hidden = true;
    if (state.phase === 'done') {
      banner.textContent = state.contract?.passedOut ? t('passedOut') : t('roundComplete');
    } else if (state.phase === 'minibridge_select') {
      banner.textContent = t('miniBridgeTitle');
    } else if (state.phase === 'auction') {
      banner.textContent = canHumanActNow() ? t('yourTurnBid') : t('waitingFor', { name: seatDisplayName(state.turnSeat) });
    } else if (state.phase === 'play') {
      if (!state.dummyRevealed && state.tricks.length === 0 && state.currentTrick.length === 0) {
        banner.textContent = canHumanActNow() ? t('yourTurnPlay') : t('openingLeadWait', { name: seatDisplayName(state.turnSeat) });
      } else if (humanCtrlDummy) {
        banner.textContent = t('yourTurnDummy', { name: seatDisplayName(c.dummy) });
      } else if (canHumanActNow()) {
        banner.textContent = t('yourTurnPlay');
      } else {
        banner.textContent = t('waitingFor', { name: seatDisplayName(state.turnSeat) });
        if (mode === 'solo' && c && c.declaringTeam === 0 && c.declarer === 2 && !declarerTakeover) {
          takeOverBtn.hidden = false;
        }
      }
    }

    // Trick compass cards (supports post-board trick-by-trick Review!)
    const inReview = state.phase === 'done' && resultHiddenForReview && state.tricks.length > 0;
    const reviewBar = $('reviewBar');
    let shownTrick = state.currentTrick;
    let shownWinner = state.currentTrick.length ? C.trickWinner(state.currentTrick, state.contract?.trumpSuit ?? -1) : -1;
    let highlightWinner = state.currentTrick.length === 4;
    if (inReview) {
      const idx = Math.max(0, Math.min(state.tricks.length - 1, reviewTrickIdx < 0 ? state.tricks.length - 1 : reviewTrickIdx));
      reviewTrickIdx = idx;
      const tr = state.tricks[idx];
      shownTrick = tr.plays;
      shownWinner = tr.winner;
      highlightWinner = true;
      reviewBar.hidden = false;
      $('reviewLabel').textContent = t('reviewTrick', { cur: idx + 1, tot: state.tricks.length });
      $('reviewPrevBtn').disabled = idx <= 0;
      $('reviewNextBtn').disabled = idx >= state.tricks.length - 1;
    } else if (reviewBar) {
      reviewBar.hidden = true;
    }
    for (let s = 0; s < 4; s++) {
      const slot = $('trickSlot' + s);
      const hit = shownTrick.find(p => p.seat === s);
      slot.classList.toggle('winner', Boolean(hit && s === shownWinner && highlightWinner));
      slot.innerHTML = hit ? PC.renderCardSVG(hit.card, { fourColor: Boolean(prefs.fourColor) }) : '';
    }

    $('centerMeta').textContent = state.contract && !state.contract.passedOut
      ? `NS ${state.tricksWon[0]} · EW ${state.tricksWon[1]} / ${6 + state.contract.level}`
      : '';
  }

  function renderBiddingBox() {
    const panel = $('bidBoxPanel');
    const mbPanel = $('miniBridgePanel');
    if (state.phase === 'minibridge_select') {
      panel.hidden = true;
      mbPanel.hidden = false;
      const mb = state.miniBridge;
      const sug = `${mb.suggestedLevel}${C.STRAIN_SYMBOLS[mb.suggestedStrain]}`;
      $('miniBridgeSub').textContent = t('miniBridgeSub', { n: mb.combinedHcp, d: seatDisplayName(mb.declarer) });
      $('mbAutoBtn').textContent = t('miniBridgeAuto', { c: sug });
      $('mbLevelSelect').value = String(mb.suggestedLevel);
      $('mbStrainSelect').value = String(mb.suggestedStrain);
      return;
    }
    mbPanel.hidden = true;
    const showBox = state.phase === 'auction' && canHumanActNow();
    panel.hidden = !showBox;
    if (!showBox) return;

    const myHand = state.hands[state.turnSeat];
    $('bidHandStats').textContent = `${t('hcpLabel', { n: C.calcHCP(myHand) })} · ${C.shapeString(myHand)}`;

    let recCall = null;
    if (evalEnabled && evalAllowedNow()) {
      const key = getEvalCacheKey(state.turnSeat);
      let ev = (evalCache && evalCacheKey === key) ? evalCache : null;
      if (!ev) {
        const vs = C.buildVisibleState(state, state.turnSeat);
        ev = AI.evaluate(vs, { opponentLevel: prefs.level });
        evalCache = ev;
        evalCacheKey = key;
      }
      recCall = ev.recommendedCall;
      $('bidRecPill').hidden = false;
      $('bidRecPill').textContent = t('evalRecCall', { c: C.formatCall(recCall) });
    } else {
      $('bidRecPill').hidden = true;
    }

    const legal = C.legalCalls(state.auction, state.turnSeat);
    const grid = $('bidGrid');
    grid.replaceChildren();
    for (let lvl = 1; lvl <= 7; lvl++) {
      for (let s = 0; s < 5; s++) {
        const code = C.makeBidCode(lvl, s);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `bid-cell-btn suit-${s}` + (code === recCall ? ' rec' : '');
        btn.textContent = `${lvl}${C.STRAIN_SYMBOLS[s]}`;
        btn.dataset.call = code;
        btn.disabled = !legal.includes(code);
        btn.onclick = () => submitBid(code);
        grid.append(btn);
      }
    }

    for (const [id, code] of [['callPassBtn', 'P'], ['callDblBtn', 'X'], ['callRdblBtn', 'XX']]) {
      const b = $(id);
      b.disabled = !legal.includes(code);
      b.onclick = () => submitBid(code);
      b.classList.toggle('rec', code === recCall);
    }
  }

  function renderHandAndActions() {
    const viewer = getActiveViewerSeat();
    const handEl = $('playerHand');
    const c = state.contract && !state.contract.passedOut ? state.contract : null;
    const isDummyPlaying = state.phase === 'play' && c && state.turnSeat === c.dummy && canHumanActNow();
    const canPlayOwn = state.phase === 'play' && canHumanActNow() && state.turnSeat === viewer;

    const rawHand = viewer >= 0 ? (state.hands[viewer] || []) : [];
    const sorted = sortMode === 'rank'
      ? rawHand.slice().sort((a, b) => C.cardRank(b) - C.cardRank(a) || C.suitOf(b) - C.suitOf(a))
      : C.sortHandBridge(rawHand, c?.trumpSuit ?? -1);
    const legalOwn = canPlayOwn ? C.legalCardsForPlay(rawHand, state.currentTrick) : [];

    handEl.innerHTML = sorted.map(id => {
      const isLeg = canPlayOwn && legalOwn.includes(id);
      const cls = 'card-btn' + (id === selectedCard ? ' selected' : '') + (id === hintedCard ? ' hinted' : '') + (canPlayOwn && !isLeg ? ' illegal' : '');
      return renderCardHtml(id, cls, canPlayOwn && isLeg, PC.cardLabel(id));
    }).join('');

    for (const btn of handEl.querySelectorAll('.card-btn')) {
      btn.onclick = () => {
        const cid = Number(btn.dataset.card);
        if (!canPlayOwn || !legalOwn.includes(cid)) return;
        if (selectedCard === cid) {
          submitCard(cid);
        } else {
          selectedCard = cid;
          renderAll();
        }
      };
    }

    $('sortBtn').textContent = sortMode === 'suit' ? t('sortRank') : t('sortSuit');
    $('phaseHint').textContent = viewer >= 0 ? `${t('hcpLabel', { n: C.calcHCP(rawHand) })} · ${C.shapeString(rawHand)}` : '';

    // Primary Action button — NEVER a dead button!
    const actBtn = $('actionBtn');
    if (state.phase === 'done' && resultHiddenForReview) {
      actBtn.textContent = t('viewResult');
      actBtn.disabled = false;
      actBtn.onclick = () => { resultHiddenForReview = false; renderResultOverlay(); };
    } else if (state.phase === 'play' && (canPlayOwn || isDummyPlaying)) {
      actBtn.textContent = t('play');
      actBtn.disabled = selectedCard === null;
      actBtn.onclick = () => {
        if (selectedCard === null) { toast(t('selectOneCard')); return; }
        submitCard(selectedCard);
      };
    } else {
      actBtn.textContent = t('play');
      actBtn.disabled = true;
      actBtn.onclick = null;
    }

    $('clearSelBtn').disabled = selectedCard === null;
    $('hintBtn').disabled = state.phase === 'done' || !canHumanActNow();
    $('undoBtn').disabled = !undoStack.length;
    $('redoBtn').disabled = !redoStack.length;
    $('mqUndoBtn').disabled = !undoStack.length;
  }

  function renderScoreboard() {
    const bucket = mode === 'solo' ? prefs.statsSolo : prefs.statsMulti;
    $('scoreboardGrid').innerHTML = `
      <div class="sb-team">
        <div class="sb-team-head"><span class="team-dot ns"></span>${escapeHtml(teamDisplayName(0))}</div>
        <div class="sb-team-score">${bucket.nsTotal}</div>
        <div class="sb-team-sub">${t('winsShort', { n: bucket.nsWins })} · ${t('roundsPlayed', { n: bucket.boards })}</div>
      </div>
      <div class="sb-team">
        <div class="sb-team-head"><span class="team-dot ew"></span>${escapeHtml(teamDisplayName(1))}</div>
        <div class="sb-team-score">${bucket.ewTotal}</div>
        <div class="sb-team-sub">${t('winsShort', { n: bucket.ewWins })} · ${t('roundsPlayed', { n: bucket.boards })}</div>
      </div>`;
    $('scoreScopeNote').textContent = mode === 'solo' ? t('scoreSolo') : t('scoreMulti');

    const rt = $('rubberStatusTag');
    if (prefs.rules.scoring === 'rubber' && state.rubberState) {
      const rs = state.rubberState;
      rt.hidden = false;
      rt.textContent = `NS ${t('rubberGames', { n: rs.gamesWon[0] })} (${rs.belowLine[0]}/${rs.aboveLine[0]}) · EW ${t('rubberGames', { n: rs.gamesWon[1] })} (${rs.belowLine[1]}/${rs.aboveLine[1]})`;
    } else {
      rt.hidden = true;
    }
  }

  function renderTracker() {
    const viewer = getActiveViewerSeat();
    const vs = C.buildVisibleState(state, viewer);
    const playedSet = new Set(vs.playedCards);
    const mineSet = new Set(vs.myHand);
    const dummySet = new Set(vs.dummyHand || []);
    const trump = state.contract && !state.contract.passedOut ? state.contract.trumpSuit : -1;
    const suitOrder = trump >= 0 ? [trump, ...[3, 2, 1, 0].filter(s => s !== trump)] : [3, 2, 1, 0];
    const rankOrder = [0, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]; // A K Q J 10..2
    const rankLabels = ['A', 'K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2'];

    const knownSet = new Set([...playedSet, ...mineSet, ...dummySet]);
    const unseen = Math.max(0, 52 - knownSet.size);
    $('trackerSummary').textContent = t('trackerStats', { p: playedSet.size, u: unseen });
    $('trackerLegendMineWrap').hidden = viewer < 0;

    $('deckMatrix').innerHTML = suitOrder.map(s => {
      const rowCls = s === trump ? 'dm-row is-trump' : 'dm-row';
      const symColor = PC.suitColor(s, Boolean(prefs.fourColor));
      const cells = rankOrder.map((face, idx) => {
        const id = s * 13 + face;
        let cls = 'dm-cell' + (s === trump ? ' is-trump' : '');
        if (playedSet.has(id)) cls += ' played';
        else if (mineSet.has(id)) cls += ' mine';
        else if (dummySet.has(id)) cls += ' dummy';
        return `<span class="${cls}">${rankLabels[idx]}</span>`;
      }).join('');
      return `<div class="${rowCls}"><span class="dm-suit" style="color:${symColor}">${PC.SUIT_SYMBOLS[s]}</span>${cells}</div>`;
    }).join('');

    // Void matrix
    $('voidMatrix').innerHTML = [0, 1, 2, 3].map(s => {
      const vList = [];
      for (let suit = 0; suit < 4; suit++) if (state.voidSuits[s][suit]) vList.push(PC.SUIT_SYMBOLS[suit]);
      return `<div class="void-cell"><b>${seatDisplayName(s)}</b><span>${vList.length ? vList.join(' ') : t('voidNone')}</span></div>`;
    }).join('');

    // Standard N/E/S/W Auction history table
    const cols = [2, 3, 0, 1]; // N, E, S, W
    const rows = [];
    if (state.auction.length) {
      const startCol = cols.indexOf(state.dealer);
      let row = new Array(startCol).fill(null);
      for (const a of state.auction) {
        row.push(a);
        if (row.length === 4) { rows.push(row); row = []; }
      }
      if (row.length) {
        while (row.length < 4) row.push(null);
        rows.push(row);
      }
    }
    const selfSeat = getSelfSeat();
    const header = cols.map(s => s === selfSeat
      ? `<th class="self-col" title="${escapeHtml(seatDisplayName(s))}">${C.SEAT_LETTERS[s]} (${escapeHtml(t('youShort'))})</th>`
      : `<th>${C.SEAT_LETTERS[s]}</th>`).join('');
    const body = rows.map(r => `<tr>${r.map(a => {
      if (!a) return '<td></td>';
      const note = a.note ? ` title="${escapeHtml(a.note)}" class="note-cell"` : '';
      return `<td${note}>${C.formatCall(a.call)}</td>`;
    }).join('')}</tr>`).join('');
    $('auctionTableWrap').innerHTML = `<table class="auction-table"><thead><tr>${header}</tr></thead><tbody>${body || '<tr><td colspan="4">—</td></tr>'}</tbody></table>`;
  }

  function renderRecord() {
    const ol = $('moveLog');
    ol.innerHTML = moveLogItems.map(line => `<li>${escapeHtml(line)}</li>`).join('');
  }

  function getEvalCacheKey(evalViewer) {
    return [
      state?.phase,
      state?.boardNo,
      state?.seq || 0,
      state?.turnSeat,
      evalViewer,
      state?.auction?.length || 0,
      state?.tricks?.length || 0,
      state?.currentTrick?.length || 0,
      prefs.level
    ].join('|');
  }

  function renderEval() {
    const allowed = evalAllowedNow();
    const pill = $('evalStatusTag');
    const toggleBtn = $('evalToggleBtn');
    const body = $('evalBody');
    const mBar = $('mobileEvalBar');

    toggleBtn.setAttribute('aria-pressed', evalEnabled && allowed ? 'true' : 'false');
    if (pendingCurtainSeat >= 0) {
      pill.textContent = t('evalOff');
      pill.className = 'status-pill';
      pill.setAttribute('aria-pressed', 'false');
      body.innerHTML = `<p class="eval-empty">${t('passCurtainTitle')}</p>`;
      mBar.hidden = true;
      return;
    }
    if (!allowed) {
      pill.textContent = t('evalLocked');
      pill.className = 'status-pill';
      pill.setAttribute('aria-pressed', 'false');
      body.innerHTML = `<p class="eval-empty">${t('evalLocked')}</p>`;
      mBar.hidden = true;
      return;
    }
    pill.textContent = evalEnabled ? t('evalOn') : t('evalOff');
    pill.className = evalEnabled ? 'status-pill on' : 'status-pill';
    pill.setAttribute('aria-pressed', evalEnabled ? 'true' : 'false');
    if (!evalEnabled) {
      body.innerHTML = `<p class="eval-empty">${t('evalPrompt')}</p>`;
      mBar.hidden = true;
      return;
    }

    const viewer = getActiveViewerSeat();
    const takeoverDeclarer = mode === 'solo' && declarerTakeover && state.phase === 'play' && state.contract && state.turnSeat === state.contract.declarer;
    const evalViewer = takeoverDeclarer ? state.turnSeat : (viewer >= 0 ? viewer : state.turnSeat);
    const cacheKey = getEvalCacheKey(evalViewer);
    if (state.phase === 'auction' && canHumanActNow()) {
      let ev = (evalCache && evalCacheKey === cacheKey) ? evalCache : null;
      if (!ev) {
        const vs = C.buildVisibleState(state, evalViewer);
        ev = AI.evaluate(vs, { opponentLevel: prefs.level });
        evalCache = ev;
        evalCacheKey = cacheKey;
      }
      const reasonText = t(ev.reasonKey, ev.reasonArgs);
      body.innerHTML = `
        <div class="eval-hero">
          <strong>${t('evalRecCall', { c: C.formatCall(ev.recommendedCall) })}</strong>
          <div>${t('evalHandProfile', { hcp: ev.hcp, shape: ev.shape })} · ${ev.balanced ? t('evalBalanced') : t('evalUnbalanced')}</div>
          <div>${reasonText}</div>
        </div>
        ${ev.candidates.map((cand, i) => `
          <div class="eval-row ${i === 0 ? 'top' : ''}">
            <b>${C.formatCall(cand.call)}</b>
            <span>${t(cand.reasonKey, cand.reasonArgs)}</span>
          </div>`).join('')}`;
      mBar.hidden = false;
      mBar.textContent = `${t('evalRecCall', { c: C.formatCall(ev.recommendedCall) })} · ${ev.hcp} HCP`;
    } else if (state.phase === 'play' && canHumanActNow()) {
      let ev = (evalCache && evalCacheKey === cacheKey) ? evalCache : null;
      if (!ev) {
        const vs = C.buildVisibleState(state, evalViewer);
        ev = AI.evaluate(vs, { opponentLevel: prefs.level });
        evalCache = ev;
        evalCacheKey = cacheKey;
        if (selectedCard === null) hintedCard = ev.bestCard;
      }
      const pctLabel = ev.isDeclarerSide ? 'evalMakePct' : 'evalDefPct';
      body.innerHTML = ev.candidates.map((cand, i) => `
        <div class="eval-row ${i === 0 ? 'top' : ''}">
          <b>${PC.cardLabel(cand.card)}</b>
          <span>${t('evalExpTricks', { v: cand.expTricks })}${cand.makePct != null ? ' · ' + t(pctLabel, { v: cand.makePct }) : ''}</span>
          <span class="eval-tag">${t(cand.tagKey)}</span>
        </div>`).join('');
      const top = ev.candidates[0];
      mBar.hidden = false;
      mBar.textContent = top ? `${PC.cardLabel(top.card)} · ${t(top.tagKey)} · ${t('evalExpTricks', { v: top.expTricks })}` : '';
    } else {
      mBar.hidden = true;
      body.innerHTML = `<p class="eval-empty">${state.phase === 'done' ? t('roundComplete') : t('waitingFor', { name: seatDisplayName(state.turnSeat) })}</p>`;
    }
  }

  function renderResultOverlay() {
    const ov = $('roundResult');
    if (state.phase !== 'done' || resultHiddenForReview) {
      ov.hidden = true;
      return;
    }
    ov.hidden = false;
    const res = state.result;
    const isRubOver = state.rules.scoring === 'rubber' && state.rubberState?.rubberOver;
    $('resultHeadline').textContent = isRubOver ? t('rubberComplete') : t('roundComplete');

    if (res.passedOut) {
      $('resultSub').textContent = t('passedOut');
      $('resultBreakdown').innerHTML = '';
    } else {
      const ct = C.formatContract(state.contract, C.isTeamVul(state.vul, state.contract.declaringTeam));
      const status = res.made ? t('madeContract', { d: res.delta === 0 ? '=' : '+' + res.delta }) : t('setContract', { n: -res.delta });
      $('resultSub').textContent = `${ct} · ${status}`;
      const bd = [];
      if (res.trickPoints) bd.push([t('breakdownTrick'), res.trickPoints]);
      if (res.gameBonus) bd.push([t('breakdownGame'), res.gameBonus]);
      if (res.slamBonus) bd.push([t('breakdownSlam'), res.slamBonus]);
      if (res.insultBonus) bd.push([t('breakdownInsult'), res.insultBonus]);
      if (res.overtrickPoints) bd.push([t('breakdownOver'), res.overtrickPoints]);
      if (res.penalty) bd.push([t('breakdownPenalty'), res.penalty]);
      if (isRubOver && state.rubberState.rubberBonus) bd.push([t('breakdownRubber'), state.rubberState.rubberBonus]);
      $('resultBreakdown').innerHTML = bd.map(([k, v]) => `<div class="bd-item"><span>${k}</span><b>${v}</b></div>`).join('');
    }

    const rc = $('resultCrypto');
    if (mode === 'p2p' && p2pCryptoVerified) {
      rc.hidden = false;
      rc.textContent = t('cryptoVerified');
    } else {
      rc.hidden = true;
    }

    let dispNs = res.nsDelta;
    let dispEw = res.ewDelta;
    if (isRubOver && state.rubberState.rubberBonus) {
      const bonus = state.rubberState.rubberBonus;
      if (state.rubberState.rubberWinner === 0) { dispNs += bonus; dispEw -= bonus; }
      else if (state.rubberState.rubberWinner === 1) { dispEw += bonus; dispNs -= bonus; }
    }
    $('resultScores').innerHTML = `
      <div class="rs-box"><span>${escapeHtml(teamDisplayName(0))}</span><strong>${dispNs > 0 ? '+' + dispNs : dispNs}</strong></div>
      <div class="rs-box"><span>${escapeHtml(teamDisplayName(1))}</span><strong>${dispEw > 0 ? '+' + dispEw : dispEw}</strong></div>`;
    const srcHands = state.showdownHands || state.initialHands || [[], [], [], []];
    $('showdownDetails').innerHTML = [0, 1, 2, 3].map(s => {
      const cards = srcHands[s] || [];
      if (!cards.length) return `<div class="sd-seat"><b>${seatDisplayName(s)}</b><div>—</div></div>`;
      const h = cards.map(PC.cardLabel).join(' ');
      return `<div class="sd-seat"><b>${seatDisplayName(s)} (${C.calcHCP(cards)} HCP)</b><div>${h}</div></div>`;
    }).join('');
    $('resultNextBtn').textContent = isRubOver ? t('newMatch') : t('nextRound');
  }

  function renderAll() {
    if (!state) return;
    const feltEl = document.querySelector('.table-felt');
    if (feltEl) feltEl.dataset.phase = state.phase || 'auction';
    renderTopMeta();
    renderSeats();
    renderBiddingBox();
    renderHandAndActions();
    renderScoreboard();
    renderTracker();
    renderRecord();
    renderEval();
    renderResultOverlay();
  }

  // ---- Tab Helpers (Desktop right pane + Mobile bottom 4 tabs) ----
  function switchSideTab(target) {
    $('paneSide').dataset.sideTab = target;
    for (const btn of document.querySelectorAll('.side-tab-btn')) {
      const active = btn.dataset.sideTarget === target;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }
  function switchMobileTab(target) {
    document.querySelector('.workspace').dataset.tab = target;
    for (const btn of document.querySelectorAll('.tab-btn')) {
      btn.classList.toggle('active', btn.dataset.tabTarget === target);
    }
  }
  function switchTableTab() {
    switchMobileTab('table');
  }
  function toggleEval() {
    if (!evalAllowedNow()) {
      toast(t('evalLocked'));
      return;
    }
    evalEnabled = !evalEnabled;
    if (evalEnabled) {
      switchSideTab('eval');
      if (window.innerWidth <= 959) switchMobileTab('eval');
    } else {
      hintedCard = null;
    }
    renderAll();
  }

  // ---- Share + QR Code (R053) ----
  function openShareDialog() {
    const baseUrl = location.href.split('#')[0].split('?')[0];
    let shareUrl = baseUrl + '?lang=' + encodeURIComponent(lang);
    let desc = t('shareDescBoard');
    if (mode === 'p2p' && p2pRoomCode) {
      shareUrl = baseUrl + '?room=' + encodeURIComponent(p2pRoomCode) + '&lang=' + encodeURIComponent(lang);
      desc = t('shareDescRoom', { code: p2pRoomCode });
    } else if (activePuzzle) {
      shareUrl = baseUrl + '?puzzle=' + encodeURIComponent(activePuzzle.id) + '&lang=' + encodeURIComponent(lang);
      desc = t('shareDescPuzzle');
    }
    $('shareDesc').textContent = desc;
    $('shareUrlInput').value = shareUrl;
    const qrBox = $('shareQrBox');
    qrBox.innerHTML = '';
    if (typeof window.QrEncode === 'function') {
      qrBox.innerHTML = window.QrEncode(shareUrl, 'M').toSvg({ pixelSize: 180, margin: 2 });
    }
    $('shareNativeBtn').hidden = typeof navigator.share !== 'function';
    $('shareDialog').showModal();
  }

  // ---- Record I/O Dialog (#ioDialog) ----
  function openIoDialog() {
    $('ioTextarea').value = C.serializeRecord(state);
    $('ioStatus').textContent = '';
    $('ioDialog').showModal();
  }

  // ---- Puzzles Dialog ----
  function openPuzzleDialog() {
    const list = $('puzzleList');
    list.innerHTML = C.PUZZLES.map(p => `
      <div class="puzzle-item">
        <div>
          <strong>${t(p.titleKey)}</strong>
          <small>${t(p.goalKey)}</small>
        </div>
        <button type="button" class="act-btn primary" data-pz="${p.id}">${t('play')}</button>
      </div>`).join('');
    for (const btn of list.querySelectorAll('[data-pz]')) {
      btn.onclick = () => loadPuzzleById(btn.dataset.pz);
    }
    $('puzzleDialog').showModal();
  }

  // ---- Mode Dialog ----
  let draftMode = 'solo';
  function openModeDialog() {
    draftMode = mode;
    for (const b of document.querySelectorAll('#modeSegRow .seg-btn')) {
      b.classList.toggle('active', b.dataset.mode === draftMode);
    }
    $('p2pLobbyBox').hidden = draftMode !== 'p2p';
    $('rScoring').value = prefs.rules.scoring;
    $('rVulMode').value = prefs.rules.vulMode;
    $('assistPolicySelect').value = prefs.assistPolicy;
    for (const b of document.querySelectorAll('#presetSegRow .seg-btn')) {
      b.classList.toggle('active', b.dataset.preset === prefs.rules.scoring);
    }
    renderSeatConfig();
    $('modeDialog').showModal();
  }

  function renderSeatConfig() {
    const box = $('seatConfigBox');
    if (draftMode === 'p2p') { box.innerHTML = ''; return; }
    box.innerHTML = [0, 1, 2, 3].map(s => `
      <div class="seat-cfg-row">
        <span>${t('seat' + s)}</span>
        <select class="ctrl-select" data-seat-cfg="${s}">
          <option value="human"${seats[s] === 'human' ? ' selected' : ''}>${t('roleHuman')}</option>
          <option value="ai"${seats[s] === 'ai' ? ' selected' : ''}>${t('roleAI')}</option>
        </select>
      </div>`).join('');
    for (const sel of box.querySelectorAll('[data-seat-cfg]')) {
      sel.onchange = () => {
        const s = Number(sel.dataset.seatCfg);
        seats[s] = sel.value;
      };
    }
  }

  // ---- P2P Online + SRA 13-card Deal (plus Dummy key reveal!) ----
  function allocateFreeSeat() {
    const occupied = new Set();
    for (const meta of p2pPeers.values()) {
      if (meta.role === 'player' && Number.isInteger(meta.seat)) occupied.add(meta.seat);
    }
    for (const s of [1, 2, 3]) if (!occupied.has(s)) return s;
    return -1;
  }

  function startP2PSession({ isHost, roomCode, role, transport }) {
    cleanup({ closeP2P: true });
    if (!window.BridgeP2P) {
      toast('P2P module unavailable offline.');
      return;
    }
    const cleanCode = isHost ? (window.BridgeP2P.normalizeRoomCode(roomCode) || window.BridgeP2P.genRoomCode()) : window.BridgeP2P.normalizeRoomCode(roomCode);
    if (!cleanCode || cleanCode.length < 4) {
      toast(t('enterRoomCode'));
      return;
    }
    mode = 'p2p';
    p2pRole = role || 'player';
    p2pRoomCode = cleanCode;
    p2pMySeat = isHost ? 0 : (role === 'spectator' ? -1 : 1);
    p2pPeers.clear();
    p2pTokenToSeat.clear();
    p2pCryptoVerified = false;
    p2pDummyKeysOpen = false;
    p2pSyncedSeq = -1;

    const infoEl = $('p2pRoomInfo');
    infoEl.hidden = false;
    $('p2pLeaveRow').hidden = false;

    p2p = new window.BridgeP2P.PeerTransport({
      mode: transport || $('p2pTransportSelect')?.value || 'webrtc',
      roomCode: cleanCode,
      isHost,
      role: p2pRole,
      onStatus: (st, detail) => {
        if (st === 'ready') {
          infoEl.textContent = isHost ? t('roomCreated', { code: cleanCode }) : t('roomJoined', { code: cleanCode });
          if (isHost) dealP2PRound();
        } else if (st === 'connected') {
          infoEl.textContent = t('roomJoined', { code: cleanCode });
        } else if (st === 'rejected' || st === 'error') {
          toast('P2P: ' + detail);
        }
      },
      onPeerJoin: (peerId, jRole, joinMsg) => {
        if (isHost) {
          if (jRole === 'player') {
            const tok = joinMsg?.reconnectToken || '';
            let assigned = -1;
            let reconnected = false;
            if (tok && p2pTokenToSeat.has(tok)) {
              const prevSeat = p2pTokenToSeat.get(tok);
              const takenByOther = [...p2pPeers.entries()].some(([id, m]) => id !== peerId && m.role === 'player' && m.seat === prevSeat);
              if (!takenByOther) {
                assigned = prevSeat;
                reconnected = true;
              }
            }
            if (assigned < 0) assigned = allocateFreeSeat();
            if (assigned < 0) {
              p2p.sendTo(peerId, { type: '_rejected', reason: 'room_full' });
              return;
            }
            // Cancel any pending reconnect timeout for this seat/peer
            for (const [oldId, timer] of p2pReconnectTimers.entries()) {
              if (oldId === peerId || p2pPeers.get(oldId)?.seat === assigned || (tok && p2pPeers.get(oldId)?.reconnectToken === tok)) {
                clearTimeout(timer);
                p2pReconnectTimers.delete(oldId);
                if (oldId !== peerId) p2pPeers.delete(oldId);
              }
            }
            p2pPeers.set(peerId, { seat: assigned, role: 'player', reconnectToken: tok });
            if (tok) p2pTokenToSeat.set(tok, assigned);
            controllerEpoch += 1;
            if (state) state.controllerEpoch = controllerEpoch;
            p2p.sendTo(peerId, { type: 'seat_assign', seat: assigned, roomCode: cleanCode });
            if (!p2pLastRoundObj && !reconnected) {
              dealP2PRound();
            } else {
              syncP2PState();
            }
          } else {
            p2pPeers.set(peerId, { seat: -1, role: 'spectator', reconnectToken: '' });
            p2p.sendTo(peerId, {
              type: 'state_sync',
              state: C.sanitizeStateForPlayer(state, -1, { showdown: state?.phase === 'done' }),
              cryptoVerified: p2pCryptoVerified
            });
          }
          const playerCount = [...p2pPeers.values()].filter(m => m.role === 'player').length;
          infoEl.textContent = t('roomWaiting', {
            code: cleanCode,
            p: Math.min(4, 1 + playerCount),
            s: p2p.spectatorIds.size
          });
        }
      },
      onPeerLeave: (peerId, reason) => {
        const oldTimer = p2pReconnectTimers.get(peerId);
        if (oldTimer) {
          clearTimeout(oldTimer);
          p2pReconnectTimers.delete(peerId);
        }
        if (reason === 'voluntary') {
          const meta = p2pPeers.get(peerId);
          if (meta?.reconnectToken) p2pTokenToSeat.delete(meta.reconnectToken);
          p2pPeers.delete(peerId);
          controllerEpoch += 1;
          if (state) state.controllerEpoch = controllerEpoch;
          toast('Peer left — AI takes over seat.');
          scheduleAI();
        } else {
          // 90s reconnect window
          const timer = setTimeout(() => {
            const meta = p2pPeers.get(peerId);
            if (meta?.reconnectToken) p2pTokenToSeat.delete(meta.reconnectToken);
            p2pPeers.delete(peerId);
            p2pReconnectTimers.delete(peerId);
            controllerEpoch += 1;
            if (state) state.controllerEpoch = controllerEpoch;
            scheduleAI();
          }, window.BridgeP2P.RECONNECT_WINDOW_MS);
          p2pReconnectTimers.set(peerId, timer);
        }
      },
      onMessage: (msg, fromPeer) => handleP2PMessage(msg, fromPeer)
    });
    p2p.start();
    renderAll();
  }

  function dealP2PRound() {
    if (!p2p?.isHost) return;
    const round = MP.runFullProtocol(['S', 'W', 'N', 'E'], { deckSize: 52, handSize: 13 });
    p2pLastRoundObj = round;
    const handsObj = round.dealHands();
    const hands = [handsObj.S, handsObj.W, handsObj.N, handsObj.E];
    const proof = round.buildProofBundle();
    const verified = MP.verifyProofBundle(proof).ok;
    startNewBoard({ hands, cryptoVerified: verified, keepBoardNo: true, keepRoundObj: true });
    syncP2PState();
  }

  function handleP2PMessage(msg, fromPeer) {
    if (!msg || typeof msg !== 'object') return;
    if (p2p?.isHost) {
      const peerMeta = p2pPeers.get(fromPeer);
      if (!peerMeta || peerMeta.role !== 'player' || !Number.isInteger(peerMeta.seat)) return;
      if (msg.type === 'bid_req') {
        if (state?.phase !== 'auction' || state.turnSeat !== peerMeta.seat) return;
        submitBid(msg.call, null, true, { reqId: msg.reqId, seq: msg.seq, controllerEpoch: msg.controllerEpoch });
      } else if (msg.type === 'play_req') {
        if (state?.phase !== 'play' || getActingControllerSeat() !== peerMeta.seat) return;
        submitCard(msg.card, true, { reqId: msg.reqId, seq: msg.seq, controllerEpoch: msg.controllerEpoch });
      } else if (msg.type === 'undo_req') {
        if (!undoStack.length) {
          p2p.sendTo(fromPeer, { type: 'undo_res', accepted: false, reqId: msg.reqId });
          return;
        }
        pendingUndoReq = { fromPeer, fromSeat: peerMeta.seat, reqId: msg.reqId };
        openUndoConsent(peerMeta.seat);
      } else if (msg.type === 'undo_res') {
        if (pendingUndoReq && pendingUndoReq.awaitingRemote) {
          pendingUndoReq = null;
          if (msg.accepted) executeUndoNow();
          else toast(t('undoDeclined'));
        }
      }
      return;
    }
    // Guest / Spectator: strictly accept authoritative snapshots from Host (never mutate filtered snapshots!)
    if (msg.type === 'seat_assign') {
      p2pMySeat = Number.isInteger(msg.seat) ? msg.seat : -1;
      renderAll();
    } else if (msg.type === 'state_sync' && msg.state && typeof msg.state === 'object') {
      if (typeof msg.state.seq === 'number' && msg.state.seq < p2pSyncedSeq) {
        return; // Discard stale out-of-order snapshot
      }
      if (typeof msg.state.seq === 'number') p2pSyncedSeq = msg.state.seq;
      const wasDone = state?.phase === 'done';
      state = msg.state;
      if (typeof msg.cryptoVerified === 'boolean') p2pCryptoVerified = msg.cryptoVerified;
      if (state.dummyRevealed) p2pDummyKeysOpen = true;
      selectedCard = null;
      hintedCard = null;
      evalCache = null;
      evalCacheKey = '';
      if (!wasDone && state.phase === 'done' && state.result) recordBoardResult();
      renderAll();
    } else if (msg.type === 'dummy_revealed') {
      p2pDummyKeysOpen = true;
      if (state && Number.isInteger(msg.dummySeat) && Array.isArray(msg.dummyHand)) {
        state.dummyRevealed = true;
        if (!state.hands[msg.dummySeat]?.length) state.hands[msg.dummySeat] = msg.dummyHand.slice();
      }
      toast(t('dummyKeyVerified'));
      renderAll();
    } else if (msg.type === 'undo_req' && p2pRole === 'player') {
      pendingUndoReq = { fromHost: true, fromSeat: Number.isInteger(msg.fromSeat) ? msg.fromSeat : 0, reqId: msg.reqId };
      openUndoConsent(pendingUndoReq.fromSeat);
    } else if (msg.type === 'undo_res') {
      if (msg.accepted) toast(t('undoAccepted'));
      else toast(t('undoDeclined'));
    }
  }

  // ---- Wire Events ----
  function wireEvents() {
    $('language').onchange = e => {
      const v = e.target.value;
      if (v === 'auto') {
        storeRemove(STORE_LANG);
        applyLanguage(detectLanguage(navigator.languages, navigator.language));
      } else {
        storeSet(STORE_LANG, v);
        applyLanguage(v);
      }
    };
    $('levelSelect').onchange = e => {
      prefs.level = Number(e.target.value) || 4;
      savePrefs();
      toast(t('aiLevel', { n: prefs.level }));
      renderEval();
    };
    $('help').onclick = () => $('helpDialog').showModal();
    $('shareBtn').onclick = openShareDialog;
    $('resultShareBtn').onclick = openShareDialog;
    if ($('resultCloseBtn')) {
      $('resultCloseBtn').onclick = () => {
        resultHiddenForReview = true;
        reviewTrickIdx = Math.max(0, (state?.tricks?.length || 1) - 1);
        renderAll();
      };
    }
    $('resultReplayBtn').onclick = () => {
      resultHiddenForReview = true;
      reviewTrickIdx = Math.max(0, (state?.tricks?.length || 1) - 1);
      renderAll();
    };
    $('reviewPrevBtn').onclick = () => {
      if (reviewTrickIdx > 0) { reviewTrickIdx -= 1; renderSeats(); }
    };
    $('reviewNextBtn').onclick = () => {
      if (state && reviewTrickIdx < state.tricks.length - 1) { reviewTrickIdx += 1; renderSeats(); }
    };
    $('reviewResultBtn').onclick = () => {
      resultHiddenForReview = false;
      renderAll();
    };
    $('resultNextBtn').onclick = () => {
      if (mode === 'p2p') {
        if (p2p?.isHost) dealP2PRound();
        else toast(t('notYourTurn'));
        return;
      }
      const resetRub = state.rules.scoring === 'rubber' && state.rubberState?.rubberOver;
      startNewBoard({ resetRubber: resetRub });
    };
    $('newRoundBtn').onclick = () => {
      if (mode === 'p2p') {
        if (p2p?.isHost) dealP2PRound();
        else toast(t('notYourTurn'));
        return;
      }
      startNewBoard();
    };
    $('mqNewBtn').onclick = () => {
      if (mode === 'p2p') {
        if (p2p?.isHost) dealP2PRound();
        else toast(t('notYourTurn'));
        return;
      }
      startNewBoard();
    };
    $('modeBadge').onclick = openModeDialog;
    $('modeBtn').onclick = openModeDialog;
    $('mqModeBtn').onclick = openModeDialog;
    $('evalToggleBtn').onclick = toggleEval;
    $('evalStatusTag').onclick = toggleEval;
    $('mqEvalBtn').onclick = toggleEval;
    $('undoBtn').onclick = performUndo;
    $('mqUndoBtn').onclick = performUndo;
    $('redoBtn').onclick = performForward;
    $('undoAcceptBtn').onclick = () => {
      $('undoReqDialog').close();
      const req = pendingUndoReq;
      pendingUndoReq = null;
      if (mode === 'p2p' && !p2p?.isHost && req?.fromHost) {
        p2p.sendTo(p2p.hostPeerId, { type: 'undo_res', accepted: true, reqId: req.reqId });
        return;
      }
      executeUndoNow();
      if (mode === 'p2p' && p2p?.isHost && req?.fromPeer) {
        p2p.sendTo(req.fromPeer, { type: 'undo_res', accepted: true, reqId: req.reqId });
      }
    };
    $('undoDeclineBtn').onclick = () => {
      $('undoReqDialog').close();
      const req = pendingUndoReq;
      pendingUndoReq = null;
      if (mode === 'p2p' && !p2p?.isHost && req?.fromHost) {
        p2p.sendTo(p2p.hostPeerId, { type: 'undo_res', accepted: false, reqId: req.reqId });
        return;
      }
      if (mode === 'p2p' && p2p?.isHost && req?.fromPeer) {
        p2p.sendTo(req.fromPeer, { type: 'undo_res', accepted: false, reqId: req.reqId });
      }
      toast(t('undoDeclined'));
    };
    $('sortBtn').onclick = () => { sortMode = sortMode === 'suit' ? 'rank' : 'suit'; renderHandAndActions(); };
    $('clearSelBtn').onclick = () => { selectedCard = null; renderAll(); };
    $('hintBtn').onclick = () => {
      if (!canHumanActNow()) { toast(t('notYourTurn')); return; }
      const hintViewer = state.phase === 'play' ? getActingControllerSeat() : state.turnSeat;
      const vs = C.buildVisibleState(state, hintViewer);
      if (state.phase === 'auction') {
        const rec = AI.saycRecommend(vs, 6);
        toast(`${t('evalRecCall', { c: C.formatCall(rec.call) })} — ${t(rec.reasonKey, rec.reasonArgs)}`);
      } else if (state.phase === 'play') {
        const ev = AI.evaluate(vs, { opponentLevel: 6 });
        hintedCard = ev.bestCard;
        if (ev.candidates[0]) {
          toast(`${PC.cardLabel(ev.bestCard)} · ${t(ev.candidates[0].tagKey)}`);
        }
        renderAll();
      }
    };
    $('puzzleHintBtn').onclick = () => $('hintBtn').click();
    $('takeOverBtn').onclick = () => { declarerTakeover = true; renderAll(); };

    // Mini-Bridge buttons
    $('mbAutoBtn').onclick = () => {
      if (!state?.miniBridge) return;
      $('mbLevelSelect').value = String(state.miniBridge.suggestedLevel);
      $('mbStrainSelect').value = String(state.miniBridge.suggestedStrain);
      toast(t('miniBridgeAuto', { c: `${state.miniBridge.suggestedLevel}${C.STRAIN_SYMBOLS[state.miniBridge.suggestedStrain]}` }));
    };
    $('mbStartBtn').onclick = () => {
      if (state.phase !== 'minibridge_select') return;
      if (mode === 'p2p' && !p2p?.isHost) { toast(t('notYourTurn')); return; }
      C.applyAction(state, {
        type: 'minibridge',
        level: Number($('mbLevelSelect').value),
        strain: Number($('mbStrainSelect').value),
        reqId: nextReqId('mb')
      });
      actionSeq = Math.max(actionSeq, state.seq || 0);
      moveLogItems.push(`${seatDisplayName(state.contract.declarer)}: ${C.formatContract(state.contract, false)}`);
      if (mode === 'p2p' && p2p?.isHost) syncP2PState();
      renderAll();
      scheduleAI();
    };

    // Pass-and-Play curtain
    $('curtainRevealBtn').onclick = () => {
      revealedForSeat = pendingCurtainSeat;
      pendingCurtainSeat = -1;
      $('passCurtain').hidden = true;
      renderAll();
    };

    // Score reset (R099 two-tap confirmation to prevent accidental wipe)
    const disarmResetBtn = () => {
      clearTimeout(resetConfirmTimer);
      resetConfirmTimer = null;
      resetConfirmArmed = false;
      const btn = $('resetScoreBtn');
      if (btn) {
        btn.textContent = t('resetScores');
        btn.classList.remove('confirm-danger');
      }
    };
    $('resetScoreBtn').onclick = () => {
      const btn = $('resetScoreBtn');
      if (!resetConfirmArmed) {
        resetConfirmArmed = true;
        btn.textContent = t('confirmReset');
        btn.classList.add('confirm-danger');
        clearTimeout(resetConfirmTimer);
        resetConfirmTimer = setTimeout(disarmResetBtn, 4000);
        return;
      }
      disarmResetBtn();
      const target = mode === 'solo' ? prefs.statsSolo : prefs.statsMulti;
      target.boards = 0; target.nsWins = 0; target.ewWins = 0; target.nsTotal = 0; target.ewTotal = 0;
      savePrefs();
      renderScoreboard();
      toast(t('scoresReset'));
    };

    // Side & Mobile Tabs
    for (const btn of document.querySelectorAll('.side-tab-btn')) {
      btn.onclick = () => switchSideTab(btn.dataset.sideTarget);
    }
    for (const btn of document.querySelectorAll('.tab-btn')) {
      btn.onclick = () => switchMobileTab(btn.dataset.tabTarget);
    }

    // Dialog close buttons
    for (const btn of document.querySelectorAll('[data-close]')) {
      btn.onclick = () => $(btn.dataset.close)?.close();
    }

    // Mode dialog segments
    for (const btn of document.querySelectorAll('#modeSegRow .seg-btn')) {
      btn.onclick = () => {
        draftMode = btn.dataset.mode;
        for (const b of document.querySelectorAll('#modeSegRow .seg-btn')) {
          b.classList.toggle('active', b === btn);
        }
        $('p2pLobbyBox').hidden = draftMode !== 'p2p';
        renderSeatConfig();
      };
    }
    for (const btn of document.querySelectorAll('#presetSegRow .seg-btn')) {
      btn.onclick = () => {
        const p = C.RULE_PRESETS[btn.dataset.preset];
        if (!p) return;
        $('rScoring').value = p.scoring;
        $('rVulMode').value = p.vulMode;
        for (const b of document.querySelectorAll('#presetSegRow .seg-btn')) {
          b.classList.toggle('active', b === btn);
        }
      };
    }

    $('applyModeBtn').onclick = () => {
      prefs.rules = C.normalizeRules({ scoring: $('rScoring').value, vulMode: $('rVulMode').value });
      prefs.assistPolicy = $('assistPolicySelect').value;
      prefs.felt = $('feltSelect').value;
      prefs.fourColor = $('fourColorToggle').checked;
      savePrefs();
      applyAppearance();

      if (draftMode === 'p2p') {
        $('modeDialog').close();
        if (!p2p) toast(t('enterRoomCode'));
        else toast(t('modeChanged', { m: t('modeP2P') }));
        renderAll();
        return;
      }
      cleanup({ closeP2P: true });
      mode = draftMode;
      if (mode === 'solo') seats = ['human', 'ai', 'ai', 'ai'];
      p2pRoomCode = '';
      if ($('p2pRoomInfo')) $('p2pRoomInfo').hidden = true;
      if ($('p2pLeaveRow')) $('p2pLeaveRow').hidden = true;
      $('modeDialog').close();
      startNewBoard({ keepBoardNo: true, resetRubber: true });
      toast(t('modeChanged', { m: t(mode === 'local' ? 'modeLocal' : 'modeSolo') }));
    };

    // P2P buttons
    $('createRoomBtn').onclick = () => {
      const code = window.BridgeP2P?.genRoomCode() || 'BRG1';
      startP2PSession({ isHost: true, roomCode: code, role: 'player' });
    };
    $('joinRoomBtn').onclick = () => {
      const code = $('joinRoomInput').value;
      startP2PSession({ isHost: false, roomCode: code, role: 'player' });
    };
    $('spectateBtn').onclick = () => {
      const code = $('joinRoomInput').value;
      startP2PSession({ isHost: false, roomCode: code, role: 'spectator' });
    };
    $('leaveToAiBtn').onclick = () => {
      cleanup({ closeP2P: true, voluntary: true, resetMode: true });
      renderAll();
      scheduleAI();
      toast(t('modeChanged', { m: t('modeSolo') }));
    };
    $('disconnectBtn').onclick = () => {
      cleanup({ closeP2P: true, resetMode: true });
      renderAll();
      scheduleAI();
      toast(t('modeChanged', { m: t('modeSolo') }));
    };

    // Appearance sync from Help dialog
    const syncLook = (felt, fc) => {
      prefs.felt = felt;
      prefs.fourColor = Boolean(fc);
      savePrefs();
      applyAppearance();
      renderAll();
    };
    $('feltSelect').onchange = e => syncLook(e.target.value, $('fourColorToggle').checked);
    $('fourColorToggle').onchange = e => syncLook($('feltSelect').value, e.target.checked);
    $('helpFeltSelect').onchange = e => syncLook(e.target.value, $('helpFourColor').checked);
    if ($('helpAiSpeedSelect')) {
      $('helpAiSpeedSelect').onchange = e => { prefs.aiSpeed = e.target.value; savePrefs(); };
    }
    const feltArea = document.querySelector('.table-felt');
    if (feltArea) {
      feltArea.addEventListener('click', e => {
        if (e.target.closest('button, a, select, input, .player-hand, .round-result')) return;
        flushPendingPacing();
      });
    }
    $('helpFourColor').onchange = e => syncLook($('helpFeltSelect').value, e.target.checked);
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      btn.onclick = () => { prefs.shellTheme = btn.dataset.swatch || 'warm'; savePrefs(); applyShellTheme(); };
    });
    if ($('helpShellColor')) {
      $('helpShellColor').oninput = e => { prefs.shellCustomColor = e.target.value; prefs.shellTheme = 'custom'; savePrefs(); applyShellTheme(); };
    }

    // Record I/O
    $('ioBtn').onclick = openIoDialog;
    $('ioCopyBtn').onclick = async () => {
      try { await copyWithFallback($('ioTextarea').value); toast(t('copied')); }
      catch { $('ioTextarea').select(); toast(t('copyFailed')); }
    };
    $('ioDownloadBtn').onclick = () => {
      const blob = new Blob([$('ioTextarea').value], { type: 'text/plain;charset=utf-8' });
      const u = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.setAttribute('href', u);
      a.download = `bridge-board-${state.boardNo}.txt`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(u), 2000);
    };
    $('ioImportBtn').onclick = () => {
      const txt = $('ioTextarea').value.trim();
      if (!txt) {
        $('ioStatus').textContent = t('ioEmpty');
        return;
      }
      try {
        const parsed = C.parseRecord(txt);
        cleanup({ closeP2P: true, resetMode: true });
        state = parsed;
        actionSeq = Math.max(actionSeq, state.seq || 0) + 1;
        state.seq = actionSeq;
        state.controllerEpoch = controllerEpoch;
        prefs.rules = Object.assign({}, parsed.rules);
        boardNo = parsed.boardNo;
        activePuzzle = null;
        selectedCard = null;
        hintedCard = null;
        resultHiddenForReview = false;
        declarerTakeover = false;
        revealedForSeat = -1;
        pendingCurtainSeat = -1;
        lastRecordedResult = null;
        undoStack = [];
        redoStack = [];
        moveLogItems = [];
        for (const a of parsed.auction) moveLogItems.push(`${seatDisplayName(a.seat)}: ${C.formatCall(a.call)}`);
        for (const tr of parsed.tricks) {
          moveLogItems.push(tr.plays.map(p => `${seatDisplayName(p.seat)}:${PC.cardLabel(p.card)}`).join(' · '));
        }
        $('ioStatus').textContent = t('ioLoaded');
        toast(t('ioLoaded'));
        $('ioDialog').close();
        renderAll();
        scheduleAI();
      } catch (e) {
        $('ioStatus').textContent = t('ioInvalid', { msg: e.message || e });
      }
    };

    // Puzzles
    $('puzzleBtn').onclick = openPuzzleDialog;
    if ($('modePuzzleBtn')) {
      $('modePuzzleBtn').onclick = () => {
        $('modeDialog').close();
        openPuzzleDialog();
      };
    }

    // Share actions
    $('shareCopyLinkBtn').onclick = async () => {
      try { await copyWithFallback($('shareUrlInput').value); toast(t('copied')); }
      catch { $('shareUrlInput').select(); toast(t('copyFailed')); }
    };
    if ($('shareCopySummaryBtn')) {
      $('shareCopySummaryBtn').onclick = async () => {
        const shareUrl = $('shareUrlInput').value;
        const ct = state?.contract && !state.contract.passedOut
          ? C.formatContract(state.contract, C.isTeamVul(state.vul, state.contract.declaringTeam))
          : (state?.contract?.passedOut ? t('passedOut') : t('contractNone'));
        const tricksTxt = `NS ${state?.tricksWon?.[0] ?? 0} : EW ${state?.tricksWon?.[1] ?? 0}`;
        let scoreLine = '';
        if (state?.phase === 'done' && state.result && !state.result.passedOut) {
          let ns = state.result.nsDelta;
          let ew = state.result.ewDelta;
          if (state.rules.scoring === 'rubber' && state.rubberState?.rubberOver && state.rubberState.rubberBonus) {
            if (state.rubberState.rubberWinner === 0) { ns += state.rubberState.rubberBonus; ew -= state.rubberState.rubberBonus; }
            else if (state.rubberState.rubberWinner === 1) { ew += state.rubberState.rubberBonus; ns -= state.rubberState.rubberBonus; }
          }
          scoreLine = ` · NS ${ns >= 0 ? '+' + ns : ns} / EW ${ew >= 0 ? '+' + ew : ew}`;
        }
        const summary = `${t('appTitle')} · ${t('boardLabel', { n: state?.boardNo || 1 })} · ${ct} (${tricksTxt})${scoreLine}\n${shareUrl}`;
        try { await copyWithFallback(summary); toast(t('copied')); }
        catch { toast(t('copyFailed')); }
      };
    }
    $('shareCopyRecordBtn').onclick = async () => {
      const rec = C.serializeRecord(state);
      try { await copyWithFallback(rec); toast(t('copied')); }
      catch { toast(t('copyFailed')); }
    };
    $('shareNativeBtn').onclick = async () => {
      try { await navigator.share({ title: t('appTitle'), url: $('shareUrlInput').value }); } catch { /* cancelled */ }
    };

    // Keyboard shortcuts (? opens Help, Esc closes dialogs)
    document.addEventListener('keydown', e => {
      if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === '?' && !$('helpDialog').open) {
        e.preventDefault();
        $('helpDialog').showModal();
      }
    });

    window.addEventListener('beforeunload', () => cleanup({ closeP2P: true }));

    // Global fatal error escape hatch (safe replace without calling prohibited reload method)
    window.addEventListener('error', ev => {
      $('fatalMsg').textContent = String(ev.message || 'Runtime error');
      $('fatalOverlay').hidden = false;
    });
    window.addEventListener('unhandledrejection', ev => {
      $('fatalMsg').textContent = String(ev.reason?.message || ev.reason || 'Unhandled promise rejection');
      $('fatalOverlay').hidden = false;
    });
    $('fatalResetBtn').onclick = () => {
      storeRemove(STORE_STATE);
      storeRemove(STORE_LANG);
      location.replace(location.href);
    };
    $('fatalReloadBtn').onclick = () => location.replace(location.href);
  }

  // Expose safe update hook for service worker
  window.bridgeCanRefresh = () => !state || state.phase === 'done' || (state.auction.length === 0 && state.tricks.length === 0);

  // Public automation / E2E inspection handle
  window.BridgeApp = {
    getState: () => ({
      phase: state?.phase,
      boardNo: state?.boardNo,
      vul: state?.vul,
      dealer: state?.dealer,
      turnSeat: state?.turnSeat,
      contract: state?.contract,
      dummyRevealed: state?.dummyRevealed,
      handCount: state?.hands?.[getActiveViewerSeat()]?.length ?? 0,
      auctionLen: state?.auction?.length ?? 0,
      tricksPlayed: state?.tricks?.length ?? 0,
      scoring: prefs.rules.scoring,
      room: p2pRoomCode,
      cryptoVerified: p2pCryptoVerified,
      selectedCard,
      evalEnabled
    }),
    setRulesPreset: preset => {
      const p = C.RULE_PRESETS[preset];
      if (!p) throw new Error('Unknown preset ' + preset);
      prefs.rules = Object.assign({}, p);
      savePrefs();
      startNewBoard({ keepBoardNo: true, resetRubber: true });
    },
    loadPuzzle: id => loadPuzzleById(id),
    startLocalP2P: opts => startP2PSession(Object.assign({}, opts, { transport: 'local' })),
    submitBid: call => submitBid(call),
    submitCard: card => submitCard(card),
    newBoard: () => startNewBoard()
  };

  // ---- Boot ----
  function boot() {
    applyAppearance();
    initPaneResizer();
    wireEvents();
    applyLanguage(resolveInitialLang());

    const params = new URLSearchParams(location.search);
    const pz = params.get('puzzle');
    const rm = params.get('room');
    if (pz && C.PUZZLES.some(p => p.id === pz)) {
      loadPuzzleById(pz);
    } else if (rm && rm.trim().length >= 4) {
      startP2PSession({ isHost: false, roomCode: rm.trim(), role: 'player' });
    } else {
      startNewBoard({ keepBoardNo: true });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();

async function copyWithFallback(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Clipboard access can be unavailable even on a secure origin.
  }
  const active = document.activeElement;
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.value = text;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;font-size:16px';
  (active?.closest('dialog[open]') || document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    if (!document.execCommand('copy')) throw new Error('Copy unavailable');
  } finally {
    field.remove();
    active?.focus({ preventScroll: true });
  }
}
