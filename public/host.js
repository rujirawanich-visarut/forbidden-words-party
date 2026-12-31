'use strict';

(() => {
  let transport = null;
  let transportMode = 'lan';
  let state = null;
  let includeSecrets = false;
  let soundEnabled = true;
  let audioCtx = null;
  let pendingKillVictimId = null;
  let lastEventId = null;
  let toastTimer = null;
  let currentQrUrl = '';

  // DOM refs
  const $ = (id) => document.getElementById(id);

  // ---- Web Audio Synth SFX (100% offline, zero external files) ----
  function getAudioCtx() {
    if (!soundEnabled) return null;
    if (!audioCtx) {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (AudioContext) audioCtx = new AudioContext();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, duration, type = 'sine', gainVal = 0.14, delay = 0) {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  const SFX = {
    start() {
      playTone(523.25, 0.14, 'triangle', 0.15, 0);
      playTone(659.25, 0.14, 'triangle', 0.15, 0.1);
      playTone(783.99, 0.28, 'triangle', 0.16, 0.2);
    },
    kill() {
      playTone(220, 0.22, 'sawtooth', 0.14, 0);
      playTone(155, 0.34, 'sawtooth', 0.15, 0.14);
    },
    tick() {
      playTone(880, 0.06, 'sine', 0.08, 0);
    },
    reveal() {
      playTone(523.25, 0.12, 'triangle', 0.14, 0);
      playTone(659.25, 0.12, 'triangle', 0.14, 0.09);
      playTone(783.99, 0.12, 'triangle', 0.14, 0.18);
      playTone(1046.5, 0.35, 'triangle', 0.18, 0.27);
    },
  };

  // ---- Warm New Year Confetti Burst ----
  function launchConfetti() {
    const canvas = $('confetti-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#e4b554', '#faf5eb', '#dc4a3a', '#37a86d', '#f5d487'];
    const particles = Array.from({ length: 90 }, () => ({
      x: canvas.width * (0.2 + Math.random() * 0.6),
      y: canvas.height * 0.35,
      vx: (Math.random() - 0.5) * 14,
      vy: -Math.random() * 12 - 4,
      size: 6 + Math.random() * 6,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.25,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 110 + Math.random() * 45,
    }));

    let frame = 0;
    function step() {
      frame += 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      let alive = 0;
      for (const p of particles) {
        if (p.life <= 0) continue;
        alive += 1;
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.28;
        p.vx *= 0.99;
        p.rot += p.vrot;
        p.life -= 1;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = Math.min(1, p.life / 30);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.65);
        ctx.restore();
      }
      if (alive > 0 && frame < 180) {
        requestAnimationFrame(step);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    requestAnimationFrame(step);
  }

  function showToast(message, isError = false) {
    const el = $('toast');
    el.textContent = message;
    el.className = isError ? 'toast error' : 'toast';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function formatTime(sec) {
    if (sec === null || sec === undefined) return '∞';
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---- Load LAN Info & QR Code (LAN mode) ----
  async function loadNetworkInfo(selectedIp = '') {
    try {
      const qs = selectedIp ? `?ip=${encodeURIComponent(selectedIp)}` : '';
      const res = await fetch(`/api/info${qs}`);
      const info = await res.json();

      $('qr-container').innerHTML = info.qrSvg;
      $('join-url-text').textContent = info.joinUrl;
      $('join-url-text').dataset.url = info.joinUrl;

      const select = $('ip-select');
      const opts = info.addresses.length
        ? info.addresses
        : [{ iface: 'local', address: info.activeIp }];
      select.innerHTML = opts
        .map(
          (item) =>
            `<option value="${escapeHtml(item.address)}" ${
              item.address === info.activeIp ? 'selected' : ''
            }>${escapeHtml(item.address)} (${escapeHtml(item.iface)})</option>`
        )
        .join('');
    } catch {
      const fallbackUrl = `${window.location.origin}/play`;
      $('join-url-text').textContent = fallbackUrl;
      $('qr-container').innerHTML = window.GameTransport.generateQrSvg(fallbackUrl);
    }
  }

  // ---- Render Firebase Multi-Room QR & Code ----
  function updateFirebaseRoomCard(roomCode) {
    if (!roomCode) return;
    $('room-code-box').classList.remove('hidden');
    $('room-code-value').textContent = roomCode;
    $('lan-ip-group').classList.add('hidden');
    $('backend-badge').classList.remove('hidden');
    $('join-help-text').textContent =
      'เพื่อนสแกน QR หรือพิมพ์รหัสห้อง 4 ตัวนี้จากเน็ต 4G/5G หรือ Wi-Fi ไหนก็ได้เลย!';

    const joinUrl = `${window.location.origin}/play?room=${encodeURIComponent(roomCode)}`;
    if (joinUrl !== currentQrUrl) {
      currentQrUrl = joinUrl;
      $('join-url-text').textContent = joinUrl;
      $('join-url-text').dataset.url = joinUrl;
      $('qr-container').innerHTML = window.GameTransport.generateQrSvg(joinUrl);
      $('btn-open-player-test').href = `/play?room=${encodeURIComponent(roomCode)}`;
    }
  }

  // ---- Unified Transport (LAN WebSocket or Firebase RTDB) ----
  function send(msg) {
    if (transport) {
      transport.send(msg);
    }
  }

  async function initTransport() {
    try {
      const res = await window.GameTransport.createTransport('host', {
        onConnection: (_ok, text) => {
          $('host-status-sub').textContent = text;
        },
        onState: (newState) => {
          handleStateUpdate(newState);
        },
        onTick: (remainingSec, timerPaused) => {
          updateTimerUI(remainingSec, timerPaused);
        },
        onToast: (message) => showToast(message),
        onError: (message) => showToast(message, true),
      });

      transportMode = res.mode;
      transport = res.transport;

      if (res.mode === 'lan') {
        loadNetworkInfo();
      } else if (res.mode === 'firebase') {
        updateFirebaseRoomCard(res.roomCode);
      } else {
        $('host-status-sub').textContent = 'ยังไม่ได้ตั้งค่า Firebase RTDB';
        $('firebase-setup-modal').classList.remove('hidden');
      }
    } catch (err) {
      $('host-status-sub').textContent = 'เชื่อมต่อไม่สำเร็จ';
      showToast(err.message || 'ไม่สามารถเชื่อมต่อ Firebase ได้', true);
    }
  }

  function handleStateUpdate(newState) {
    const prevEventId = lastEventId;
    state = newState;

    if (state.backend === 'firebase' && state.roomCode) {
      updateFirebaseRoomCard(state.roomCode);
    }

    if (state.lastEvent && state.lastEvent.id !== prevEventId) {
      lastEventId = state.lastEvent.id;
      if (prevEventId !== null) {
        if (state.lastEvent.type === 'round_started') {
          SFX.start();
        } else if (state.lastEvent.type === 'kill_recorded') {
          SFX.kill();
          const kText = state.lastEvent.killerName
            ? `🎯 ${state.lastEvent.killerName} หลอก ${state.lastEvent.victimName} พูด "${state.lastEvent.victimWord}" (+${state.lastEvent.awardedPoints})`
            : `💥 ${state.lastEvent.victimName} หลุดพูดคำว่า "${state.lastEvent.victimWord}"!`;
          showToast(kText);
        } else if (state.lastEvent.type === 'reveal_started') {
          SFX.reveal();
        } else if (state.lastEvent.type === 'round_finalized') {
          SFX.reveal();
          launchConfetti();
          showToast('บันทึกคะแนนรอบนี้เรียบร้อยแล้ว! 🎉');
        }
      }
    }

    render();
  }

  function updateTimerUI(remainingSec, paused) {
    const el = $('host-timer');
    if (!el) return;
    if (state && state.settings.durationSec <= 0) {
      el.textContent = 'ไม่จับเวลา';
      el.classList.remove('urgent');
      return;
    }
    el.textContent = formatTime(remainingSec);
    const isUrgent = typeof remainingSec === 'number' && remainingSec <= 15 && remainingSec > 0;
    el.classList.toggle('urgent', isUrgent);
    if (isUrgent && !paused && remainingSec <= 10) {
      SFX.tick();
    }
    $('btn-pause-timer').textContent = paused ? '▶ เล่นเวลาต่อ' : '⏸ พักเวลา';
  }

  function renderLeaderboard(containerId, list) {
    const el = $(containerId);
    if (!el) return;
    el.innerHTML = list
      .map(
        (p, idx) => `
        <div class="leader-row">
          <div class="row">
            <div class="leader-rank">${idx + 1}</div>
            <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
            <div>
              <div style="font-weight: 700;">${escapeHtml(p.name)}</div>
              <div class="muted" style="font-size: 0.78rem;">🎯 ${p.kills} Kill · รอด ${p.roundsSurvived} รอบ</div>
            </div>
          </div>
          <div style="font-size: 1.25rem; font-weight: 800; color: var(--gold);">${p.score} คะแนน</div>
        </div>
      `
      )
      .join('');
  }

  function render() {
    if (!state) return;

    $('round-badge').textContent = `รอบที่ ${state.round}`;
    $('btn-toggle-secrets').textContent = includeSecrets
      ? '👁 แสดงคำบนจอ (โหมดพิธีกร)'
      : '🔒 ซ่อนคำบนจอ (โหมดทีวี)';

    // Toggle visible section
    $('view-lobby').classList.toggle('hidden', state.phase !== 'lobby');
    $('view-playing').classList.toggle('hidden', state.phase !== 'playing');
    $('view-guessing').classList.toggle('hidden', state.phase !== 'guessing');
    $('view-reveal').classList.toggle('hidden', state.phase !== 'reveal');

    if (state.phase === 'lobby') renderLobby();
    else if (state.phase === 'playing') renderPlaying();
    else if (state.phase === 'guessing') renderGuessing();
    else if (state.phase === 'reveal') renderReveal();
  }

  function renderLobby() {
    const players = state.players;
    $('lobby-player-count').textContent = players.length;
    $('lobby-empty-hint').classList.toggle('hidden', players.length > 0);

    const startBtn = $('btn-start-round');
    startBtn.disabled = players.length < 2;
    startBtn.textContent = `เริ่มรอบที่ ${state.round + 1} 🎉`;

    $('lobby-roster').innerHTML = players
      .map(
        (p) => `
        <div class="player-chip ${p.connected ? '' : 'offline'}">
          <div class="row" style="min-width: 0;">
            <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
            <div style="min-width: 0;">
              <div style="font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                ${escapeHtml(p.name)}
              </div>
              <div class="muted" style="font-size: 0.76rem;">
                ${p.connected ? '🟢 ออนไลน์' : '⚪ หลุดชั่วคราว'} · ${p.score} pts
              </div>
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" data-kick="${escapeHtml(p.id)}" title="นำออกจากห้อง">✕</button>
        </div>
      `
      )
      .join('');

    // Word packs
    $('pool-count-badge').textContent = `คลังคำพร้อมเล่น: ${state.totalWordsInPool} คำ`;
    $('pack-grid').innerHTML = state.packs
      .map((pack) => {
        const selected = state.settings.selectedPacks.includes(pack.id);
        return `
          <button type="button" class="pack-chip ${selected ? 'selected' : ''}" data-pack="${escapeHtml(pack.id)}">
            <div class="pack-chip-title">
              <span>${selected ? '✓ ' : ''}${escapeHtml(pack.name)}</span>
              <span class="badge badge-gold">${pack.count}</span>
            </div>
            <div class="pack-chip-desc">${escapeHtml(pack.description)}</div>
          </button>
        `;
      })
      .join('');

    // Custom words
    $('custom-word-count').textContent = state.customWords.length;
    $('custom-word-tags').innerHTML = state.customWords
      .map(
        (w) => `
        <span class="word-tag">
          <span>${includeSecrets ? escapeHtml(w.text) : '🤫 คำลับจาก ' + escapeHtml(w.addedByName)}</span>
          <button type="button" data-del-word="${escapeHtml(w.id)}" title="ลบคำนี้">×</button>
        </span>
      `
      )
      .join('');

    // Mode & Duration segments
    document.querySelectorAll('#mode-seg .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.settings.playMode);
    });
    document.querySelectorAll('#duration-seg .seg-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.sec) === state.settings.durationSec);
    });

    const pkBtn = $('btn-toggle-player-kill');
    pkBtn.textContent = state.settings.allowPlayerKill ? 'เปิดอยู่ (เพื่อนกดแจ้งได้)' : 'ปิด (เฉพาะ Host กด)';
    pkBtn.className = state.settings.allowPlayerKill
      ? 'btn btn-success btn-sm'
      : 'btn btn-secondary btn-sm';

    // Show cumulative leaderboard if rounds have been played
    const hasScores = players.some((p) => p.score > 0);
    $('lobby-leaderboard-card').classList.toggle('hidden', !hasScores);
    if (hasScores) {
      renderLeaderboard('lobby-leaderboard', state.leaderboard);
    }
  }

  function renderPlaying() {
    $('playing-mode-label').textContent =
      state.settings.playMode === 'secret'
        ? `รอบที่ ${state.round} · โหมดซ่อนคำตัวเอง (เห็นคำเพื่อนบนมือถือ)`
        : `รอบที่ ${state.round} · โหมดแปะหน้าผาก`;

    updateTimerUI(state.remainingSec, state.timerPaused);

    const hasTimer = state.settings.durationSec > 0;
    $('btn-pause-timer').classList.toggle('hidden', !hasTimer);
    $('btn-add-minute').classList.toggle('hidden', !hasTimer);

    const inRound = state.players.filter((p) => p.inRound);
    const alive = inRound.filter((p) => p.alive);
    $('survivor-summary').textContent =
      alive.length === 1
        ? `เหลือผู้รอดชีวิตคนสุดท้าย (${alive[0].name})! กดเข้าช่วงทายคำได้เลย`
        : `เหลือผู้รอดชีวิต ${alive.length} จาก ${inRound.length} คน`;

    // Sort alive first, eliminated after
    const sorted = inRound.slice().sort((a, b) => Number(b.alive) - Number(a.alive));

    $('arena-grid').innerHTML = sorted
      .map((p) => {
        const wordBox = p.alive
          ? p.word
            ? `<div class="word-pill">${escapeHtml(p.word)}</div>`
            : `<div class="word-pill hidden-word">🔒 ซ่อนคำบนจอใหญ่</div>`
          : `<div class="word-pill revealed-dead">💥 หลุดคำว่า "${escapeHtml(p.word)}"</div>`;

        const actionBtn = p.alive
          ? `<button type="button" class="btn btn-danger btn-block" data-kill-victim="${escapeHtml(p.id)}">💥 หลุดพูดคำต้องห้าม!</button>`
          : `<div class="badge badge-crimson" style="justify-content: center;">ตกรอบแล้ว</div>`;

        return `
          <div class="arena-card ${p.alive ? '' : 'eliminated'}">
            <div class="row-between">
              <div class="row">
                <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
                <div>
                  <div style="font-weight: 700; font-size: 1.05rem;">${escapeHtml(p.name)}</div>
                  <div class="muted" style="font-size: 0.78rem;">${p.score} คะแนน · 🎯 ${p.kills} Kill</div>
                </div>
              </div>
              <span class="badge ${p.alive ? 'badge-emerald' : 'badge-crimson'}">
                ${p.alive ? 'รอดอยู่' : 'OUT'}
              </span>
            </div>
            ${wordBox}
            ${actionBtn}
          </div>
        `;
      })
      .join('');

    // Kill Feed
    const feed = state.killFeed;
    $('kill-feed-empty').classList.toggle('hidden', feed.length > 0);
    $('btn-undo-kill').disabled = feed.length === 0;
    $('kill-feed').innerHTML = feed
      .map((k) => {
        const detail = k.killerName
          ? `<strong>${escapeHtml(k.killerAvatar)} ${escapeHtml(k.killerName)}</strong> หลอก <strong>${escapeHtml(k.victimName)}</strong> พูดคำว่า <strong>"${escapeHtml(k.victimWord)}"</strong> <span class="badge badge-gold">+${k.awardedPoints}</span>`
          : `<strong>${escapeHtml(k.victimAvatar)} ${escapeHtml(k.victimName)}</strong> หลุดพูดคำว่า <strong>"${escapeHtml(k.victimWord)}"</strong> เอง!`;
        return `<div class="feed-item">${detail}</div>`;
      })
      .join('');
  }

  function renderGuessing() {
    const alive = state.players.filter((p) => p.inRound && p.alive);
    $('guessing-status-grid').innerHTML = alive
      .map(
        (p) => `
        <div class="player-chip">
          <div class="row">
            <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
            <div>
              <div style="font-weight: 700;">${escapeHtml(p.name)}</div>
              <div style="font-size: 0.8rem; color: ${p.guessSubmitted ? '#4bd08c' : 'var(--gold)'};">
                ${p.guessSubmitted ? '✓ ส่งคำทายแล้ว' : '⏳ กำลังพิมพ์คำทาย...'}
              </div>
            </div>
          </div>
        </div>
      `
      )
      .join('');
  }

  function renderReveal() {
    $('reveal-round-num').textContent = state.round;
    const finalized = state.roundFinalized;
    $('btn-finalize-round').classList.toggle('hidden', finalized);
    $('btn-next-round').classList.toggle('hidden', !finalized);
    $('reveal-subtitle').textContent = finalized
      ? 'บันทึกคะแนนรอบนี้แล้ว! ดูตารางคะแนนด้านล่างแล้วกดเริ่มรอบถัดไปได้เลย'
      : `ตรวจคำทายของผู้รอดชีวิต (รอด +${state.settings.points.survive}, ทายถูก +${state.settings.points.guess}) แล้วกดยืนยันคะแนน`;

    const inRound = state.players
      .filter((p) => p.inRound)
      .sort((a, b) => Number(b.alive) - Number(a.alive));

    $('reveal-grid').innerHTML = inRound
      .map((p) => {
        if (!p.alive) {
          return `
            <div class="reveal-card" style="opacity: 0.72;">
              <div class="row-between">
                <div class="row">
                  <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
                  <strong>${escapeHtml(p.name)}</strong>
                </div>
                <span class="badge badge-crimson">หลุดระหว่างเกม</span>
              </div>
              <div class="muted" style="font-size: 0.82rem;">คำต้องห้าม:</div>
              <div class="reveal-word">${escapeHtml(p.word)}</div>
            </div>
          `;
        }

        const guessDisplay = p.guess ? `"${escapeHtml(p.guess)}"` : '(ไม่ได้พิมพ์คำทาย)';
        const verdictControls = finalized
          ? `<span class="badge ${p.guessCorrect ? 'badge-emerald' : 'badge-neutral'}">
               ${p.guessCorrect ? `✓ ทายถูก (+${state.settings.points.survive + state.settings.points.guess} คะแนน)` : `รอดชีวิต (+${state.settings.points.survive} คะแนน)`}
             </span>`
          : `<div class="row">
               <button type="button" class="btn btn-sm btn-block ${p.guessCorrect ? 'btn-success' : 'btn-ghost'}" data-verdict-id="${escapeHtml(p.id)}" data-verdict="true">
                 ✓ ถูก (+${state.settings.points.guess})
               </button>
               <button type="button" class="btn btn-sm btn-block ${!p.guessCorrect ? 'btn-danger' : 'btn-ghost'}" data-verdict-id="${escapeHtml(p.id)}" data-verdict="false">
                 ✗ ผิด
               </button>
             </div>`;

        return `
          <div class="reveal-card">
            <div class="row-between">
              <div class="row">
                <div class="avatar-circle">${escapeHtml(p.avatar)}</div>
                <strong>${escapeHtml(p.name)}</strong>
              </div>
              <span class="badge badge-emerald">รอดชีวิต (+${state.settings.points.survive})</span>
            </div>
            <div>
              <div class="muted" style="font-size: 0.8rem;">คำต้องห้ามจริง:</div>
              <div class="reveal-word">${escapeHtml(p.word)}</div>
            </div>
            <div style="padding: 8px 12px; border-radius: 10px; background: var(--bg-dark); font-size: 0.92rem;">
              <span class="muted">คำที่ทาย:</span> <strong>${guessDisplay}</strong>
            </div>
            ${verdictControls}
          </div>
        `;
      })
      .join('');

    renderLeaderboard('reveal-leaderboard', state.leaderboard);
  }

  // ---- Kill Modal ----
  function openKillModal(victimId) {
    const victim = state.players.find((p) => p.id === victimId);
    if (!victim) return;
    pendingKillVictimId = victimId;
    $('kill-modal-victim-name').textContent = `${victim.avatar} ${victim.name}`;
    $('kill-modal-pts').textContent = state.settings.points.kill;

    const others = state.players.filter((p) => p.inRound && p.id !== victimId);
    const optionsHtml = [
      ...others.map(
        (p) => `
        <button type="button" class="btn btn-secondary killer-option" data-killer-id="${escapeHtml(p.id)}">
          <span>${escapeHtml(p.avatar)}</span>
          <span><strong>${escapeHtml(p.name)}</strong> เป็นคนหลอก! (+${state.settings.points.kill})</span>
        </button>`
      ),
      `<button type="button" class="btn btn-ghost killer-option" data-killer-id="">
         <span>😅</span>
         <span>หลุดพูดเอง (ไม่มีคน Kill)</span>
       </button>`,
    ].join('');

    $('kill-modal-options').innerHTML = optionsHtml;
    $('kill-modal').classList.remove('hidden');
  }

  function closeKillModal() {
    pendingKillVictimId = null;
    $('kill-modal').classList.add('hidden');
  }

  // ---- Event Listeners ----
  $('ip-select').addEventListener('change', (e) => {
    loadNetworkInfo(e.target.value);
  });

  $('btn-copy-url').addEventListener('click', async () => {
    const url = $('join-url-text').dataset.url || $('join-url-text').textContent;
    try {
      await navigator.clipboard.writeText(url);
      showToast('คัดลอกลิงก์เข้าห้องแล้ว!');
    } catch {
      showToast(url);
    }
  });

  $('btn-toggle-secrets').addEventListener('click', () => {
    if (!includeSecrets) {
      const ok = window.confirm(
        'เปิดโหมดพิธีกร (แสดงคำต้องห้ามทั้งหมดบนจอนี้)?\nคำเตือน: ถ้าฉายจอนี้ให้ทุกคนดู ควรปิดไว้เพื่อไม่ให้สปอยล์คำ!'
      );
      if (!ok) return;
    }
    includeSecrets = !includeSecrets;
    send({ type: 'host:set_secrets', includeSecrets });
  });

  $('btn-toggle-sound').addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    $('btn-toggle-sound').textContent = soundEnabled ? '🔊 เสียง: เปิด' : '🔇 เสียง: ปิด';
    if (soundEnabled) SFX.tick();
  });

  $('btn-reset-scores').addEventListener('click', () => {
    if (window.confirm('รีเซ็ตคะแนนของทุกคนเป็น 0 และกลับหน้า Lobby?')) {
      send({ type: 'host:reset_scores' });
    }
  });

  $('btn-start-round').addEventListener('click', () => {
    send({ type: 'host:start_round' });
  });

  $('custom-word-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('custom-word-input');
    const text = input.value.trim();
    if (!text) return;
    send({ type: 'host:add_custom_word', text });
    input.value = '';
  });

  $('btn-toggle-player-kill').addEventListener('click', () => {
    if (!state) return;
    send({
      type: 'host:update_settings',
      settings: { allowPlayerKill: !state.settings.allowPlayerKill },
    });
  });

  $('btn-pause-timer').addEventListener('click', () => send({ type: 'host:toggle_pause' }));
  $('btn-add-minute').addEventListener('click', () => send({ type: 'host:add_time', deltaSec: 60 }));
  $('btn-enter-guessing').addEventListener('click', () => send({ type: 'host:enter_guessing' }));
  $('btn-undo-kill').addEventListener('click', () => send({ type: 'host:undo_kill' }));
  $('btn-enter-reveal').addEventListener('click', () => send({ type: 'host:enter_reveal' }));
  $('btn-finalize-round').addEventListener('click', () => send({ type: 'host:finalize_round' }));
  $('btn-next-round').addEventListener('click', () => send({ type: 'host:start_round' }));
  $('btn-back-lobby').addEventListener('click', () => send({ type: 'host:back_to_lobby' }));
  $('btn-close-kill-modal').addEventListener('click', closeKillModal);

  // Delegated clicks
  document.addEventListener('click', (e) => {
    const packBtn = e.target.closest('[data-pack]');
    if (packBtn && state) {
      const packId = packBtn.dataset.pack;
      const current = new Set(state.settings.selectedPacks);
      if (current.has(packId)) {
        if (current.size > 1 || state.customWords.length > 0) {
          current.delete(packId);
        } else {
          showToast('ต้องเลือกอย่างน้อย 1 หมวดคำ', true);
          return;
        }
      } else {
        current.add(packId);
      }
      send({
        type: 'host:update_settings',
        settings: { selectedPacks: Array.from(current) },
      });
      return;
    }

    const modeBtn = e.target.closest('#mode-seg .seg-btn');
    if (modeBtn) {
      send({
        type: 'host:update_settings',
        settings: { playMode: modeBtn.dataset.mode },
      });
      return;
    }

    const durBtn = e.target.closest('#duration-seg .seg-btn');
    if (durBtn) {
      send({
        type: 'host:update_settings',
        settings: { durationSec: Number(durBtn.dataset.sec) },
      });
      return;
    }

    const kickBtn = e.target.closest('[data-kick]');
    if (kickBtn) {
      send({ type: 'host:kick_player', playerId: kickBtn.dataset.kick });
      return;
    }

    const delWordBtn = e.target.closest('[data-del-word]');
    if (delWordBtn) {
      send({ type: 'host:remove_custom_word', wordId: delWordBtn.dataset.delWord });
      return;
    }

    const victimBtn = e.target.closest('[data-kill-victim]');
    if (victimBtn) {
      openKillModal(victimBtn.dataset.killVictim);
      return;
    }

    const killerOpt = e.target.closest('[data-killer-id]');
    if (killerOpt && pendingKillVictimId) {
      const killerId = killerOpt.dataset.killerId || null;
      send({
        type: 'host:record_kill',
        victimId: pendingKillVictimId,
        killerId,
      });
      closeKillModal();
      return;
    }

    const verdictBtn = e.target.closest('[data-verdict-id]');
    if (verdictBtn) {
      send({
        type: 'host:set_verdict',
        playerId: verdictBtn.dataset.verdictId,
        isCorrect: verdictBtn.dataset.verdict === 'true',
      });
    }
  });

  $('btn-new-room').addEventListener('click', () => {
    if (window.confirm('สร้างรหัสห้องใหม่? (ผู้เล่นเดิมจะต้องสแกน QR ห้องใหม่)')) {
      send({ type: 'host:new_room' });
    }
  });

  // Boot
  initTransport();
})();
