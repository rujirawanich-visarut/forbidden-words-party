'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const { GameEngine } = require('../server/gameEngine');
const { createServer } = require('../server/index');

test('GameEngine: enforces strict word privacy in secret mode and forehead mode', () => {
  const engine = new GameEngine({ rng: () => 0.25 });
  const { player: p1 } = engine.joinPlayer({ name: 'เหว่ง', avatar: '🦊' });
  const { player: p2 } = engine.joinPlayer({ name: 'เติ๊ด', avatar: '🐻' });
  const { player: p3 } = engine.joinPlayer({ name: 'มายด์', avatar: '🐼' });

  engine.updateSettings({ playMode: 'secret', selectedPacks: ['newyear'] });
  engine.startRound(1000);

  // Secret mode: viewer NEVER sees their own word while alive, DOES see others' words
  const view1 = engine.getPlayerView(p1.id, 1000);
  const selfInV1 = view1.players.find((p) => p.id === p1.id);
  const otherInV1 = view1.players.find((p) => p.id === p2.id);

  assert.equal(selfInV1.word, null, 'Alive player must NOT receive their own forbidden word in secret mode');
  assert.ok(typeof otherInV1.word === 'string' && otherInV1.word.length > 0, 'Player must see friends words');

  // Unique words dealt to all players
  const words = new Set([p1.word, p2.word, p3.word]);
  assert.equal(words.size, 3, 'All players must receive distinct words');

  // Host TV mode (includeSecrets=false) hides alive words
  const hostSafe = engine.getHostView(false, 1000);
  assert.ok(hostSafe.players.every((p) => p.word === null && p.wordHidden === true));

  // Host MC mode (includeSecrets=true) reveals alive words
  const hostMc = engine.getHostView(true, 1000);
  assert.ok(hostMc.players.every((p) => typeof p.word === 'string' && p.word.length > 0));

  // Forehead mode: viewer sees ONLY own word, hides friends' words
  engine.updateSettings({ playMode: 'forehead' });
  const fhView1 = engine.getPlayerView(p1.id, 1000);
  assert.equal(fhView1.players.find((p) => p.id === p1.id).word, p1.word);
  assert.equal(fhView1.players.find((p) => p.id === p2.id).word, null);
});

test('GameEngine: kill scoring, undo kill, guessing, reveal grading, and no double-counting', () => {
  const engine = new GameEngine({ rng: () => 0.4 });
  const { player: p1 } = engine.joinPlayer({ name: 'เอ', avatar: '🦊' });
  const { player: p2 } = engine.joinPlayer({ name: 'บี', avatar: '🐻' });
  const { player: p3 } = engine.joinPlayer({ name: 'ซี', avatar: '🐯' });

  engine.startRound(1000);

  // p1 baits p2 -> p1 gets +2 points & 1 kill, p2 is eliminated and sees own word
  engine.recordKill({ victimId: p2.id, killerId: p1.id, now: 5000 });
  assert.equal(p2.alive, false);
  assert.equal(p1.score, 2);
  assert.equal(p1.kills, 1);

  const p2ViewAfterDeath = engine.getPlayerView(p2.id, 5000);
  assert.equal(p2ViewAfterDeath.players.find((p) => p.id === p2.id).word, p2.word);

  // Undo kill refunds score and revives victim
  engine.undoLastKill();
  assert.equal(p2.alive, true);
  assert.equal(p1.score, 0);
  assert.equal(p1.kills, 0);

  // Re-apply kill on p2 by p1
  engine.recordKill({ victimId: p2.id, killerId: p1.id, now: 6000 });

  // Enter guessing phase
  engine.enterGuessingPhase();
  assert.equal(engine.phase, 'guessing');

  // Eliminated player cannot guess
  assert.throws(() => engine.submitGuess(p2.id, p2.word));

  // p1 guesses right (with extra whitespace), p3 guesses wrong
  engine.submitGuess(p1.id, `  ${p1.word}  `);
  engine.submitGuess(p3.id, 'ทายมั่วเลย');

  // Reveal phase
  engine.enterRevealPhase();
  assert.equal(engine.phase, 'reveal');
  assert.equal(p1.guessCorrect, true);
  assert.equal(p3.guessCorrect, false);

  // Host overrides p3 verdict to true (e.g., close enough pronunciation)
  engine.setGuessVerdict(p3.id, true);
  assert.equal(p3.guessCorrect, true);

  // Finalize round:
  // p1: 2 (kill) + 1 (survive) + 2 (guess) = 5
  // p2: 0
  // p3: 0 (kill) + 1 (survive) + 2 (guess) = 3
  assert.equal(engine.finalizeRound(), true);
  assert.equal(p1.score, 5);
  assert.equal(p2.score, 0);
  assert.equal(p3.score, 3);

  // Calling finalizeRound again must NOT double-count
  assert.equal(engine.finalizeRound(), false);
  assert.equal(p1.score, 5);
});

