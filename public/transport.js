'use strict';

/**
 * Dual-Mode Transport Layer for Forbidden Words Party:
 *  1) Local LAN Mode (WebSocket to server/index.js — 100% offline capable)
 *  2) Firebase Serverless Mode (Hosting + Realtime Database + Anonymous Auth — Spark Free Plan)
 *
 * Exposes `window.GameTransport` with a unified API for both Host and Player UIs.
 */
(function (global) {
  const FIREBASE_SDK_BASE = 'https://www.gstatic.com/firebasejs/11.0.2';
  const HOST_ROOM_KEY = 'fw_firebase_host_room_v1';
  const CONFIG_OVERRIDE_KEY = 'fw_firebase_config_override_v1';

  const WP = global.WordPacks;

  function makeId(prefix = 'id') {
    return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function cleanRoomCode(raw) {
    return String(raw || '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6);
  }

  function generateQrSvg(text) {
    if (typeof global.qrcode === 'function') {
      try {
        const qr = global.qrcode(0, 'M');
        qr.addData(String(text));
        qr.make();
        return qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
      } catch {
        // fallback below
      }
    }
    return `<div style="padding:18px;color:#333;font-size:0.85rem;">QR unavailable</div>`;
  }

  function getDefaultPublicState() {
    return {
      phase: 'lobby',
      round: 0,
      roundFinalized: false,
      hostSecretReveal: false,
      customWordCount: 0,
      settings: {
        selectedPacks: ['general', 'newyear'],
        durationSec: 300,
        playMode: 'secret',
        allowPlayerKill: true,
        points: { kill: 2, survive: 1, guess: 2 },
      },
      timer: {
        endsAt: null,
        paused: false,
        pausedRemainingSec: null,
      },
      usedWords: [],
      killFeed: [],
      lastEvent: null,
    };
  }

  function computeRemainingSec(publicState, now) {
    if (!publicState || publicState.phase !== 'playing') return 0;
    const dur = (publicState.settings && publicState.settings.durationSec) || 0;
    if (dur <= 0) return null;
    const timer = publicState.timer || {};
    if (timer.paused) {
      return Math.max(0, Math.ceil(timer.pausedRemainingSec || 0));
    }
    if (!timer.endsAt) return 0;
    return Math.max(0, Math.ceil((timer.endsAt - now) / 1000));
  }

  function normalizePlayersArray(playersObj) {
    if (!playersObj || typeof playersObj !== 'object') return [];
    return Object.entries(playersObj)
      .map(([id, p]) => ({
        id,
        name: p.name || 'ผู้เล่น',
        avatar: p.avatar || '🦊',
        score: Number(p.score) || 0,
        kills: Number(p.kills) || 0,
        roundsSurvived: Number(p.roundsSurvived) || 0,
        connected: Boolean(p.connected),
        joinedAt: Number(p.joinedAt) || 0,
        inRound: Boolean(p.inRound),
        alive: Boolean(p.alive),
        eliminatedAt: p.eliminatedAt || null,
        eliminatedBy: p.eliminatedBy || null,
        guessSubmitted: Boolean(p.guessSubmitted),
        guessCorrect: Boolean(p.guessCorrect),
      }))
      .sort((a, b) => a.joinedAt - b.joinedAt || a.name.localeCompare(b.name, 'th'));
  }

  function sortLeaderboard(players) {
    return players
      .slice()
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.kills - a.kills ||
          a.name.localeCompare(b.name, 'th')
      );
  }

  async function detectLanServer() {
    const params = new URLSearchParams(global.location.search);
    if (params.get('backend') === 'firebase') return false;
    if (params.get('backend') === 'lan') return true;
    const host = (global.location && global.location.hostname) || '';
    if (host.endsWith('.web.app') || host.endsWith('.firebaseapp.com')) {
      return false;
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 900);
      const res = await fetch('/api/health', {
        cache: 'no-store',
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return false;
      const data = await res.json();
      return Boolean(data && data.ok);
    } catch {
      return false;
    }
  }

  async function resolveFirebaseConfig() {
    let config = {};

    // 1. Firebase Hosting auto-generated config (zero manual setup on *.web.app)
    try {
      const res = await fetch('/__/firebase/init.json', { cache: 'no-store' });
      if (res.ok) {
        const autoCfg = await res.json();
        if (autoCfg && typeof autoCfg === 'object') {
          config = { ...config, ...autoCfg };
        }
      }
    } catch {
      // ignore when not hosted on Firebase Hosting
    }

    // 2. Explicit config from public/firebase-config.js
    if (global.LUMEI_FIREBASE_CONFIG && typeof global.LUMEI_FIREBASE_CONFIG === 'object') {
      for (const [k, v] of Object.entries(global.LUMEI_FIREBASE_CONFIG)) {
        if (v) config[k] = v;
      }
    }

    // 3. Optional local override saved via setup helper
    try {
      const saved = global.localStorage.getItem(CONFIG_OVERRIDE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          config = { ...config, ...parsed };
        }
      }
    } catch {
      // ignore
    }

    // Auto-derive default RTDB URL if projectId exists but databaseURL is omitted
    if (!config.databaseURL && config.projectId) {
      config.databaseURL = `https://${config.projectId}-default-rtdb.firebaseio.com`;
    }

    if (config.apiKey && config.projectId && config.databaseURL) {
      return config;
    }
    return null;
  }

  async function loadFirebaseModules() {
    const [appMod, authMod, dbMod] = await Promise.all([
      import(`${FIREBASE_SDK_BASE}/firebase-app.js`),
      import(`${FIREBASE_SDK_BASE}/firebase-auth.js`),
      import(`${FIREBASE_SDK_BASE}/firebase-database.js`),
    ]);
    return { appMod, authMod, dbMod };
  }

  // =========================================================================
  // 1. LAN WebSocket Transport (connects to local server/index.js)
  // =========================================================================
  class LanTransport {
    constructor(role, handlers) {
      this.mode = 'lan';
      this.role = role;
      this.handlers = handlers;
      this.ws = null;
      this.includeSecrets = false;
      this.closed = false;
    }

    async start() {
      this._connect();
      return { mode: 'lan', roomCode: null };
    }

    _connect() {
      if (this.closed) return;
      const proto = global.location.protocol === 'https:' ? 'wss:' : 'ws:';
      this.ws = new WebSocket(`${proto}//${global.location.host}`);

      this.ws.addEventListener('open', () => {
        this.handlers.onConnection?.(true, 'เชื่อมต่อ Local Server แล้ว · พร้อมเล่น!');
        if (this.role === 'host') {
          this.send({ type: 'host:init', includeSecrets: this.includeSecrets });
        } else {
          this.handlers.onSocketReady?.();
        }
      });

      this.ws.addEventListener('message', (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'state') this.handlers.onState?.(msg.state);
        else if (msg.type === 'tick') this.handlers.onTick?.(msg.remainingSec, msg.timerPaused);
        else if (msg.type === 'joined') this.handlers.onJoined?.(msg);
        else if (msg.type === 'toast') this.handlers.onToast?.(msg.message);
        else if (msg.type === 'kicked') this.handlers.onKicked?.(msg.message);
        else if (msg.type === 'error') this.handlers.onError?.(msg.message);
      });

      this.ws.addEventListener('close', () => {
        this.handlers.onConnection?.(false, 'ขาดการเชื่อมต่อ · กำลังต่อใหม่...');
        if (!this.closed) setTimeout(() => this._connect(), 1500);
      });
    }

    send(msg) {
      if (msg.type === 'host:set_secrets') {
        this.includeSecrets = Boolean(msg.includeSecrets);
      }
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(msg));
      }
    }
  }

  // =========================================================================
  // 2. Firebase Serverless RTDB Transport (Spark Free Plan, Multi-Room)
  // =========================================================================
  class FirebaseTransport {
    constructor(role, handlers, config) {
      this.mode = 'firebase';
      this.role = role;
      this.handlers = handlers;
      this.config = config;
      this.sdk = null;
      this.db = null;
      this.uid = null;
      this.roomCode = null;
      this.serverOffsetMs = 0;

      // Live cached room nodes
      this.publicState = getDefaultPublicState();
      this.playersObj = {};
      this.customWordsObj = {};
      this.guessesObj = {};
      this.secretsMap = {};
      this.includeSecrets = false;

      this.unsubs = [];
      this.secretUnsubs = new Map();
      this.tickTimer = null;
      this.joined = false;
      this.processingKills = new Set();
    }

    _now() {
      return Date.now() + this.serverOffsetMs;
    }

    _roomRef(subPath = '') {
      const { ref } = this.sdk.dbMod;
      const base = `rooms/${this.roomCode}`;
      return ref(this.db, subPath ? `${base}/${subPath}` : base);
    }

    _clearListeners() {
      for (const unsub of this.unsubs) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
      this.unsubs = [];
      for (const unsub of this.secretUnsubs.values()) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
      this.secretUnsubs.clear();
      if (this.tickTimer) {
        clearInterval(this.tickTimer);
        this.tickTimer = null;
      }
    }

    async start() {
      this.handlers.onConnection?.(false, 'กำลังเชื่อมต่อ Firebase...');
      this.sdk = await loadFirebaseModules();
      const { initializeApp, getApps } = this.sdk.appMod;
      const { getAuth, signInAnonymously } = this.sdk.authMod;
      const { getDatabase, ref, onValue } = this.sdk.dbMod;

      const app = getApps().length ? getApps()[0] : initializeApp(this.config);
      const auth = getAuth(app);
      const cred = await signInAnonymously(auth);
      this.uid = cred.user.uid;
      this.db = getDatabase(app);

      // Sync server clock offset for accurate cross-phone countdowns
      onValue(ref(this.db, '.info/serverTimeOffset'), (snap) => {
        this.serverOffsetMs = Number(snap.val()) || 0;
      });

      if (this.role === 'host') {
        await this._initHostRoom();
      } else {
        const params = new URLSearchParams(global.location.search);
        const urlRoom = cleanRoomCode(params.get('room'));
        this.roomCode = urlRoom || null;
        this.handlers.onConnection?.(true, 'เชื่อมต่อ Firebase Web แล้ว');
        this.handlers.onSocketReady?.({ roomCode: this.roomCode });
      }

      return { mode: 'firebase', roomCode: this.roomCode };
    }

    async _initHostRoom(forceNew = false) {
      const { get, set } = this.sdk.dbMod;
      this._clearListeners();
      this.secretsMap = {};

      const params = new URLSearchParams(global.location.search);
      const requested = forceNew
        ? ''
        : cleanRoomCode(params.get('room') || global.localStorage.getItem(HOST_ROOM_KEY));

      let chosenCode = '';

      if (requested) {
        const metaSnap = await get(this.sdk.dbMod.ref(this.db, `rooms/${requested}/meta`));
        if (!metaSnap.exists() || metaSnap.val().hostUid === this.uid) {
          chosenCode = requested;
        }
      }

      if (!chosenCode) {
        for (let attempt = 0; attempt < 8; attempt++) {
          const candidate = WP.generateRoomCode();
          const snap = await get(this.sdk.dbMod.ref(this.db, `rooms/${candidate}/meta`));
          if (!snap.exists()) {
            chosenCode = candidate;
            break;
          }
        }
      }

      if (!chosenCode) {
        throw new Error('ไม่สามารถสร้างรหัสห้องใหม่ได้ กรุณาลองอีกครั้ง');
      }

      this.roomCode = chosenCode;
      global.localStorage.setItem(HOST_ROOM_KEY, chosenCode);

      // Update browser URL quietly with ?room=XXXX
      const url = new URL(global.location.href);
      url.searchParams.set('room', chosenCode);
      global.history.replaceState({}, '', url.toString());

      // Ensure meta and publicState exist
      const metaRef = this._roomRef('meta');
      const metaSnap = await get(metaRef);
      if (!metaSnap.exists()) {
        await set(metaRef, { hostUid: this.uid, createdAt: this._now() });
      }

      const pubRef = this._roomRef('publicState');
      const pubSnap = await get(pubRef);
      if (!pubSnap.exists()) {
        await set(pubRef, getDefaultPublicState());
      }

      this._attachHostListeners();
      this.handlers.onConnection?.(
        true,
        `Firebase Web · ห้อง ${this.roomCode} พร้อมเล่นออนไลน์!`
      );
    }

    _attachHostListeners() {
      const { onValue, remove } = this.sdk.dbMod;

      this.unsubs.push(
        onValue(this._roomRef('publicState'), (snap) => {
          this.publicState = snap.exists()
            ? { ...getDefaultPublicState(), ...snap.val() }
            : getDefaultPublicState();
          this._syncHostSecretSubscriptions();
          this._emitHostState();
        })
      );

      this.unsubs.push(
        onValue(this._roomRef('players'), (snap) => {
          this.playersObj = snap.exists() ? snap.val() : {};
          this._syncHostSecretSubscriptions();
          this._emitHostState();
        })
      );

      this.unsubs.push(
        onValue(this._roomRef('customWords'), (snap) => {
          this.customWordsObj = snap.exists() ? snap.val() : {};
          const count = Object.keys(this.customWordsObj).length;
          if (this.publicState.customWordCount !== count) {
            this.sdk.dbMod
              .update(this._roomRef('publicState'), { customWordCount: count })
              .catch(() => {});
          }
          this._emitHostState();
        })
      );

      this.unsubs.push(
        onValue(this._roomRef('guesses'), (snap) => {
          this.guessesObj = snap.exists() ? snap.val() : {};
          this._emitHostState();
        })
      );

      // Process player-submitted Kill requests authoritatively on Host
      this.unsubs.push(
        onValue(this._roomRef('killRequests'), (snap) => {
          if (!snap.exists()) return;
          const reqs = snap.val();
          for (const [reqId, req] of Object.entries(reqs)) {
            if (this.processingKills.has(reqId)) continue;
            this.processingKills.add(reqId);
            remove(this._roomRef(`killRequests/${reqId}`)).catch(() => {});
            if (
              this.publicState.phase === 'playing' &&
              this.publicState.settings?.allowPlayerKill &&
              req &&
              req.victimId
            ) {
              this._hostRecordKill(req.victimId, req.killerId || null, req.requestedByName || 'ผู้เล่น')
                .catch((err) => this.handlers.onError?.(err.message))
                .finally(() => this.processingKills.delete(reqId));
            } else {
              this.processingKills.delete(reqId);
            }
          }
        })
      );

      // 1-second authoritative timer tick on Host
      this.tickTimer = setInterval(() => {
        if (this.publicState.phase !== 'playing') return;
        const dur = this.publicState.settings?.durationSec || 0;
        if (dur <= 0) return;
        const remain = computeRemainingSec(this.publicState, this._now());
        this.handlers.onTick?.(remain, Boolean(this.publicState.timer?.paused));
        if (!this.publicState.timer?.paused && remain <= 0) {
          this._hostEnterGuessing().catch(() => {});
        }
      }, 1000);
    }

    _syncHostSecretSubscriptions() {
      const { onValue } = this.sdk.dbMod;
      const players = normalizePlayersArray(this.playersObj);
      const phase = this.publicState.phase;
      const allowedIds = new Set();

      for (const p of players) {
        if (!p.inRound) continue;
        if (phase === 'reveal' || !p.alive || this.includeSecrets) {
          allowedIds.add(p.id);
        }
      }

      // Unsubscribe stale
      for (const [pid, unsub] of this.secretUnsubs.entries()) {
        if (!allowedIds.has(pid)) {
          unsub();
          this.secretUnsubs.delete(pid);
          delete this.secretsMap[pid];
        }
      }

      // Subscribe allowed
      for (const pid of allowedIds) {
        if (this.secretUnsubs.has(pid)) continue;
        const unsub = onValue(
          this._roomRef(`secrets/${pid}`),
          (snap) => {
            if (snap.exists()) this.secretsMap[pid] = snap.val();
            else delete this.secretsMap[pid];
            this._emitHostState();
          },
          () => {}
        );
        this.secretUnsubs.set(pid, unsub);
      }
    }

    _emitHostState() {
      const ps = this.publicState;
      const playersRaw = normalizePlayersArray(this.playersObj);
      const customWords = Object.entries(this.customWordsObj || {}).map(([id, w]) => ({
        id,
        text: w.text,
        addedByName: w.addedByName || 'ผู้เล่น',
      }));

      const players = playersRaw.map((p) => {
        const canSeeWord = ps.phase === 'reveal' || !p.alive || this.includeSecrets;
        const word = p.inRound && canSeeWord ? this.secretsMap[p.id] || null : null;
        return {
          ...p,
          word,
          wordHidden: p.inRound && !canSeeWord,
          guess: ps.phase === 'reveal' ? this.guessesObj[p.id] || '' : null,
        };
      });

      const fullPool = WP.buildWordPool(ps.settings?.selectedPacks || ['general'], customWords);
      const usedCount = Array.isArray(ps.usedWords)
        ? ps.usedWords.length
        : Object.keys(ps.usedWords || {}).length;
      const killFeed = Array.isArray(ps.killFeed) ? ps.killFeed : [];

      this.handlers.onState?.({
        role: 'host',
        backend: 'firebase',
        roomCode: this.roomCode,
        phase: ps.phase,
        round: ps.round || 0,
        roundFinalized: Boolean(ps.roundFinalized),
        settings: ps.settings || getDefaultPublicState().settings,
        packs: WP.getPackSummaries(),
        totalWordsInPool: fullPool.length,
        remainingFreshWords: Math.max(0, fullPool.length - usedCount),
        customWords,
        players,
        leaderboard: sortLeaderboard(players),
        killFeed: killFeed.filter((k) => k.round === ps.round || ps.phase === 'lobby').slice(0, 12),
        remainingSec: computeRemainingSec(ps, this._now()),
        timerPaused: Boolean(ps.timer?.paused),
        lastEvent: ps.lastEvent || null,
      });
    }

    // ---- Player Subscriptions ----
    async _playerJoinRoom({ roomCode, name, avatar }) {
      const { get, set, update, onValue, onDisconnect } = this.sdk.dbMod;
      const code = cleanRoomCode(roomCode || this.roomCode);
      if (!code || code.length < 4) {
        throw new Error('กรุณาใส่รหัสห้อง 4 ตัวอักษร (ดูจากจอ Host)');
      }
      const cleanName = String(name || '').trim().slice(0, 20);
      if (!cleanName) {
        throw new Error('กรุณาใส่ชื่อเล่นก่อนเข้าห้อง');
      }

      const metaSnap = await get(this.sdk.dbMod.ref(this.db, `rooms/${code}/meta`));
      if (!metaSnap.exists()) {
        throw new Error(`ไม่พบห้อง "${code}" กรุณาตรวจสอบรหัสห้องบนจอ Host`);
      }

      this._clearListeners();
      this.roomCode = code;
      this.secretsMap = {};

      // Keep ?room=XXXX in URL for easy reload
      const url = new URL(global.location.href);
      url.searchParams.set('room', code);
      global.history.replaceState({}, '', url.toString());

      const playerRef = this._roomRef(`players/${this.uid}`);
      const existingSnap = await get(playerRef);
      const pickedAvatar =
        avatar && WP.AVATARS.includes(avatar) ? avatar : WP.AVATARS[0];

      if (existingSnap.exists()) {
        await update(playerRef, {
          name: cleanName,
          avatar: pickedAvatar,
          connected: true,
        });
      } else {
        await set(playerRef, {
          id: this.uid,
          name: cleanName,
          avatar: pickedAvatar,
          score: 0,
          kills: 0,
          roundsSurvived: 0,
          connected: true,
          joinedAt: this._now(),
          inRound: false,
          alive: false,
          eliminatedAt: null,
          eliminatedBy: null,
          guessSubmitted: false,
          guessCorrect: false,
        });
      }

      onDisconnect(this._roomRef(`players/${this.uid}/connected`)).set(false);
      this.joined = true;
      this.handlers.onJoined?.({
        playerId: this.uid,
        token: this.uid,
        roomCode: this.roomCode,
        reconnected: existingSnap.exists(),
      });

      // Subscribe to room publicState, players, and own/reveal guesses
      this.unsubs.push(
        onValue(this._roomRef('publicState'), (snap) => {
          this.publicState = snap.exists()
            ? { ...getDefaultPublicState(), ...snap.val() }
            : getDefaultPublicState();
          this._syncPlayerSecretSubscriptions();
          this._syncPlayerGuessSubscriptions();
          this._emitPlayerState();
        })
      );

      this.unsubs.push(
        onValue(this._roomRef('players'), (snap) => {
          const val = snap.exists() ? snap.val() : {};
          if (this.joined && !val[this.uid]) {
            this.joined = false;
            this._clearListeners();
            this.handlers.onKicked?.('คุณถูกนำออกจากห้องโดย Host');
            return;
          }
          this.playersObj = val;
          this._syncPlayerSecretSubscriptions();
          this._emitPlayerState();
        })
      );

      // Local smooth 1s timer tick on Player phone
      this.tickTimer = setInterval(() => {
        if (this.publicState.phase !== 'playing') return;
        const dur = this.publicState.settings?.durationSec || 0;
        if (dur <= 0) return;
        this.handlers.onTick?.(
          computeRemainingSec(this.publicState, this._now()),
          Boolean(this.publicState.timer?.paused)
        );
      }, 1000);
    }

    _syncPlayerSecretSubscriptions() {
      const { onValue } = this.sdk.dbMod;
      const players = normalizePlayersArray(this.playersObj);
      const phase = this.publicState.phase;
      const playMode = this.publicState.settings?.playMode || 'secret';
      const allowedIds = new Set();

      for (const p of players) {
        if (!p.inRound) continue;
        const isSelf = p.id === this.uid;
        if (phase === 'reveal' || !p.alive) {
          allowedIds.add(p.id);
        } else if (playMode === 'secret' && !isSelf) {
          allowedIds.add(p.id);
        } else if (playMode === 'forehead' && isSelf) {
          allowedIds.add(p.id);
        }
      }

      for (const [pid, unsub] of this.secretUnsubs.entries()) {
        if (!allowedIds.has(pid)) {
          unsub();
          this.secretUnsubs.delete(pid);
          delete this.secretsMap[pid];
        }
      }

      for (const pid of allowedIds) {
        if (this.secretUnsubs.has(pid)) continue;
        const unsub = onValue(
          this._roomRef(`secrets/${pid}`),
          (snap) => {
            if (snap.exists()) this.secretsMap[pid] = snap.val();
            else delete this.secretsMap[pid];
            this._emitPlayerState();
          },
          () => {}
        );
        this.secretUnsubs.set(pid, unsub);
      }
    }

    _syncPlayerGuessSubscriptions() {
      const { get } = this.sdk.dbMod;
      if (this.publicState.phase === 'reveal') {
        get(this._roomRef('guesses'))
          .then((snap) => {
            this.guessesObj = snap.exists() ? snap.val() : {};
            this._emitPlayerState();
          })
          .catch(() => {});
      } else if (this.publicState.phase === 'guessing') {
        get(this._roomRef(`guesses/${this.uid}`))
          .then((snap) => {
            this.guessesObj = snap.exists() ? { [this.uid]: snap.val() } : {};
            this._emitPlayerState();
          })
          .catch(() => {});
      } else {
        this.guessesObj = {};
      }
    }

    _emitPlayerState() {
      if (!this.joined) return;
      const ps = this.publicState;
      const playersRaw = normalizePlayersArray(this.playersObj);
      const players = playersRaw.map((p) => {
        const isSelf = p.id === this.uid;
        return {
          ...p,
          isSelf,
          word: p.inRound ? this.secretsMap[p.id] || null : null,
          guess: ps.phase === 'reveal' || isSelf ? this.guessesObj[p.id] || '' : null,
          guessCorrect: ps.phase === 'reveal' ? p.guessCorrect : null,
        };
      });

      const killFeed = Array.isArray(ps.killFeed) ? ps.killFeed : [];
      this.handlers.onState?.({
        role: 'player',
        backend: 'firebase',
        roomCode: this.roomCode,
        selfId: this.uid,
        selfToken: this.uid,
        phase: ps.phase,
        round: ps.round || 0,
        roundFinalized: Boolean(ps.roundFinalized),
        settings: ps.settings || getDefaultPublicState().settings,
        customWordCount: ps.customWordCount || 0,
        players,
        leaderboard: sortLeaderboard(players),
        killFeed: killFeed.filter((k) => k.round === ps.round).slice(0, 8),
        remainingSec: computeRemainingSec(ps, this._now()),
        timerPaused: Boolean(ps.timer?.paused),
        lastEvent: ps.lastEvent || null,
      });
    }

    // ---- Host Authoritative Mutations ----
    async _hostStartRound() {
      const { update } = this.sdk.dbMod;
      const activePlayers = normalizePlayersArray(this.playersObj);
      if (activePlayers.length < 2) {
        throw new Error('ต้องมีผู้เล่นอย่างน้อย 2 คนจึงจะเริ่มเกมได้');
      }

      const customWords = Object.values(this.customWordsObj || {});
      const fullPool = WP.buildWordPool(
        this.publicState.settings?.selectedPacks || ['general'],
        customWords
      );
      if (fullPool.length < activePlayers.length) {
        throw new Error(
          `คำในกองมีแค่ ${fullPool.length} คำ ไม่พอสำหรับผู้เล่น ${activePlayers.length} คน กรุณาเลือกหมวดคำเพิ่ม`
        );
      }

      const prevUsed = Array.isArray(this.publicState.usedWords)
        ? this.publicState.usedWords
        : Object.keys(this.publicState.usedWords || {});
      const usedSet = new Set(prevUsed);
      let fresh = fullPool.filter((w) => !usedSet.has(w));
      if (fresh.length < activePlayers.length) {
        usedSet.clear();
        fresh = fullPool.slice();
      }

      const dealt = WP.shuffleArray(fresh).slice(0, activePlayers.length);
      const nextRound = (this.publicState.round || 0) + 1;
      const now = this._now();
      const dur = this.publicState.settings?.durationSec || 0;

      const updates = {};
      updates['publicState/phase'] = 'playing';
      updates['publicState/round'] = nextRound;
      updates['publicState/roundFinalized'] = false;
      updates['publicState/timer'] =
        dur > 0
          ? { endsAt: now + dur * 1000, paused: false, pausedRemainingSec: null }
          : { endsAt: null, paused: false, pausedRemainingSec: null };
      updates['publicState/lastEvent'] = {
        id: makeId('ev'),
        type: 'round_started',
        round: nextRound,
        at: now,
      };
      updates['guesses'] = null;
      updates['killRequests'] = null;

      activePlayers.forEach((p, idx) => {
        const word = dealt[idx];
        usedSet.add(word);
        updates[`secrets/${p.id}`] = word;
        updates[`players/${p.id}/inRound`] = true;
        updates[`players/${p.id}/alive`] = true;
        updates[`players/${p.id}/eliminatedAt`] = null;
        updates[`players/${p.id}/eliminatedBy`] = null;
        updates[`players/${p.id}/guessSubmitted`] = false;
        updates[`players/${p.id}/guessCorrect`] = false;
      });
      updates['publicState/usedWords'] = Array.from(usedSet);

      await update(this._roomRef(), updates);
    }

    async _hostRecordKill(victimId, killerId, reportedBy = 'Host') {
      const { get, update } = this.sdk.dbMod;
      if (this.publicState.phase !== 'playing') {
        throw new Error('สามารถบันทึก Kill ได้เฉพาะระหว่างกำลังเล่นเท่านั้น');
      }
      const victim = this.playersObj[victimId];
      if (!victim || !victim.inRound || !victim.alive) {
        throw new Error('ผู้เล่นนี้ไม่ได้อยู่ในสถานะรอดชีวิต');
      }

      const now = this._now();
      const killer =
        killerId && killerId !== victimId && this.playersObj[killerId]?.inRound
          ? this.playersObj[killerId]
          : null;
      const killPts = killer ? this.publicState.settings?.points?.kill ?? 2 : 0;

      // Mark victim dead first so DB rule allows reading victim's secret even in TV mode
      const step1 = {
        [`players/${victimId}/alive`]: false,
        [`players/${victimId}/eliminatedAt`]: now,
        [`players/${victimId}/eliminatedBy`]: killer ? killerId : null,
      };
      if (killer) {
        step1[`players/${killerId}/score`] = (Number(killer.score) || 0) + killPts;
        step1[`players/${killerId}/kills`] = (Number(killer.kills) || 0) + 1;
      }
      await update(this._roomRef(), step1);

      // Fetch revealed word
      let victimWord = this.secretsMap[victimId];
      if (!victimWord) {
        const wSnap = await get(this._roomRef(`secrets/${victimId}`));
        victimWord = wSnap.exists() ? wSnap.val() : '?';
      }

      const entry = {
        id: makeId('kill'),
        round: this.publicState.round,
        victimId,
        victimName: victim.name,
        victimAvatar: victim.avatar,
        victimWord,
        killerId: killer ? killerId : null,
        killerName: killer ? killer.name : null,
        killerAvatar: killer ? killer.avatar : null,
        awardedPoints: killPts,
        reportedBy,
        timestamp: now,
      };

      const feed = [entry, ...(Array.isArray(this.publicState.killFeed) ? this.publicState.killFeed : [])].slice(0, 30);
      const step2 = {
        'publicState/killFeed': feed,
        'publicState/lastEvent': {
          id: makeId('ev'),
          type: 'kill_recorded',
          victimName: victim.name,
          victimWord,
          killerName: killer ? killer.name : null,
          awardedPoints: killPts,
          at: now,
        },
      };

      // Check if 0 survivors remain
      const remainingAlive = Object.entries(this.playersObj).filter(
        ([id, p]) => id !== victimId && p.inRound && p.alive
      ).length;
      if (remainingAlive === 0) {
        step2['publicState/phase'] = 'reveal';
        step2['publicState/roundFinalized'] = true;
        step2['publicState/timer'] = { endsAt: null, paused: false, pausedRemainingSec: null };
      }

      await update(this._roomRef(), step2);
    }

    async _hostUndoKill() {
      const { update } = this.sdk.dbMod;
      if (this.publicState.phase !== 'playing') {
        throw new Error('สามารถยกเลิก Kill ได้เฉพาะระหว่างรอบที่กำลังเล่น');
      }
      const feed = Array.isArray(this.publicState.killFeed) ? this.publicState.killFeed.slice() : [];
      const idx = feed.findIndex((k) => k.round === this.publicState.round);
      if (idx === -1) {
        throw new Error('ยังไม่มีการ Kill ในรอบนี้ให้ยกเลิก');
      }
      const [entry] = feed.splice(idx, 1);
      const updates = {
        'publicState/killFeed': feed,
        [`players/${entry.victimId}/alive`]: true,
        [`players/${entry.victimId}/eliminatedAt`]: null,
        [`players/${entry.victimId}/eliminatedBy`]: null,
        'publicState/lastEvent': {
          id: makeId('ev'),
          type: 'kill_undone',
          victimName: entry.victimName,
          at: this._now(),
        },
      };
      if (entry.killerId && this.playersObj[entry.killerId]) {
        const k = this.playersObj[entry.killerId];
        updates[`players/${entry.killerId}/score`] = Math.max(
          0,
          (Number(k.score) || 0) - (entry.awardedPoints || 0)
        );
        updates[`players/${entry.killerId}/kills`] = Math.max(0, (Number(k.kills) || 0) - 1);
      }
      await update(this._roomRef(), updates);
    }

    async _hostEnterGuessing() {
      const { update } = this.sdk.dbMod;
      if (this.publicState.phase !== 'playing') return;
      const alive = normalizePlayersArray(this.playersObj).filter((p) => p.inRound && p.alive);
      if (alive.length === 0) {
        await this._hostEnterReveal();
        return;
      }
      await update(this._roomRef(), {
        'publicState/phase': 'guessing',
        'publicState/timer': { endsAt: null, paused: false, pausedRemainingSec: null },
        'publicState/lastEvent': {
          id: makeId('ev'),
          type: 'guessing_started',
          survivorCount: alive.length,
          at: this._now(),
        },
      });
    }

    async _hostEnterReveal() {
      const { get, update } = this.sdk.dbMod;
      if (this.publicState.phase !== 'playing' && this.publicState.phase !== 'guessing') return;

      // Move to reveal first so secrets & guesses are readable cleanly
      await update(this._roomRef(), {
        'publicState/phase': 'reveal',
        'publicState/timer': { endsAt: null, paused: false, pausedRemainingSec: null },
      });

      const [secSnap, guessSnap] = await Promise.all([
        get(this._roomRef('secrets')),
        get(this._roomRef('guesses')),
      ]);
      const secrets = secSnap.exists() ? secSnap.val() : {};
      const guesses = guessSnap.exists() ? guessSnap.val() : {};

      const alive = normalizePlayersArray(this.playersObj).filter((p) => p.inRound && p.alive);
      const updates = {
        'publicState/roundFinalized': alive.length === 0,
        'publicState/lastEvent': {
          id: makeId('ev'),
          type: 'reveal_started',
          round: this.publicState.round,
          at: this._now(),
        },
      };

      for (const p of alive) {
        const g = guesses[p.id] || '';
        const w = secrets[p.id] || '';
        const matched =
          Boolean(g) && WP.normalizeThaiGuess(g) === WP.normalizeThaiGuess(w);
        updates[`players/${p.id}/guessCorrect`] = matched;
      }

      await update(this._roomRef(), updates);
    }

    async _hostFinalizeRound() {
      const { update } = this.sdk.dbMod;
      if (this.publicState.phase !== 'reveal' || this.publicState.roundFinalized) return;

      const alive = normalizePlayersArray(this.playersObj).filter((p) => p.inRound && p.alive);
      const pts = this.publicState.settings?.points || { survive: 1, guess: 2 };
      const updates = {
        'publicState/roundFinalized': true,
        'publicState/lastEvent': {
          id: makeId('ev'),
          type: 'round_finalized',
          round: this.publicState.round,
          at: this._now(),
        },
      };

      for (const p of alive) {
        const bonus = (pts.survive ?? 1) + (p.guessCorrect ? pts.guess ?? 2 : 0);
        updates[`players/${p.id}/score`] = p.score + bonus;
        updates[`players/${p.id}/roundsSurvived`] = p.roundsSurvived + 1;
      }

      await update(this._roomRef(), updates);
    }

    async send(msg) {
      const { update, set, remove, push } = this.sdk.dbMod;
      try {
        switch (msg.type) {
          case 'host:new_room': {
            await this._initHostRoom(true);
            this.handlers.onToast?.(`สร้างห้องใหม่ ${this.roomCode} แล้ว!`);
            break;
          }
          case 'host:set_secrets': {
            this.includeSecrets = Boolean(msg.includeSecrets);
            await update(this._roomRef('publicState'), {
              hostSecretReveal: this.includeSecrets,
            });
            this._syncHostSecretSubscriptions();
            this._emitHostState();
            break;
          }
          case 'host:update_settings': {
            const merged = {
              ...(this.publicState.settings || getDefaultPublicState().settings),
              ...(msg.settings || {}),
            };
            await update(this._roomRef('publicState'), { settings: merged });
            break;
          }
          case 'host:add_custom_word': {
            const text = String(msg.text || '').trim().slice(0, 40);
            if (!text) throw new Error('กรุณาพิมพ์คำก่อนเพิ่ม');
            const newRef = push(this._roomRef('customWords'));
            await set(newRef, {
              id: newRef.key,
              text,
              addedByName: 'Host',
              addedByUid: this.uid,
              createdAt: this._now(),
            });
            break;
          }
          case 'host:remove_custom_word': {
            await remove(this._roomRef(`customWords/${msg.wordId}`));
            break;
          }
          case 'host:start_round': {
            await this._hostStartRound();
            break;
          }
          case 'host:record_kill': {
            await this._hostRecordKill(msg.victimId, msg.killerId || null, 'Host');
            break;
          }
          case 'host:undo_kill': {
            await this._hostUndoKill();
            break;
          }
          case 'host:toggle_pause': {
            if (this.publicState.phase !== 'playing') return;
            const dur = this.publicState.settings?.durationSec || 0;
            if (dur <= 0) return;
            const now = this._now();
            const timer = this.publicState.timer || {};
            if (timer.paused) {
              const remain = Math.max(1, timer.pausedRemainingSec || 1);
              await update(this._roomRef('publicState'), {
                timer: { endsAt: now + remain * 1000, paused: false, pausedRemainingSec: null },
              });
            } else {
              const remain = computeRemainingSec(this.publicState, now) || 0;
              await update(this._roomRef('publicState'), {
                timer: { endsAt: null, paused: true, pausedRemainingSec: remain },
              });
            }
            break;
          }
          case 'host:add_time': {
            if (this.publicState.phase !== 'playing') return;
            const delta = Number(msg.deltaSec) || 60;
            const now = this._now();
            const timer = this.publicState.timer || {};
            if (timer.paused) {
              await update(this._roomRef('publicState'), {
                timer: {
                  endsAt: null,
                  paused: true,
                  pausedRemainingSec: Math.max(5, (timer.pausedRemainingSec || 0) + delta),
                },
              });
            } else if (timer.endsAt) {
              await update(this._roomRef('publicState'), {
                timer: {
                  endsAt: Math.max(now + 5000, timer.endsAt + delta * 1000),
                  paused: false,
                  pausedRemainingSec: null,
                },
              });
            }
            break;
          }
          case 'host:enter_guessing': {
            await this._hostEnterGuessing();
            break;
          }
          case 'host:enter_reveal': {
            await this._hostEnterReveal();
            break;
          }
          case 'host:set_verdict': {
            if (this.publicState.phase !== 'reveal' || this.publicState.roundFinalized) return;
            await update(this._roomRef(`players/${msg.playerId}`), {
              guessCorrect: Boolean(msg.isCorrect),
            });
            break;
          }
          case 'host:finalize_round': {
            await this._hostFinalizeRound();
            break;
          }
          case 'host:back_to_lobby': {
            const updates = {
              'publicState/phase': 'lobby',
              'publicState/roundFinalized': false,
              'publicState/timer': { endsAt: null, paused: false, pausedRemainingSec: null },
              secrets: null,
              guesses: null,
              killRequests: null,
            };
            for (const pid of Object.keys(this.playersObj)) {
              updates[`players/${pid}/inRound`] = false;
              updates[`players/${pid}/alive`] = false;
              updates[`players/${pid}/guessSubmitted`] = false;
              updates[`players/${pid}/guessCorrect`] = false;
            }
            await update(this._roomRef(), updates);
            break;
          }
          case 'host:reset_scores': {
            const updates = {
              'publicState/phase': 'lobby',
              'publicState/round': 0,
              'publicState/roundFinalized': false,
              'publicState/killFeed': [],
              'publicState/usedWords': [],
              'publicState/timer': { endsAt: null, paused: false, pausedRemainingSec: null },
              secrets: null,
              guesses: null,
              killRequests: null,
            };
            for (const pid of Object.keys(this.playersObj)) {
              updates[`players/${pid}/score`] = 0;
              updates[`players/${pid}/kills`] = 0;
              updates[`players/${pid}/roundsSurvived`] = 0;
              updates[`players/${pid}/inRound`] = false;
              updates[`players/${pid}/alive`] = false;
              updates[`players/${pid}/guessSubmitted`] = false;
              updates[`players/${pid}/guessCorrect`] = false;
            }
            await update(this._roomRef(), updates);
            break;
          }
          case 'host:kick_player': {
            await remove(this._roomRef(`players/${msg.playerId}`));
            break;
          }

          // ---- Player actions ----
          case 'player:join': {
            await this._playerJoinRoom({
              roomCode: msg.roomCode,
              name: msg.name,
              avatar: msg.avatar,
            });
            break;
          }
          case 'player:add_custom_word': {
            const text = String(msg.text || '').trim().slice(0, 40);
            if (!text) throw new Error('กรุณาพิมพ์คำก่อนเพิ่ม');
            const self = this.playersObj[this.uid];
            const newRef = push(this._roomRef('customWords'));
            await set(newRef, {
              id: newRef.key,
              text,
              addedByName: self ? self.name : 'ผู้เล่น',
              addedByUid: this.uid,
              createdAt: this._now(),
            });
            this.handlers.onToast?.('แอบหย่อนคำต้องห้ามลงกองกลางเรียบร้อย!');
            break;
          }
          case 'player:report_kill': {
            if (!this.publicState.settings?.allowPlayerKill) {
              throw new Error('รอบนี้ Host ตั้งค่าให้เฉพาะ Host เป็นคนกดบันทึก Kill');
            }
            const self = this.playersObj[this.uid];
            const reqRef = push(this._roomRef('killRequests'));
            await set(reqRef, {
              victimId: msg.victimId,
              killerId: msg.killerId || null,
              requestedByUid: this.uid,
              requestedByName: self ? self.name : 'ผู้เล่น',
              at: this._now(),
            });
            break;
          }
          case 'player:submit_guess': {
            const guess = String(msg.guess || '').trim().slice(0, 40);
            if (!guess) throw new Error('กรุณาพิมพ์คำทาย');
            await set(this._roomRef(`guesses/${this.uid}`), guess);
            await update(this._roomRef(`players/${this.uid}`), { guessSubmitted: true });
            this.guessesObj[this.uid] = guess;
            this._emitPlayerState();
            break;
          }
        }
      } catch (err) {
        this.handlers.onError?.(err.message || 'เกิดข้อผิดพลาดในการเชื่อมต่อ Firebase');
      }
    }
  }

  async function createTransport(role, handlers) {
    const isLan = await detectLanServer();
    if (isLan) {
      const transport = new LanTransport(role, handlers);
      const info = await transport.start();
      return { transport, ...info };
    }

    const fbConfig = await resolveFirebaseConfig();
    if (!fbConfig) {
      return {
        transport: null,
        mode: 'unconfigured',
        roomCode: null,
      };
    }

    const transport = new FirebaseTransport(role, handlers, fbConfig);
    const info = await transport.start();
    return { transport, ...info };
  }

  global.GameTransport = {
    createTransport,
    generateQrSvg,
    cleanRoomCode,
    CONFIG_OVERRIDE_KEY,
  };
})(window);
