'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { GameEngine } = require('./gameEngine');
const { AVATARS } = require('./wordPacks');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function detectLanAddresses() {
  const interfaces = os.networkInterfaces();
  const found = [];

  for (const [ifaceName, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue; // link-local

      // Rank common Wi-Fi / Mobile Hotspot private LAN addresses higher
      let priority = 10;
      const lower = ifaceName.toLowerCase();
      if (addr.address.startsWith('192.168.')) priority += 30;
      else if (addr.address.startsWith('172.20.')) priority += 28; // iOS Personal Hotspot
      else if (addr.address.startsWith('10.')) priority += 20;

      if (lower.includes('en0') || lower.includes('wi-fi') || lower.includes('wlan')) {
        priority += 15;
      }
      if (lower.includes('docker') || lower.includes('veth') || lower.includes('br-') || lower.includes('utun')) {
        priority -= 25;
      }

      found.push({ iface: ifaceName, address: addr.address, priority });
    }
  }

  found.sort((a, b) => b.priority - a.priority);
  return found;
}

function createServer({ port = Number(process.env.PORT) || 3000 } = {}) {
  const engine = new GameEngine();
  const hostClients = new Map(); // ws -> { includeSecrets: boolean }
  const playerClients = new Map(); // ws -> { playerId: string }

  function sendJson(ws, payload) {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function broadcastState() {
    const now = Date.now();
    for (const [ws, meta] of hostClients.entries()) {
      sendJson(ws, {
        type: 'state',
        state: engine.getHostView(meta.includeSecrets, now),
      });
    }
    for (const [ws, meta] of playerClients.entries()) {
      const view = engine.getPlayerView(meta.playerId, now);
      if (view) {
        sendJson(ws, { type: 'state', state: view });
      } else {
        sendJson(ws, { type: 'kicked', message: 'คุณถูกนำออกจากห้องโดย Host' });
        playerClients.delete(ws);
      }
    }
  }

  function broadcastTick() {
    if (engine.phase !== 'playing' || engine.settings.durationSec <= 0) return;
    const now = Date.now();
    const expired = engine.checkTimerExpired(now);
    if (expired) {
      broadcastState();
      return;
    }
    const tickPayload = {
      type: 'tick',
      remainingSec: engine.getRemainingSec(now),
      timerPaused: engine.timer.paused,
    };
    for (const ws of hostClients.keys()) sendJson(ws, tickPayload);
    for (const ws of playerClients.keys()) sendJson(ws, tickPayload);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = parsedUrl.pathname;

      if (pathname === '/api/info') {
        const lanList = detectLanAddresses();
        const requestedIp = parsedUrl.searchParams.get('ip');
        const envIp = process.env.HOST_IP;
        const activePort = server.address() ? server.address().port : port;
        const activeIp =
          (requestedIp && lanList.some((item) => item.address === requestedIp)
            ? requestedIp
            : null) ||
          envIp ||
          (lanList[0] ? lanList[0].address : 'localhost');

        const joinUrl = `http://${activeIp}:${activePort}/play`;
        const hostUrl = `http://${activeIp}:${activePort}/host`;
        const qrSvg = await QRCode.toString(joinUrl, {
          type: 'svg',
          margin: 1,
          width: 240,
          color: { dark: '#1c1814', light: '#ffffff' },
        });

        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            port: activePort,
            activeIp,
            addresses: lanList,
            joinUrl,
            hostUrl,
            qrSvg,
            avatars: AVATARS,
          })
        );
        return;
      }

      if (pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, phase: engine.phase, players: engine.players.size }));
        return;
      }

      // Route mapping
      let relPath = pathname;
      if (relPath === '/' || relPath === '') relPath = '/index.html';
      else if (relPath === '/host') relPath = '/host.html';
      else if (relPath === '/play') relPath = '/play.html';
      else if (relPath === '/favicon.ico') relPath = '/favicon.svg';

      const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(PUBLIC_DIR, safePath);

      if (!filePath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      fs.readFile(filePath, (err, content) => {
        if (err) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('404 Not Found');
          return;
        }
        const ext = path.extname(filePath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(content);
      });
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        sendJson(ws, { type: 'error', message: 'รูปแบบคำสั่งไม่ถูกต้อง' });
        return;
      }

      try {
        switch (msg.type) {
          // ---- HOST EVENTS ----
          case 'host:init': {
            playerClients.delete(ws);
            hostClients.set(ws, { includeSecrets: Boolean(msg.includeSecrets) });
            sendJson(ws, {
              type: 'state',
              state: engine.getHostView(Boolean(msg.includeSecrets)),
            });
            break;
          }

          case 'host:set_secrets': {
            if (!hostClients.has(ws)) return;
            hostClients.set(ws, { includeSecrets: Boolean(msg.includeSecrets) });
            sendJson(ws, {
              type: 'state',
              state: engine.getHostView(Boolean(msg.includeSecrets)),
            });
            break;
          }

          case 'host:update_settings': {
            if (!hostClients.has(ws)) return;
            engine.updateSettings(msg.settings || {});
            broadcastState();
            break;
          }

          case 'host:add_custom_word': {
            if (!hostClients.has(ws)) return;
            engine.addCustomWord(msg.text, 'Host');
            broadcastState();
            break;
          }

          case 'host:remove_custom_word': {
            if (!hostClients.has(ws)) return;
            engine.removeCustomWord(msg.wordId);
            broadcastState();
            break;
          }

          case 'host:start_round': {
            if (!hostClients.has(ws)) return;
            engine.startRound();
            broadcastState();
            break;
          }

          case 'host:record_kill': {
            if (!hostClients.has(ws)) return;
            engine.recordKill({
              victimId: msg.victimId,
              killerId: msg.killerId || null,
              reportedBy: 'Host',
            });
            broadcastState();
            break;
          }

          case 'host:undo_kill': {
            if (!hostClients.has(ws)) return;
            engine.undoLastKill();
            broadcastState();
            break;
          }

          case 'host:toggle_pause': {
            if (!hostClients.has(ws)) return;
            engine.togglePause();
            broadcastState();
            break;
          }

          case 'host:add_time': {
            if (!hostClients.has(ws)) return;
            engine.addTime(Number(msg.deltaSec) || 60);
            broadcastState();
            break;
          }

          case 'host:enter_guessing': {
            if (!hostClients.has(ws)) return;
            engine.enterGuessingPhase();
            broadcastState();
            break;
          }

          case 'host:enter_reveal': {
            if (!hostClients.has(ws)) return;
            engine.enterRevealPhase();
            broadcastState();
            break;
          }

          case 'host:set_verdict': {
            if (!hostClients.has(ws)) return;
            engine.setGuessVerdict(msg.playerId, msg.isCorrect);
            broadcastState();
            break;
          }

          case 'host:finalize_round': {
            if (!hostClients.has(ws)) return;
            engine.finalizeRound();
            broadcastState();
            break;
          }

          case 'host:back_to_lobby': {
            if (!hostClients.has(ws)) return;
            engine.backToLobby();
            broadcastState();
            break;
          }

          case 'host:reset_scores': {
            if (!hostClients.has(ws)) return;
            engine.resetAllScores();
            broadcastState();
            break;
          }

          case 'host:kick_player': {
            if (!hostClients.has(ws)) return;
            engine.removePlayer(msg.playerId);
            broadcastState();
            break;
          }

          // ---- PLAYER EVENTS ----
          case 'player:join': {
            hostClients.delete(ws);
            const { player, reconnected } = engine.joinPlayer({
              token: msg.token,
              name: msg.name,
              avatar: msg.avatar,
            });
            playerClients.set(ws, { playerId: player.id });
            sendJson(ws, {
              type: 'joined',
              playerId: player.id,
              token: player.token,
              reconnected,
            });
            broadcastState();
            break;
          }

          case 'player:add_custom_word': {
            const meta = playerClients.get(ws);
            if (!meta) return;
            const sender = engine.players.get(meta.playerId);
            engine.addCustomWord(msg.text, sender ? sender.name : 'ผู้เล่น');
            sendJson(ws, { type: 'toast', message: 'แอบใส่คำลงกองกลางเรียบร้อย!' });
            broadcastState();
            break;
          }

          case 'player:report_kill': {
            const meta = playerClients.get(ws);
            if (!meta) return;
            if (!engine.settings.allowPlayerKill) {
              throw new Error('รอบนี้ Host ตั้งค่าให้เฉพาะ Host เป็นคนกดบันทึก Kill');
            }
            const sender = engine.players.get(meta.playerId);
            engine.recordKill({
              victimId: msg.victimId,
              killerId: msg.killerId || null,
              reportedBy: sender ? sender.name : 'ผู้เล่น',
            });
            broadcastState();
            break;
          }

          case 'player:submit_guess': {
            const meta = playerClients.get(ws);
            if (!meta) return;
            engine.submitGuess(meta.playerId, msg.guess);
            broadcastState();
            break;
          }

          default:
            sendJson(ws, { type: 'error', message: `ไม่รู้จักคำสั่ง: ${msg.type}` });
        }
      } catch (err) {
        sendJson(ws, { type: 'error', message: err.message || 'เกิดข้อผิดพลาด' });
      }
    });

    ws.on('close', () => {
      if (hostClients.has(ws)) {
        hostClients.delete(ws);
      }
      const meta = playerClients.get(ws);
      if (meta) {
        playerClients.delete(ws);
        // Check if another socket is still active for the same playerId
        const stillOpen = Array.from(playerClients.values()).some(
          (m) => m.playerId === meta.playerId
        );
        if (!stillOpen) {
          engine.setPlayerConnection(meta.playerId, false);
          broadcastState();
        }
      }
    });
  });

  const tickInterval = setInterval(broadcastTick, 1000);
  server.on('close', () => clearInterval(tickInterval));

  return { server, wss, engine, detectLanAddresses };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server } = createServer({ port });

  server.listen(port, '0.0.0.0', async () => {
    const lanList = detectLanAddresses();
    const activeIp = process.env.HOST_IP || (lanList[0] ? lanList[0].address : 'localhost');
    const hostUrl = `http://localhost:${port}/host`;
    const joinUrl = `http://${activeIp}:${port}/play`;

    console.log('\n======================================================');
    console.log('  🎉 เกมคำต้องห้าม (Forbidden Words LAN Party) พร้อมแล้ว!');
    console.log('======================================================');
    console.log(`  📺 จอ Host (เปิดบนเครื่องนี้):  ${hostUrl}`);
    console.log(`  📱 ลิงก์มือถือผู้เล่น (LAN):    ${joinUrl}`);
    if (lanList.length > 1) {
      console.log('  🌐 IP อื่นที่พบในเครื่อง:');
      for (const item of lanList) {
        console.log(`     - ${item.iface}: http://${item.address}:${port}/play`);
      }
    }
    console.log('------------------------------------------------------');
    console.log('  สแกน QR Code ด้านล่างจากมือถือใน Wi-Fi / Hotspot เดียวกัน:\n');
    try {
      const terminalQr = await QRCode.toString(joinUrl, { type: 'terminal', small: true });
      console.log(terminalQr);
    } catch {
      // ignore terminal qr errors
    }
    console.log('  กด Ctrl+C เพื่อปิดเซิร์ฟเวอร์\n');
  });
}

module.exports = { createServer, detectLanAddresses };
