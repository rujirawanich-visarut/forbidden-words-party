'use strict';

(() => {
  const DEFAULT_AVATARS = (window.WordPacks && window.WordPacks.AVATARS) || [
    '🦊', '🐻', '🐼', '🐯', '🦁', '🐸', '🐙', '🦄',
    '🐶', '🐱', '🐰', '🦉', '🦖', '🐲', '🦩', '🐝',
  ];

  const STORAGE_KEYS = {
    token: 'fw_player_token_v1',
    name: 'fw_player_name_v1',
    avatar: 'fw_player_avatar_v1',
    room: 'fw_player_room_v1',
  };

  let transport = null;
  let transportMode = 'lan';
  let state = null;
  let joined = false;
  let selectedAvatar =
    localStorage.getItem(STORAGE_KEYS.avatar) ||
    DEFAULT_AVATARS[Math.floor(Math.random() * DEFAULT_AVATARS.length)];
  let pendingKillVictimId = null;
  let wakeLock = null;
  let toastTimer = null;
  let lastRenderedRound = 0;

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(message, isError = false) {
    const el = $('toast');
    el.textContent = message;
    el.className = isError ? 'toast error' : 'toast';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  function vibrate(pattern) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(pattern);
      } catch {
        // ignore
      }
    }
  }

  async function requestWakeLock() {
    if ('wakeLock' in navigator) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
      } catch {
        // ignore if denied or unsupported
      }
    }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release().catch(() => {});
      wakeLock = null;
    }
  }

  function formatTime(sec) {
    if (sec === null || sec === undefined) return '∞';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function renderAvatarPicker() {
    $('avatar-picker').innerHTML = DEFAULT_AVATARS.map(
      (emoji) => `
      <button type="button" class="avatar-option ${emoji === selectedAvatar ? 'selected' : ''}" data-avatar="${emoji}">
        ${emoji}
      </button>`
    ).join('');
  }

  function send(msg) {
    if (transport) {
      transport.send(msg);
    }
  }

  async function initTransport() {
    const urlParams = new URLSearchParams(window.location.search);
    const urlRoom = window.GameTransport.cleanRoomCode(urlParams.get('room'));
    const savedRoom = window.GameTransport.cleanRoomCode(localStorage.getItem(STORAGE_KEYS.room));
    const prefillRoom = urlRoom || savedRoom;
    if (prefillRoom) {
      $('input-room').value = prefillRoom;
    }

    try {
      let socketReadyFired = false;
      const tryAutoRejoin = () => {
        if (!transport) return;
        const savedToken = localStorage.getItem(STORAGE_KEYS.token);
        const savedName = localStorage.getItem(STORAGE_KEYS.name);
        if (transportMode === 'lan' && savedToken && savedName) {
          send({
            type: 'player:join',
            token: savedToken,
            name: savedName,
            avatar: selectedAvatar,
          });
        } else if (transportMode === 'firebase' && urlRoom && savedName && savedToken) {
          send({
            type: 'player:join',
            roomCode: urlRoom,
            token: savedToken,
            name: savedName,
            avatar: selectedAvatar,
          });
        }
      };

      const res = await window.GameTransport.createTransport('player', {
        onSocketReady: () => {
          socketReadyFired = true;
          tryAutoRejoin();
        },
        onJoined: (msg) => {
          joined = true;
          if (msg.token) localStorage.setItem(STORAGE_KEYS.token, msg.token);
          if (msg.roomCode) localStorage.setItem(STORAGE_KEYS.room, msg.roomCode);
        },
        onState: (newState) => {
          const prevPhase = state ? state.phase : null;
          state = newState;
          if (prevPhase && prevPhase !== state.phase) {
            vibrate(80);
            closeForeheadFullscreen();
          }
          render();
        },
        onTick: (remainingSec) => {
          updateMobileTimer(remainingSec);
        },
        onToast: (message) => showToast(message),
        onKicked: (message) => {
          joined = false;
          state = null;
          localStorage.removeItem(STORAGE_KEYS.token);
          showToast(message, true);
          render();
        },
        onError: (message) => showToast(message, true),
      });

      transportMode = res.mode;
      transport = res.transport;

      if (res.mode === 'firebase') {
        $('room-code-field').classList.remove('hidden');
        $('input-room').required = true;
        $('player-header-sub').textContent = urlRoom ? `ห้อง ${urlRoom} · Firebase Web` : 'Firebase Web Party';
      } else if (res.mode === 'unconfigured') {
        showToast('ยังไม่ได้เปิดใช้งาน Firebase RTDB บนเว็บนี้', true);
      }

      if (socketReadyFired) {
        tryAutoRejoin();
      }
    } catch (err) {
      showToast(err.message || 'ไม่สามารถเชื่อมต่อห้องได้', true);
    }
  }

  function updateMobileTimer(remainingSec) {
    const el = $('mobile-timer');
    if (!state || state.phase !== 'playing') {
      el.classList.add('hidden');
      return;
    }
    el.classList.remove('hidden');
    if (state.settings.durationSec <= 0) {
      el.textContent = '∞';
      el.classList.remove('urgent');
      return;
    }
    el.textContent = formatTime(remainingSec);
    el.classList.toggle('urgent', typeof remainingSec === 'number' && remainingSec <= 15);
  }

  function getSelf() {
    if (!state) return null;
    return state.players.find((p) => p.isSelf) || null;
  }

  function render() {
    const self = getSelf();
    const isJoined = joined && state && self;

    $('view-join').classList.toggle('hidden', isJoined);
    $('view-lobby').classList.toggle('hidden', !isJoined || state.phase !== 'lobby');
    $('view-playing').classList.toggle('hidden', !isJoined || state.phase !== 'playing');
    $('view-guessing').classList.toggle('hidden', !isJoined || state.phase !== 'guessing');
    $('view-reveal').classList.toggle('hidden', !isJoined || state.phase !== 'reveal');

    if (!isJoined) {
      $('player-header-name').textContent = 'คำต้องห้าม';
      $('player-header-sub').textContent =
        transportMode === 'firebase' ? 'ปาร์ตี้ปีใหม่ Web' : 'ปาร์ตี้ปีใหม่ LAN';
      $('player-score-badge').classList.add('hidden');
      $('mobile-timer').classList.add('hidden');
      return;
    }

    $('player-header-name').textContent = `${self.avatar} ${self.name}`;
    const roomPrefix = state.roomCode ? `ห้อง ${state.roomCode} · ` : '';
    $('player-header-sub').textContent =
      state.round > 0 ? `${roomPrefix}รอบที่ ${state.round}` : `${roomPrefix}รอเริ่มเกม`;
    $('player-score-badge').classList.remove('hidden');
    $('player-score-badge').textContent = `${self.score} คะแนน`;
    updateMobileTimer(state.remainingSec);

    if (state.phase === 'lobby') renderLobby(self);
    else if (state.phase === 'playing') renderPlaying(self);
    else if (state.phase === 'guessing') renderGuessing(self);
    else if (state.phase === 'reveal') renderReveal(self);
  }

  function renderLobby(self) {
    $('lobby-self-avatar').textContent = self.avatar;
    $('lobby-self-name').textContent = self.name;
    $('player-custom-count').textContent = state.customWordCount;
    $('mobile-lobby-count').textContent = state.players.length;

    $('mobile-lobby-list').innerHTML = state.players
      .map(
        (p) => `
        <div class="leader-row">
          <div class="row">
            <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
            <div>
              <strong>${escapeHtml(p.name)}${p.isSelf ? ' (คุณ)' : ''}</strong>
              <div class="muted" style="font-size: 0.78rem;">${p.connected ? '🟢 พร้อมเล่น' : '⚪ หลุดชั่วคราว'}</div>
            </div>
          </div>
          <span class="badge badge-gold">${p.score} pts</span>
        </div>
      `
      )
      .join('');
  }

  function renderPlaying(self) {
    const isForehead = state.settings.playMode === 'forehead';
    $('secret-mode-container').classList.toggle('hidden', isForehead);
    $('forehead-mode-container').classList.toggle('hidden', !isForehead);

    if (!isForehead) {
      const selfCard = $('self-secret-card');
      selfCard.classList.toggle('dead', !self.alive);

      if (!self.inRound) {
        $('self-secret-label').textContent = 'คุณเข้ามาหลังรอบเริ่ม';
        $('self-secret-word').textContent = 'โหมดผู้ชม';
        $('self-secret-hint').textContent = 'รอรอบถัดไปเพื่อรับคำต้องห้ามของคุณนะ!';
      } else if (self.alive) {
        $('self-secret-label').textContent = 'คำต้องห้ามของคุณ (ห้ามพูด!)';
        $('self-secret-word').textContent = '???';
        $('self-secret-hint').textContent = 'จับสังเกตจากคำถามเพื่อน แล้วรีบหลอกให้เพื่อนพูดคำด้านล่างก่อน!';
      } else {
        $('self-secret-label').textContent = '💥 คุณตกรอบแล้ว! คำของคุณคือ';
        $('self-secret-word').textContent = self.word || '-';
        $('self-secret-hint').textContent = 'คอยเชียร์และช่วยจับผิดเพื่อนที่เหลืออยู่ได้เลย!';
      }

      const canKill = state.settings.allowPlayerKill;
      $('tap-kill-hint').textContent = canKill ? 'แตะการ์ดเพื่อนเมื่อหลุดพูด' : 'Host เป็นคนบันทึก Kill';

      const others = state.players
        .filter((p) => !p.isSelf && p.inRound)
        .sort((a, b) => Number(b.alive) - Number(a.alive));

      $('friends-word-list').innerHTML = others
        .map((p) => {
          const tappable = canKill && p.alive;
          return `
            <div class="friend-word-card ${tappable ? 'tappable' : ''} ${p.alive ? '' : 'dead'}" ${
              tappable ? `data-report-victim="${escapeHtml(p.id)}"` : ''
            }>
              <div class="row" style="min-width: 0;">
                <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
                <div style="min-width: 0;">
                  <div style="font-weight: 800; font-size: 1rem;">${escapeHtml(p.name)}</div>
                  <div style="font-size: 0.78rem; color: ${p.alive ? 'var(--emerald)' : 'var(--crimson-deep)'}; font-weight: 700;">
                    ${p.alive ? (canKill ? '● รอดอยู่ · แตะเพื่อแจ้งหลุด' : '● รอดอยู่') : '✕ หลุดพูดแล้ว'}
                  </div>
                </div>
              </div>
              <div class="friend-word-text">${escapeHtml(p.word || '???')}</div>
            </div>
          `;
        })
        .join('');
    } else {
      // Forehead mode
      $('btn-open-forehead').style.display = self.alive ? 'flex' : 'none';
      $('forehead-dead-card').style.display = !self.alive && self.inRound ? 'flex' : 'none';
      $('forehead-dead-word').textContent = self.word || '-';
      $('forehead-big-word').textContent = self.word || '-';
    }

    // Mini kill feed
    const feed = state.killFeed || [];
    $('mobile-kill-feed-card').classList.toggle('hidden', feed.length === 0);
    $('mobile-kill-feed').innerHTML = feed
      .slice(0, 4)
      .map((k) => {
        const text = k.killerName
          ? `<strong>${escapeHtml(k.killerName)}</strong> หลอก <strong>${escapeHtml(k.victimName)}</strong> พูด "${escapeHtml(k.victimWord)}" (+${k.awardedPoints})`
          : `<strong>${escapeHtml(k.victimName)}</strong> หลุดพูด "${escapeHtml(k.victimWord)}" เอง!`;
        return `<div class="feed-item">${text}</div>`;
      })
      .join('');
  }

  function renderGuessing(self) {
    const canGuess = self.inRound && self.alive;
    $('guess-alive-box').classList.toggle('hidden', !canGuess);
    $('guess-dead-box').classList.toggle('hidden', canGuess);

    if (canGuess) {
      if (lastRenderedRound !== state.round) {
        lastRenderedRound = state.round;
        $('guess-input').value = self.guess || '';
      }
      const submitted = self.guessSubmitted;
      $('guess-submitted-banner').classList.toggle('hidden', !submitted);
      $('guess-submitted-text').textContent = self.guess || '';
      $('btn-submit-guess').textContent = submitted ? 'อัปเดตคำทาย 🎯' : 'ส่งคำทาย! 🎯';
    } else {
      $('guess-dead-word').textContent = self.word || '-';
    }
  }

  function renderReveal(self) {
    $('reveal-self-word').textContent = self.word || '-';
    if (!self.inRound) {
      $('reveal-self-status').textContent = 'เตรียมเข้าเล่นในรอบถัดไป!';
    } else if (!self.alive) {
      $('reveal-self-status').textContent = 'รอบนี้คุณหลุดพูดไปก่อน รอบหน้าเอาคืน!';
    } else if (self.guessCorrect) {
      $('reveal-self-status').textContent = `🎉 สุดยอด! คุณทายคำถูก ("${self.guess}")`;
    } else {
      $('reveal-self-status').textContent = `คุณอยู่รอด! (คำที่ทาย: "${self.guess || '-'}")`;
    }

    $('mobile-reveal-list').innerHTML = state.players
      .filter((p) => p.inRound)
      .map(
        (p) => `
        <div class="leader-row">
          <div class="row">
            <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
            <div>
              <strong>${escapeHtml(p.name)}</strong>
              <div class="muted" style="font-size: 0.78rem;">
                ${p.alive ? `ทาย: "${escapeHtml(p.guess || '-')}" ${p.guessCorrect ? '✓' : ''}` : 'หลุดระหว่างรอบ'}
              </div>
            </div>
          </div>
          <strong style="color: var(--crimson-deep); font-size: 1.05rem;">${escapeHtml(p.word)}</strong>
        </div>
      `
      )
      .join('');

    $('mobile-leaderboard').innerHTML = state.leaderboard
      .map(
        (p, idx) => `
        <div class="leader-row">
          <div class="row">
            <div class="leader-rank">${idx + 1}</div>
            <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
            <div>
              <strong>${escapeHtml(p.name)}${p.isSelf ? ' (คุณ)' : ''}</strong>
              <div class="muted" style="font-size: 0.76rem;">🎯 ${p.kills} Kill</div>
            </div>
          </div>
          <strong style="color: var(--gold-deep); font-size: 1.1rem;">${p.score} pts</strong>
        </div>
      `
      )
      .join('');
  }

  // ---- Forehead Mode Fullscreen ----
  function openForeheadFullscreen() {
    const self = getSelf();
    if (!self || !self.word) return;
    $('forehead-big-word').textContent = self.word;
    $('forehead-fullscreen').classList.remove('hidden');
    requestWakeLock();
  }

  function closeForeheadFullscreen() {
    $('forehead-fullscreen').classList.add('hidden');
    releaseWakeLock();
  }

  // ---- Mobile Kill Modal ----
  function openMobileKillModal(victimId) {
    const victim = state.players.find((p) => p.id === victimId);
    if (!victim) return;
    pendingKillVictimId = victimId;
    $('mk-victim-name').textContent = `${victim.avatar} ${victim.name}`;
    $('mk-victim-word').textContent = victim.word || '?';
    $('mk-pts').textContent = state.settings.points.kill;

    const others = state.players.filter((p) => p.inRound && p.id !== victimId);
    $('mk-killer-options').innerHTML = [
      ...others.map(
        (p) => `
        <button type="button" class="btn btn-secondary killer-option" data-mk-killer="${escapeHtml(p.id)}">
          <span>${escapeHtml(p.avatar)}</span>
          <span><strong>${escapeHtml(p.name)}${p.isSelf ? ' (ฉันเอง!)' : ''}</strong> เป็นคนหลอก</span>
        </button>`
      ),
      `<button type="button" class="btn btn-ghost killer-option" data-mk-killer="">
         <span>😅</span>
         <span>หลุดพูดเอง (ไม่มีคน Kill)</span>
       </button>`,
    ].join('');

    $('mobile-kill-modal').classList.remove('hidden');
  }

  function closeMobileKillModal() {
    pendingKillVictimId = null;
    $('mobile-kill-modal').classList.add('hidden');
  }

  // ---- Events ----
  $('avatar-picker').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-avatar]');
    if (!btn) return;
    selectedAvatar = btn.dataset.avatar;
    localStorage.setItem(STORAGE_KEYS.avatar, selectedAvatar);
    renderAvatarPicker();
  });

  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('input-name').value.trim();
    if (!name) return;
    const roomCode = window.GameTransport.cleanRoomCode($('input-room').value);
    if (transportMode === 'firebase' && roomCode.length < 4) {
      showToast('กรุณาใส่รหัสห้อง 4 ตัวอักษรจากจอ Host', true);
      $('input-room').focus();
      return;
    }
    localStorage.setItem(STORAGE_KEYS.name, name);
    localStorage.setItem(STORAGE_KEYS.avatar, selectedAvatar);
    if (roomCode) localStorage.setItem(STORAGE_KEYS.room, roomCode);
    send({
      type: 'player:join',
      roomCode: roomCode || undefined,
      token: localStorage.getItem(STORAGE_KEYS.token) || undefined,
      name,
      avatar: selectedAvatar,
    });
  });

  $('btn-switch-user').addEventListener('click', () => {
    if (window.confirm('ออกจากชื่อผู้เล่นนี้เพื่อใส่ชื่อใหม่?')) {
      localStorage.removeItem(STORAGE_KEYS.token);
      joined = false;
      state = null;
      render();
    }
  });

  $('player-custom-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('player-custom-input');
    const text = input.value.trim();
    if (!text) return;
    send({ type: 'player:add_custom_word', text });
    input.value = '';
  });

  $('guess-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const guess = $('guess-input').value.trim();
    if (!guess) return;
    send({ type: 'player:submit_guess', guess });
    vibrate(50);
  });

  $('btn-open-forehead').addEventListener('click', openForeheadFullscreen);
  $('forehead-fullscreen').addEventListener('click', closeForeheadFullscreen);
  $('btn-close-mk-modal').addEventListener('click', closeMobileKillModal);

  document.addEventListener('click', (e) => {
    const victimCard = e.target.closest('[data-report-victim]');
    if (victimCard) {
      openMobileKillModal(victimCard.dataset.reportVictim);
      return;
    }
    const killerBtn = e.target.closest('[data-mk-killer]');
    if (killerBtn && pendingKillVictimId) {
      send({
        type: 'player:report_kill',
        victimId: pendingKillVictimId,
        killerId: killerBtn.dataset.mkKiller || null,
      });
      vibrate([40, 40, 80]);
      closeMobileKillModal();
    }
  });

  // Prefill saved name
  const savedName = localStorage.getItem(STORAGE_KEYS.name);
  if (savedName) $('input-name').value = savedName;

  renderAvatarPicker();
  initTransport();
})();
