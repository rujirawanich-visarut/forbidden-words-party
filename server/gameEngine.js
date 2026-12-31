'use strict';

const crypto = require('crypto');
const { AVATARS, buildWordPool, getPackSummaries } = require('./wordPacks');

function normalizeThaiGuess(text) {
  return String(text || '')
    .trim()
    .replace(/\s+/g, '')
    .toLowerCase();
}

function shuffleArray(items, rng = Math.random) {
  const arr = items.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

class GameEngine {
  constructor({ rng = Math.random } = {}) {
    this.rng = rng;
    this.phase = 'lobby'; // 'lobby' | 'playing' | 'guessing' | 'reveal'
    this.round = 0;
    this.roundFinalized = false;
    this.settings = {
      selectedPacks: ['general', 'newyear'],
      durationSec: 300, // 5 minutes; 0 = unlimited
      playMode: 'secret', // 'secret' (see friends, hide own) | 'forehead' (tap-to-show own word on forehead)
      allowPlayerKill: true,
      points: {
        kill: 2,
        survive: 1,
        guess: 2,
      },
    };
    this.players = new Map();
    this.playerOrder = [];
    this.customWords = [];
    this.usedWords = new Set();
    this.killFeed = [];
    this.timer = {
      endsAt: null,
      paused: false,
      pausedRemainingSec: null,
    };
    this.lastEvent = null;
  }

  _nextId(prefix = 'p') {
    return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
  }

  _emitEvent(type, payload = {}) {
    this.lastEvent = {
      id: this._nextId('ev'),
      type,
      at: Date.now(),
      ...payload,
    };
  }

  getRemainingSec(now = Date.now()) {
    if (this.phase !== 'playing') return 0;
    if (this.settings.durationSec <= 0) return null;
    if (this.timer.paused) {
      return Math.max(0, Math.ceil(this.timer.pausedRemainingSec || 0));
    }
    if (!this.timer.endsAt) return 0;
    return Math.max(0, Math.ceil((this.timer.endsAt - now) / 1000));
  }

  joinPlayer({ token, name, avatar }) {
    const cleanName = String(name || '').trim().slice(0, 20);
    // Reconnect existing player by token
    if (token) {
      for (const player of this.players.values()) {
        if (player.token === token) {
          player.connected = true;
          if (cleanName) player.name = cleanName;
          if (avatar && AVATARS.includes(avatar)) player.avatar = avatar;
          return { player, reconnected: true };
        }
      }
    }

    if (!cleanName) {
      throw new Error('กรุณาใส่ชื่อเล่นก่อนเข้าห้อง');
    }

    // Check duplicate name with disconnected player -> reclaim
    for (const player of this.players.values()) {
      if (player.name.toLowerCase() === cleanName.toLowerCase() && !player.connected) {
        player.connected = true;
        if (avatar && AVATARS.includes(avatar)) player.avatar = avatar;
        return { player, reconnected: true };
      }
    }

    // Ensure unique display name
    let finalName = cleanName;
    const existingNames = new Set(
      Array.from(this.players.values()).map((p) => p.name.toLowerCase())
    );
    if (existingNames.has(finalName.toLowerCase())) {
      let suffix = 2;
      while (existingNames.has(`${cleanName} ${suffix}`.toLowerCase())) {
        suffix += 1;
      }
      finalName = `${cleanName} ${suffix}`;
    }

    const pickedAvatar =
      avatar && AVATARS.includes(avatar)
        ? avatar
        : AVATARS[this.players.size % AVATARS.length];

    const player = {
      id: this._nextId('p'),
      token: token || this._nextId('tok'),
      name: finalName,
      avatar: pickedAvatar,
      score: 0,
      kills: 0,
      roundsSurvived: 0,
      connected: true,
      // Per-round state
      inRound: false,
      word: null,
      alive: false,
      eliminatedAt: null,
      eliminatedBy: null,
      guess: '',
      guessSubmitted: false,
      guessCorrect: false,
    };

    this.players.set(player.id, player);
    this.playerOrder.push(player.id);
    this._emitEvent('player_joined', { playerName: player.name, avatar: player.avatar });
    return { player, reconnected: false };
  }

  setPlayerConnection(playerId, connected) {
    const player = this.players.get(playerId);
    if (player) {
      player.connected = connected;
    }
  }

  removePlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return false;
    this.players.delete(playerId);
    this.playerOrder = this.playerOrder.filter((id) => id !== playerId);
    this._emitEvent('player_removed', { playerName: player.name });
    return true;
  }

  updateSettings(patch = {}) {
    if (Array.isArray(patch.selectedPacks)) {
      this.settings.selectedPacks = patch.selectedPacks.filter(Boolean);
    }
    if (typeof patch.durationSec === 'number' && Number.isFinite(patch.durationSec)) {
      const clamped = Math.max(0, Math.min(3600, Math.floor(patch.durationSec)));
      this.settings.durationSec = clamped;
    }
    if (patch.playMode === 'secret' || patch.playMode === 'forehead') {
      this.settings.playMode = patch.playMode;
    }
    if (typeof patch.allowPlayerKill === 'boolean') {
      this.settings.allowPlayerKill = patch.allowPlayerKill;
    }
    if (patch.points && typeof patch.points === 'object') {
      for (const key of ['kill', 'survive', 'guess']) {
        const val = Number(patch.points[key]);
        if (Number.isFinite(val) && val >= 0 && val <= 20) {
          this.settings.points[key] = Math.floor(val);
        }
      }
    }
  }

  addCustomWord(text, addedByName = 'Host') {
    const cleaned = String(text || '').trim().slice(0, 40);
    if (!cleaned) {
      throw new Error('กรุณาพิมพ์คำก่อนเพิ่ม');
    }
    const exists = this.customWords.some(
      (item) => normalizeThaiGuess(item.text) === normalizeThaiGuess(cleaned)
    );
    if (exists) {
      throw new Error('มีคำนี้อยู่ในชุดคำพิเศษแล้ว');
    }
    this.customWords.push({
      id: this._nextId('cw'),
      text: cleaned,
      addedByName: String(addedByName || 'Host').slice(0, 20),
    });
    return this.customWords.length;
  }

  removeCustomWord(wordId) {
    this.customWords = this.customWords.filter((w) => w.id !== wordId);
  }

  getAvailableWordPool() {
    return buildWordPool(this.settings.selectedPacks, this.customWords);
  }

  startRound(now = Date.now()) {
    const activePlayers = this.playerOrder
      .map((id) => this.players.get(id))
      .filter(Boolean);

    if (activePlayers.length < 2) {
      throw new Error('ต้องมีผู้เล่นอย่างน้อย 2 คนจึงจะเริ่มเกมได้');
    }

    const fullPool = this.getAvailableWordPool();
    if (fullPool.length < activePlayers.length) {
      throw new Error(
        `คำในกองมีแค่ ${fullPool.length} คำ ไม่พอสำหรับผู้เล่น ${activePlayers.length} คน กรุณาเลือกหมวดคำเพิ่ม`
      );
    }

    let freshWords = fullPool.filter((w) => !this.usedWords.has(w));
    if (freshWords.length < activePlayers.length) {
      // Reset used history gracefully when deck runs low
      this.usedWords.clear();
      freshWords = fullPool.slice();
    }

    const dealt = shuffleArray(freshWords, this.rng).slice(0, activePlayers.length);

    this.round += 1;
    this.phase = 'playing';
    this.roundFinalized = false;

    activePlayers.forEach((player, idx) => {
      const word = dealt[idx];
      this.usedWords.add(word);
      player.inRound = true;
      player.word = word;
      player.alive = true;
      player.eliminatedAt = null;
      player.eliminatedBy = null;
      player.guess = '';
      player.guessSubmitted = false;
      player.guessCorrect = false;
    });

    if (this.settings.durationSec > 0) {
      this.timer = {
        endsAt: now + this.settings.durationSec * 1000,
        paused: false,
        pausedRemainingSec: null,
      };
    } else {
      this.timer = {
        endsAt: null,
        paused: false,
        pausedRemainingSec: null,
      };
    }

    this._emitEvent('round_started', {
      round: this.round,
      playerCount: activePlayers.length,
    });
  }

  recordKill({ victimId, killerId = null, reportedBy = 'Host', now = Date.now() }) {
    if (this.phase !== 'playing') {
      throw new Error('สามารถบันทึก Kill ได้เฉพาะระหว่างกำลังเล่นเท่านั้น');
    }
    const victim = this.players.get(victimId);
    if (!victim || !victim.inRound || !victim.alive) {
      throw new Error('ผู้เล่นนี้ไม่ได้อยู่ในสถานะรอดชีวิต');
    }

    let killer = null;
    if (killerId && killerId !== victimId) {
      const candidate = this.players.get(killerId);
      if (candidate && candidate.inRound) {
        killer = candidate;
      }
    }

    victim.alive = false;
    victim.eliminatedAt = now;
    victim.eliminatedBy = killer ? killer.id : null;

    const awardedPoints = killer ? this.settings.points.kill : 0;
    if (killer) {
      killer.score += awardedPoints;
      killer.kills += 1;
    }

    const entry = {
      id: this._nextId('kill'),
      round: this.round,
      victimId: victim.id,
      victimName: victim.name,
      victimAvatar: victim.avatar,
      victimWord: victim.word,
      killerId: killer ? killer.id : null,
      killerName: killer ? killer.name : null,
      killerAvatar: killer ? killer.avatar : null,
      awardedPoints,
      reportedBy,
      timestamp: now,
    };
    this.killFeed.unshift(entry);
    if (this.killFeed.length > 30) {
      this.killFeed.pop();
    }

    this._emitEvent('kill_recorded', {
      victimName: victim.name,
      victimWord: victim.word,
      killerName: killer ? killer.name : null,
      awardedPoints,
    });

    // If zero survivors remain, jump straight to reveal and finalize
    const aliveCount = this._getAlivePlayers().length;
    if (aliveCount === 0) {
      this.enterRevealPhase();
    }

    return entry;
  }

  undoLastKill() {
    if (this.phase !== 'playing') {
      throw new Error('สามารถยกเลิก Kill ได้เฉพาะระหว่างรอบที่กำลังเล่น');
    }
    const idx = this.killFeed.findIndex((k) => k.round === this.round);
    if (idx === -1) {
      throw new Error('ยังไม่มีการ Kill ในรอบนี้ให้ยกเลิก');
    }
    const [entry] = this.killFeed.splice(idx, 1);
    const victim = this.players.get(entry.victimId);
    if (victim) {
      victim.alive = true;
      victim.eliminatedAt = null;
      victim.eliminatedBy = null;
    }
    if (entry.killerId) {
      const killer = this.players.get(entry.killerId);
      if (killer) {
        killer.score = Math.max(0, killer.score - entry.awardedPoints);
        killer.kills = Math.max(0, killer.kills - 1);
      }
    }
    this._emitEvent('kill_undone', { victimName: entry.victimName });
    return entry;
  }

  togglePause(now = Date.now()) {
    if (this.phase !== 'playing' || this.settings.durationSec <= 0) return;
    if (this.timer.paused) {
      const remain = Math.max(1, this.timer.pausedRemainingSec || 1);
      this.timer.endsAt = now + remain * 1000;
      this.timer.paused = false;
      this.timer.pausedRemainingSec = null;
    } else {
      const remain = this.getRemainingSec(now) || 0;
      this.timer.paused = true;
      this.timer.pausedRemainingSec = remain;
      this.timer.endsAt = null;
    }
  }

  addTime(deltaSec, now = Date.now()) {
    if (this.phase !== 'playing' || this.settings.durationSec <= 0) return;
    if (this.timer.paused) {
      this.timer.pausedRemainingSec = Math.max(
        5,
        (this.timer.pausedRemainingSec || 0) + deltaSec
      );
    } else if (this.timer.endsAt) {
      const newEndsAt = Math.max(now + 5000, this.timer.endsAt + deltaSec * 1000);
      this.timer.endsAt = newEndsAt;
    }
  }

  checkTimerExpired(now = Date.now()) {
    if (this.phase !== 'playing') return false;
    if (this.settings.durationSec <= 0 || this.timer.paused || !this.timer.endsAt) {
      return false;
    }
    if (now >= this.timer.endsAt) {
      this.enterGuessingPhase();
      return true;
    }
    return false;
  }

  _getAlivePlayers() {
    return this.playerOrder
      .map((id) => this.players.get(id))
      .filter((p) => p && p.inRound && p.alive);
  }

  enterGuessingPhase() {
    if (this.phase !== 'playing') return;
    const alive = this._getAlivePlayers();
    this.timer = { endsAt: null, paused: false, pausedRemainingSec: null };

    if (alive.length === 0) {
      this.enterRevealPhase();
      return;
    }

    this.phase = 'guessing';
    this._emitEvent('guessing_started', { survivorCount: alive.length });
  }

  submitGuess(playerId, guessText) {
    if (this.phase !== 'guessing') {
      throw new Error('ยังไม่ถึงช่วงทายคำต้องห้าม');
    }
    const player = this.players.get(playerId);
    if (!player || !player.inRound || !player.alive) {
      throw new Error('เฉพาะผู้ที่เหลือรอดเท่านั้นที่สามารถทายคำได้');
    }
    const cleaned = String(guessText || '').trim().slice(0, 40);
    player.guess = cleaned;
    player.guessSubmitted = true;
    player.guessCorrect =
      Boolean(cleaned) &&
      normalizeThaiGuess(cleaned) === normalizeThaiGuess(player.word);

    this._emitEvent('guess_submitted', { playerName: player.name });

    // Auto-check if all alive players have submitted
    const alive = this._getAlivePlayers();
    const allSubmitted = alive.length > 0 && alive.every((p) => p.guessSubmitted);
    return { allSubmitted };
  }

  enterRevealPhase() {
    if (this.phase !== 'playing' && this.phase !== 'guessing') return;
    this.timer = { endsAt: null, paused: false, pausedRemainingSec: null };
    this.phase = 'reveal';
    this.roundFinalized = false;

    const alive = this._getAlivePlayers();
    if (alive.length === 0) {
      this.roundFinalized = true;
    }
    this._emitEvent('reveal_started', { round: this.round });
  }

  setGuessVerdict(playerId, isCorrect) {
    if (this.phase !== 'reveal' || this.roundFinalized) {
      throw new Error('ไม่สามารถแก้ไขผลตรวจคำทายได้ในขั้นตอนนี้');
    }
    const player = this.players.get(playerId);
    if (!player || !player.inRound || !player.alive) {
      throw new Error('ไม่พบผู้เล่นที่รอดชีวิต');
    }
    player.guessCorrect = Boolean(isCorrect);
  }

  finalizeRound() {
    if (this.phase !== 'reveal' || this.roundFinalized) return false;
    const alive = this._getAlivePlayers();
    for (const player of alive) {
      player.score += this.settings.points.survive;
      player.roundsSurvived += 1;
      if (player.guessCorrect) {
        player.score += this.settings.points.guess;
      }
    }
    this.roundFinalized = true;
    this._emitEvent('round_finalized', { round: this.round });
    return true;
  }

  backToLobby() {
    this.phase = 'lobby';
    this.roundFinalized = false;
    this.timer = { endsAt: null, paused: false, pausedRemainingSec: null };
    for (const player of this.players.values()) {
      player.inRound = false;
      player.word = null;
      player.alive = false;
      player.guess = '';
      player.guessSubmitted = false;
      player.guessCorrect = false;
    }
    this._emitEvent('returned_to_lobby');
  }

  resetAllScores() {
    this.round = 0;
    this.killFeed = [];
    this.usedWords.clear();
    for (const player of this.players.values()) {
      player.score = 0;
      player.kills = 0;
      player.roundsSurvived = 0;
    }
    this.backToLobby();
    this._emitEvent('game_reset');
  }

  _serializePlayerForHost(player, includeSecrets) {
    const canSeeWord =
      this.phase === 'reveal' ||
      !player.alive ||
      includeSecrets;

    return {
      id: player.id,
      name: player.name,
      avatar: player.avatar,
      score: player.score,
      kills: player.kills,
      roundsSurvived: player.roundsSurvived,
      connected: player.connected,
      inRound: player.inRound,
      alive: player.alive,
      word: player.inRound && canSeeWord ? player.word : null,
      wordHidden: player.inRound && !canSeeWord,
      eliminatedAt: player.eliminatedAt,
      eliminatedBy: player.eliminatedBy,
      guess: this.phase === 'reveal' ? player.guess : null,
      guessSubmitted: player.guessSubmitted,
      guessCorrect: player.guessCorrect,
    };
  }

  getHostView(includeSecrets = false, now = Date.now()) {
    const players = this.playerOrder
      .map((id) => this.players.get(id))
      .filter(Boolean)
      .map((p) => this._serializePlayerForHost(p, includeSecrets));

    const leaderboard = players
      .slice()
      .sort((a, b) => b.score - a.score || b.kills - a.kills || a.name.localeCompare(b.name, 'th'));

    return {
      role: 'host',
      phase: this.phase,
      round: this.round,
      roundFinalized: this.roundFinalized,
      settings: this.settings,
      packs: getPackSummaries(),
      totalWordsInPool: this.getAvailableWordPool().length,
      remainingFreshWords: Math.max(
        0,
        this.getAvailableWordPool().length - this.usedWords.size
      ),
      customWords: this.customWords,
      players,
      leaderboard,
      killFeed: this.killFeed.filter((k) => k.round === this.round || this.phase === 'lobby').slice(0, 12),
      remainingSec: this.getRemainingSec(now),
      timerPaused: this.timer.paused,
      lastEvent: this.lastEvent,
    };
  }

  getPlayerView(viewerId, now = Date.now()) {
    const viewer = this.players.get(viewerId);
    if (!viewer) return null;

    const players = this.playerOrder
      .map((id) => this.players.get(id))
      .filter(Boolean)
      .map((p) => {
        const isSelf = p.id === viewerId;
        let canSeeWord = false;

        if (p.inRound) {
          if (this.phase === 'reveal' || !p.alive) {
            canSeeWord = true;
          } else if (this.settings.playMode === 'secret') {
            // Core privacy guarantee: in secret mode, NEVER send own word while alive
            canSeeWord = !isSelf;
          } else if (this.settings.playMode === 'forehead') {
            // In forehead mode, only own word is sent (behind tap-to-reveal shield on phone)
            canSeeWord = isSelf;
          }
        }

        return {
          id: p.id,
          name: p.name,
          avatar: p.avatar,
          isSelf,
          score: p.score,
          kills: p.kills,
          connected: p.connected,
          inRound: p.inRound,
          alive: p.alive,
          word: canSeeWord ? p.word : null,
          guess: this.phase === 'reveal' || isSelf ? p.guess : null,
          guessSubmitted: p.guessSubmitted,
          guessCorrect: this.phase === 'reveal' ? p.guessCorrect : null,
        };
      });

    const leaderboard = players
      .slice()
      .sort((a, b) => b.score - a.score || b.kills - a.kills || a.name.localeCompare(b.name, 'th'));

    return {
      role: 'player',
      selfId: viewer.id,
      selfToken: viewer.token,
      phase: this.phase,
      round: this.round,
      roundFinalized: this.roundFinalized,
      settings: {
        playMode: this.settings.playMode,
        durationSec: this.settings.durationSec,
        allowPlayerKill: this.settings.allowPlayerKill,
        points: this.settings.points,
      },
      customWordCount: this.customWords.length,
      players,
      leaderboard,
      killFeed: this.killFeed.filter((k) => k.round === this.round).slice(0, 8),
      remainingSec: this.getRemainingSec(now),
      timerPaused: this.timer.paused,
      lastEvent: this.lastEvent,
    };
  }
}

module.exports = {
  GameEngine,
  normalizeThaiGuess,
};
