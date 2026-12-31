'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const wordPacks = require('../public/word-packs');

const ROOT = path.join(__dirname, '..');

test('Firebase Hosting config isolates secondary site target from lumei-celestia main site', () => {
  const firebaserc = JSON.parse(fs.readFileSync(path.join(ROOT, '.firebaserc'), 'utf8'));
  const firebaseJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8'));

  assert.equal(firebaserc.projects.default, 'lumei-celestia');
  const partySites = firebaserc.targets['lumei-celestia'].hosting.party;
  assert.ok(Array.isArray(partySites) && partySites.length === 1);
  assert.notEqual(partySites[0], 'lumei-celestia', 'Must not target main lumei-celestia site');

  assert.equal(firebaseJson.hosting.target, 'party');
  assert.equal(firebaseJson.hosting.public, 'public');
  assert.equal(firebaseJson.database.rules, 'database.rules.json');

  const rewriteSources = firebaseJson.hosting.rewrites.map((r) => r.source);
  assert.ok(rewriteSources.includes('/host'));
  assert.ok(rewriteSources.includes('/play'));
});

test('Firebase RTDB Security Rules enforce word privacy and anti-score-tampering', () => {
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'database.rules.json'), 'utf8'));

  // Deny root by default
  assert.equal(rules.rules['.read'], false);
  assert.equal(rules.rules['.write'], false);

  const room = rules.rules.rooms['$roomCode'];
  assert.ok(room, 'rooms/$roomCode rule must exist');

  // Secrets rule enforces auth.uid !== $targetUid in secret mode and auth.uid === $targetUid in forehead mode
  const secretRead = room.secrets['$targetUid']['.read'];
  assert.ok(secretRead.includes("playMode').val() === 'secret' && auth.uid !== $targetUid"));
  assert.ok(secretRead.includes("playMode').val() === 'forehead' && auth.uid === $targetUid"));
  assert.ok(secretRead.includes("alive').val() === false"));
  assert.ok(secretRead.includes("phase').val() === 'reveal'"));

  // Host must have parent .write on collections cleared during startRound/reset (guesses, killRequests, secrets, customWords, players)
  for (const node of ['players', 'secrets', 'guesses', 'customWords', 'killRequests']) {
    assert.ok(
      room[node] && typeof room[node]['.write'] === 'string' && room[node]['.write'].includes('meta/hostUid'),
      `Parent node ${node} must grant Host .write permission so clearing/resetting never hits PERMISSION_DENIED`
    );
  }

  // Protected player fields cannot be modified by non-host
  const playerRules = room.players['$uid'];
  for (const field of ['score', 'kills', 'roundsSurvived', 'alive', 'inRound', 'guessCorrect']) {
    assert.ok(
      playerRules[field] && playerRules[field]['.validate'].includes('meta/hostUid'),
      `Player field ${field} must be host-protected`
    );
  }
});

test('Shared public/word-packs.js provides room code generator and 200+ Thai words', () => {
  const allPackIds = Object.keys(wordPacks.WORD_PACKS);
  const fullPool = wordPacks.buildWordPool(allPackIds, []);
  assert.ok(fullPool.length >= 200, `Expected >= 200 unique words, got ${fullPool.length}`);

  const code = wordPacks.generateRoomCode();
  assert.match(code, /^[A-Z0-9]{4}$/);
  assert.equal(wordPacks.normalizeThaiGuess('  ปี ใหม่  '), 'ปีใหม่');
});