test('GameEngine: custom words and reconnect by token preserve player state', () => {
  const engine = new GameEngine();
  const { player: p1 } = engine.joinPlayer({ name: 'พลอย', avatar: '🐱' });
  const token = p1.token;

  engine.addCustomWord('หมูกระทะเที่ยงคืน', 'พลอย');
  assert.ok(engine.getAvailableWordPool().includes('หมูกระทะเที่ยงคืน'));

  engine.setPlayerConnection(p1.id, false);
  const { player: reconnectedP1, reconnected } = engine.joinPlayer({
    token,
    name: 'พลอย',
    avatar: '🐱',
  });
  assert.equal(reconnected, true);
  assert.equal(reconnectedP1.id, p1.id);
  assert.equal(reconnectedP1.connected, true);
});

test('Server integration: /api/info returns QR SVG and WebSockets sync Host + 2 Players', async () => {
  const { server } = createServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}`;

  try {
    // Verify /api/info returns QR SVG and joinUrl
    const infoRes = await fetch(`${baseUrl}/api/info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.ok(info.qrSvg.includes('<svg'));
    assert.ok(info.joinUrl.endsWith('/play'));

    // Connect Host + 2 Players
    const openWs = () =>
      new Promise((resolve, reject) => {
        const socket = new WebSocket(wsUrl);
        socket.once('open', () => resolve(socket));
        socket.once('error', reject);
      });

    const waitForMessage = (socket, predicate) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('WS timeout')), 3000);
        const onMsg = (raw) => {
          const data = JSON.parse(String(raw));
          if (predicate(data)) {
            clearTimeout(timer);
            socket.off('message', onMsg);
            resolve(data);
          }
        };
        socket.on('message', onMsg);
      });

    const [hostWs, p1Ws, p2Ws] = await Promise.all([openWs(), openWs(), openWs()]);

    const hostInitDone = waitForMessage(hostWs, (m) => m.type === 'state' && m.state.role === 'host');
    hostWs.send(JSON.stringify({ type: 'host:init', includeSecrets: false }));
    await hostInitDone;

    const p1Joined = waitForMessage(p1Ws, (m) => m.type === 'joined');
    p1Ws.send(JSON.stringify({ type: 'player:join', name: 'ต้น', avatar: '🦊' }));
    const p1Info = await p1Joined;

    const p2Joined = waitForMessage(p2Ws, (m) => m.type === 'joined');
    p2Ws.send(JSON.stringify({ type: 'player:join', name: 'ฝน', avatar: '🐰' }));
    const p2Info = await p2Joined;

    // Host starts round -> both players receive playing state with strict privacy
    const p1Playing = waitForMessage(
      p1Ws,
      (m) => m.type === 'state' && m.state.phase === 'playing'
    );
    const p2Playing = waitForMessage(
      p2Ws,
      (m) => m.type === 'state' && m.state.phase === 'playing'
    );

    hostWs.send(JSON.stringify({ type: 'host:start_round' }));
    const [s1, s2] = await Promise.all([p1Playing, p2Playing]);

    const p1Self = s1.state.players.find((p) => p.id === p1Info.playerId);
    const p1Friend = s1.state.players.find((p) => p.id === p2Info.playerId);
    const p2Self = s2.state.players.find((p) => p.id === p2Info.playerId);
    const p2Friend = s2.state.players.find((p) => p.id === p1Info.playerId);

    assert.equal(p1Self.word, null);
    assert.ok(p1Friend.word.length > 0);
    assert.equal(p2Self.word, null);
    assert.ok(p2Friend.word.length > 0);
    assert.notEqual(p1Friend.word, p2Friend.word);

    hostWs.close();
    p1Ws.close();
    p2Ws.close();
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
