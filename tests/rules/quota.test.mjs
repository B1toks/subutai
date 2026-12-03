// Quota rules (security branch 2026-12): /training_games, /presence,
// /game_starts, /feedback and the owner's /mm_queue entry keep the size and
// shape the client gives them, with the server's time. "allowed" goes
// through the app's own functions, this branch's and v1.2.1's (the client
// that is live when these rules ship, see old-client.mjs); "denied" is a
// hand-made write that breaks one condition. Run with `npm run test:rules`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, addDoc, collection, doc, getDoc, getDocs, runTransaction, serverTimestamp, setDoc } from 'firebase/firestore';
import { PROJECT_ID, actAs, firestoreFor, terminateAll } from './client-stub.mjs';
import { clientSrcAt } from './old-client.mjs';

const now = {
  training: await import('../../src/firebase/trainingGames.ts'),
  presence: await import('../../src/firebase/presence.ts'),
  starts: await import('../../src/firebase/gameStarts.ts'),
  feedback: await import('../../src/firebase/feedback.ts'),
  queue: await import('../../src/firebase/quickMatch.ts'),
};
const V121 = clientSrcAt('v1.2.1');
const from121 = (p) => import(new URL(p, V121).href);
const v121 = {
  training: await from121('firebase/trainingGames.ts'),
  presence: await from121('firebase/presence.ts'),
  starts: await from121('firebase/gameStarts.ts'),
  feedback: await from121('firebase/feedback.ts'),
  queue: await from121('firebase/quickMatch.ts'),
};
const CLIENTS = [['this branch', now], ['v1.2.1', v121]];

const RULES = readFileSync(process.env.RULES_FILE ?? new URL('../../firestore.rules', import.meta.url), 'utf8');
let env;
const start = async (rules) => {
  await env?.cleanup();
  await terminateAll();
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules } });
};
before(() => start(RULES));
beforeEach(async () => { await env.clearFirestore(); });
after(async () => { await terminateAll(); await env.cleanup(); });

const owner = () => firestoreFor('owner');
const as = (uid) => firestoreFor(uid);
const read = async (p) => (await getDoc(doc(owner(), p))).data();
const all = async (c) => (await getDocs(collection(owner(), c))).docs.map((d) => d.data());
const seed = (p, d) => setDoc(doc(owner(), p), d);
const denied = (p) => assert.rejects(p, (e) => e?.code === 'permission-denied');
const ago = (ms) => Timestamp.fromMillis(Date.now() - ms);
const until = async (what, ok) => {
  for (let i = 0; !(await ok()); i++) {
    assert.ok(i < 100, `${what} never happened`);
    await new Promise((r) => setTimeout(r, 100));
  }
};

const e4 = { san: 'e2→e4', move: { kind: 'normal', from: 'e2', to: 'e4' }, topology: 'A', timestamp: 1_700_000_000_000 };
const trainingArgs = {
  log: { initialTopology: 'A', moves: [e4] },
  chess960Id: 'RNBQKBNR',
  seed: 1_700_000_000_000,
  outcome: 'draw',
  moveCount: 1,
  finalEvalFromWhite: 12,
  aiVersion: 'v3-test',
  durationMs: 61_000,
};
/** A training game as saveTrainingGame writes it, as raw data. */
const trainingDoc = (over = {}) => ({
  playerId: 'tara',
  chess960Id: 'RNBQKBNR',
  seed: 1_700_000_000_000,
  moveCount: 1,
  outcome: 'draw',
  log: { initialTopology: 'A', moves: [e4] },
  finalEvalFromWhite: 12,
  aiVersion: 'v3-test',
  createdAt: serverTimestamp(),
  durationMs: 61_000,
  ...over,
});

// The transition for v1.2.1's training games ends on this date
// (trainingWriterOk); its "allowed" test stops there, and both go away with
// the branch (docs/FIRESTORE-RULES.md, deploy step 7).
const TRANSITION_ENDS = Date.UTC(2027, 0, 15);

describe('/training_games', () => {
  for (const [who, c] of CLIENTS) {
    const over = who === 'v1.2.1' && Date.now() >= TRANSITION_ENDS;
    it(`allowed: a self-play game saved by ${who} (saveTrainingGame)`, {
      skip: over && 'the transition is over: remove trainingWriterOk\'s old branch and this case',
    }, async () => {
      actAs('tara');
      await c.training.saveTrainingGame(trainingArgs);
      const [g] = await all('training_games');
      assert.equal(g.moveCount, 1);
      assert.equal(g.playerId, who === 'v1.2.1' ? undefined : 'tara');
    });
  }

  it('TRANSITION: after 2027-01-15 a game without playerId (v1.2.1) is denied; this branch still saves', async () => {
    const past = RULES.replace('timestamp.date(2027, 1, 15)', 'timestamp.date(2020, 1, 1)');
    assert.notEqual(past, RULES, 'the transition date is not in the rules');
    await start(past);
    try {
      actAs('tara');
      await denied(v121.training.saveTrainingGame(trainingArgs));
      await now.training.saveTrainingGame(trainingArgs);
      assert.equal((await all('training_games')).length, 1);
    } finally {
      await start(RULES);
    }
  });

  it('allowed: the raw shape, with no durationMs, and a run longer than a day (a laptop that slept)', async () => {
    const { durationMs: _d, ...rest } = trainingDoc();
    await addDoc(collection(as('tara'), 'training_games'), rest);
    await addDoc(collection(as('tara'), 'training_games'), trainingDoc({ durationMs: 3 * 86_400_000 }));
  });

  const bad = {
    'another uid in playerId': { playerId: 'gus' },
    'a null playerId': { playerId: null },
    'a key of its own': { junk: 'x'.repeat(1000) },
    'a client date': { createdAt: Timestamp.now() },
    'no createdAt': { createdAt: undefined },
    'a seed that is a string': { seed: '1700000000000' },
    'a seed that is a map': { seed: { a: 1 } },
    'a chess960Id of 9': { chess960Id: 'RNBQKBNRR' },
    'an aiVersion of 41': { aiVersion: 'v'.repeat(41) },
    'a moveCount of 401': { moveCount: 401 },
    'an unknown outcome': { outcome: 'white-win' },
    '901 log entries': { log: { initialTopology: 'A', moves: Array(901).fill(e4) } },
    'a log key of its own': { log: { initialTopology: 'A', moves: [e4], blob: 'x' } },
    'a log topology C': { log: { initialTopology: 'C', moves: [e4] } },
    'a log that is a string': { log: 'x' },
    'an eval that is a string': { finalEvalFromWhite: '12' },
    'a negative durationMs': { durationMs: -1 },
    'a durationMs that is a string': { durationMs: '61000' },
  };
  for (const [what, over] of Object.entries(bad)) {
    it(`denied: ${what}`, async () => {
      const d = trainingDoc(over);
      for (const k of Object.keys(d)) if (d[k] === undefined) delete d[k];
      await denied(addDoc(collection(as('tara'), 'training_games'), d));
    });
  }

  it('denied: signed out', async () => {
    await denied(addDoc(collection(env.unauthenticatedContext().firestore(), 'training_games'), trainingDoc()));
  });
});

describe('/presence', () => {
  for (const [who, c] of CLIENTS) {
    it(`allowed: the beat of ${who} creates and refreshes the doc (writePresence)`, async () => {
      actAs('pia');
      await c.presence.writePresence('pia');
      const first = (await read('presence/pia')).lastSeen;
      await c.presence.writePresence('pia');
      assert.ok((await read('presence/pia')).lastSeen.toMillis() >= first.toMillis());
    });
  }
  it('denied: a lastSeen in the future (stays "online")', async () => {
    await denied(setDoc(doc(as('pia'), 'presence/pia'), { lastSeen: Timestamp.fromMillis(Date.now() + 3_600_000) }));
  });
  it('denied: a lastSeen in the past, over an existing doc', async () => {
    await seed('presence/pia', { lastSeen: ago(1000) });
    await denied(setDoc(doc(as('pia'), 'presence/pia'), { lastSeen: ago(500) }));
  });
  it('denied: lastSeen of another type, or another key', async () => {
    await denied(setDoc(doc(as('pia'), 'presence/pia'), { lastSeen: 'now' }));
    await denied(setDoc(doc(as('pia'), 'presence/pia'), { lastSeen: serverTimestamp(), junk: 'x' }));
    await denied(setDoc(doc(as('pia'), 'presence/pia'), {}));
  });
  it("denied: another player's doc", async () => {
    await denied(setDoc(doc(as('pia'), 'presence/gus'), { lastSeen: serverTimestamp() }));
  });
});

describe('/game_starts', () => {
  const args = { uid: 'sam', chess960Id: 'RNBQKBNR', seed: 1_700_000_000_000, gameMode: 'classic' };
  for (const [who, c] of CLIENTS) {
    it(`allowed: the first-move ping of ${who} (logGameStart)`, async () => {
      actAs('sam');
      c.starts.logGameStart(args);
      await until('the ping', async () => (await all('game_starts')).length === 1);
      assert.equal(Number.isInteger((await all('game_starts'))[0].seed), true);
    });
  }
  const startDoc = (over = {}) => ({
    playerId: 'sam', chess960Id: 'RNBQKBNR', seed: 1_700_000_000_000, gameMode: 'roulette', createdAt: serverTimestamp(), ...over,
  });
  const bad = {
    'a seed that is a string': { seed: 'x'.repeat(5000) },
    'a seed that is a map': { seed: { a: 'x' } },
    'a seed with a fraction': { seed: 1.5 },
    'a client date': { createdAt: Timestamp.now() },
    'a date in 1970': { createdAt: Timestamp.fromMillis(0) },
    'another uid': { playerId: 'gus' },
  };
  for (const [what, over] of Object.entries(bad)) {
    it(`denied: ${what}`, async () => {
      await denied(addDoc(collection(as('sam'), 'game_starts'), startDoc(over)));
    });
  }
  it('denied: no createdAt', async () => {
    const { createdAt: _c, ...rest } = startDoc();
    await denied(addDoc(collection(as('sam'), 'game_starts'), rest));
  });
});

describe('/feedback', () => {
  const payload = {
    type: 'game',
    playerId: 'fay',
    playerName: 'Fay',
    rating: 'good',
    comment: 'nice',
    gameContext: { outcome: 'human-win', moveCount: 23, points: 410, chess960Id: 'RNBQKBNR' },
  };
  for (const [who, c] of CLIENTS) {
    it(`allowed: game feedback with its context from ${who} (submitFeedback)`, async () => {
      actAs('fay');
      await c.feedback.submitFeedback(payload);
      await c.feedback.submitFeedback({ type: 'general', playerId: 'fay', playerName: 'Fay', liked: 'the music' });
      assert.equal((await all('feedback')).length, 2);
    });
  }
  const fbDoc = (over = {}) => ({
    type: 'game', playerId: 'fay', playerName: 'Fay', createdAt: serverTimestamp(), userAgent: 'test',
    gameContext: { outcome: 'draw', moveCount: 3, points: 0, chess960Id: 'RNBQKBNR' }, ...over,
  });
  const ctx = (over) => ({ gameContext: { outcome: 'draw', moveCount: 3, points: 0, chess960Id: 'RNBQKBNR', ...over } });
  const bad = {
    'a gameContext that is a string': { gameContext: 'x'.repeat(100_000) },
    'a gameContext that is a list': { gameContext: ['x'] },
    'a key of its own in gameContext': ctx({ blob: 'x' }),
    'a chess960Id of 1000 in gameContext': ctx({ chess960Id: 'R'.repeat(1000) }),
    'an unknown outcome in gameContext': ctx({ outcome: 'x'.repeat(50) }),
    'a moveCount with a fraction': ctx({ moveCount: 1.5 }),
    'points that are a string': ctx({ points: '410' }),
    'negative points': ctx({ points: -1 }),
    'a client date': { createdAt: Timestamp.now() },
  };
  for (const [what, over] of Object.entries(bad)) {
    it(`denied: ${what}`, async () => {
      await denied(addDoc(collection(as('fay'), 'feedback'), fbDoc(over)));
    });
  }
});

describe('/mm_queue: the owner\'s entry', () => {
  for (const [who, c] of CLIENTS) {
    it(`allowed: ${who} queues, and queues again over an old claimed entry (findQuickMatch)`, async () => {
      actAs('quinn');
      for (const old of [null, { uid: 'quinn', displayName: 'Quinn', matchCode: 'ABCDEF', claimedBy: 'carl', createdAt: ago(60_000) }]) {
        if (old) await seed('mm_queue/quinn', old);
        const h = c.queue.findQuickMatch({ uid: 'quinn', displayName: 'Quinn' });
        await until('the queue entry', async () => (await read('mm_queue/quinn'))?.matchCode === null);
        const e = await read('mm_queue/quinn');
        assert.deepEqual(Object.keys(e).sort(), ['createdAt', 'displayName', 'matchCode', 'uid']);
        h.cancel();
        assert.equal((await h.result).kind, 'cancelled');
      }
    });
  }
  const entry = (over = {}) => ({ uid: 'quinn', displayName: 'Quinn', matchCode: null, createdAt: serverTimestamp(), ...over });
  const bad = {
    'dated 1970 (first in the queue for good, R-10)': { createdAt: Timestamp.fromMillis(0) },
    'a client date': { createdAt: Timestamp.now() },
    'a key of its own': { blob: 'x'.repeat(100_000) },
    'a matchCode of its own': { matchCode: 'ABCDEF' },
    'a name over 20': { displayName: 'Q'.repeat(21) },
    'another uid': { uid: 'gus' },
  };
  for (const [what, over] of Object.entries(bad)) {
    it(`denied: a create with ${what}`, async () => {
      await denied(setDoc(doc(as('quinn'), 'mm_queue/quinn'), entry(over)));
    });
    it(`denied: an update of its own entry with ${what}`, async () => {
      await seed('mm_queue/quinn', { uid: 'quinn', displayName: 'Quinn', matchCode: null, createdAt: ago(1000) });
      await denied(setDoc(doc(as('quinn'), 'mm_queue/quinn'), entry(over)));
    });
  }
  it('allowed: the claim of a waiting entry by another player is unchanged', async () => {
    await seed('mm_queue/quinn', { uid: 'quinn', displayName: 'Quinn', matchCode: null, createdAt: ago(1000) });
    await setDoc(doc(as('carl'), 'mm_queue/quinn'), { matchCode: 'ABCDEF', claimedBy: 'carl' }, { merge: true });
    assert.equal((await read('mm_queue/quinn')).matchCode, 'ABCDEF');
  });
});

describe('/displayNames: createdAt (code review of the branch)', () => {
  for (const [who, ref] of [['this branch', '../../src/firebase/auth.ts'], ['v1.2.1', new URL('firebase/auth.ts', V121).href]]) {
    it(`allowed: ${who} claims a name and renames (claimDisplayName, changeDisplayName)`, async () => {
      const { claimDisplayName, changeDisplayName } = await import(ref);
      actAs('nina');
      await claimDisplayName('nina', 'Nina');
      await claimDisplayName('nina', 'Nina');
      await changeDisplayName('nina', 'Nina', 'Ninette');
      assert.equal((await read('displayNames/ninette')).uid, 'nina');
    });
  }
  const claimWith = (createdAt) => {
    const db = as('nina');
    return runTransaction(db, async (tx) => {
      tx.set(doc(db, 'displayNames', 'nina'), { uid: 'nina', createdAt });
      tx.set(doc(db, 'users', 'nina'), {
        uid: 'nina', displayName: 'Nina', displayNameLower: 'nina', createdAt: serverTimestamp(), lastActive: serverTimestamp(),
      }, { merge: true });
    });
  };
  for (const [what, v] of [['a megabyte string', 'x'.repeat(100_000)], ['1970', Timestamp.fromMillis(0)], ['a client date', Timestamp.now()]]) {
    it(`denied: a reservation dated ${what}, created or rewritten`, async () => {
      await denied(claimWith(v));
      await claimWith(serverTimestamp());
      await denied(setDoc(doc(as('nina'), 'displayNames/nina'), { uid: 'nina', createdAt: v }));
    });
  }
});

describe('/games: the extra fields (code review of the branch)', () => {
  const moves = Array.from({ length: 19 }, () => e4);
  const game = (over = {}) => ({
    playerId: 'gina', playerName: 'Gina', chess960Id: 'RNBQKBNR', seed: 1_700_000_000_000, humanColor: 'white',
    outcome: 'human-win', moveCount: 10, log: { initialTopology: 'A', moves }, vsAI: false,
    opponentId: 'olga', opponentName: 'Olga', matchCode: 'ABC123', gameMode: 'classic',
    points: { total: 0, moveCount: 10, counted: false, movePoints: 0, capturePoints: 0, qualityPoints: 0, rotationPoints: 0, outcomeBonus: 0 },
    createdAt: serverTimestamp(), ...over,
  });
  it('allowed: an online copy as saveMultiplayerGameToGames writes it', async () => {
    await setDoc(doc(as('gina'), 'games/mp-ABC123-gina'), game());
  });
  const bad = {
    'an opponentName of 21': { opponentName: 'O'.repeat(21) },
    'an opponentName of 100 000': { opponentName: 'O'.repeat(100_000) },
    'an opponentId of 129': { opponentId: 'o'.repeat(129) },
    'a matchCode of 9': { matchCode: 'ABCDEFGHI' },
    'a seed that is a map': { seed: { blob: 'x'.repeat(1000) } },
    'a seed that is a string': { seed: '1700000000000' },
    'vsAI that is a string': { vsAI: 'x'.repeat(1000) },
  };
  for (const [what, over] of Object.entries(bad)) {
    it(`denied: ${what}`, async () => {
      await denied(setDoc(doc(as('gina'), 'games/mp-ABC123-gina'), game(over)));
    });
  }
});

describe('/games: start topology and quality counts (security audit of the branch)', () => {
  const moves = Array.from({ length: 19 }, () => e4);
  const pts = { total: 0, moveCount: 10, counted: false, movePoints: 0, capturePoints: 0, qualityPoints: 0, rotationPoints: 0, outcomeBonus: 0 };
  const game = (over = {}) => ({
    playerId: 'gina', playerName: 'Gina', chess960Id: 'RNBQKBNR', seed: 1, humanColor: 'white', outcome: 'ai-win',
    moveCount: 10, log: { initialTopology: 'A', moves }, vsAI: true, points: pts, createdAt: serverTimestamp(), ...over,
  });
  it('allowed: counts as computeGamePoints writes them', async () => {
    const counts = { brilliant: 0, best: 3, good: 5, mistake: 1, blunder: 1 };
    await addDoc(collection(as('gina'), 'games'), game({ points: { ...pts, moveQualityCounts: counts } }));
  });
  const bad = {
    'a start topology C': { log: { initialTopology: 'C', moves } },
    'a start topology of 100 000': { log: { initialTopology: 'A'.repeat(100_000), moves } },
    'a quality count that is a string': { points: { ...pts, moveQualityCounts: { best: 'x'.repeat(100_000) } } },
    'a quality count that is a map': { points: { ...pts, moveQualityCounts: { blunder: { a: 1 } } } },
  };
  for (const [what, over] of Object.entries(bad)) {
    it(`denied: ${what}`, async () => {
      await denied(addDoc(collection(as('gina'), 'games'), game(over)));
    });
  }
});

describe('/matches create: times and turn (security audit of the branch)', () => {
  for (const [who, ref] of [['this branch', '../../src/firebase/matches.ts'], ['v1.2.1', new URL('firebase/matches.ts', V121).href]]) {
    it(`allowed: ${who} creates a match (createMatch)`, async () => {
      const { createMatch } = await import(ref);
      actAs('hana');
      const code = await createMatch({ uid: 'hana', displayName: 'Hana' });
      assert.equal((await read(`matches/${code}`)).status, 'waiting');
    });
  }
  const bad = {
    'createdAt of 100 000 characters': { createdAt: 'x'.repeat(100_000) },
    'createdAt in 1970': { createdAt: Timestamp.fromMillis(0) },
    'a client lastActivity': { lastActivity: Timestamp.now() },
    'a currentTurn of its own': { currentTurn: 'x'.repeat(100_000) },
  };
  for (const [what, over] of Object.entries(bad)) {
    it(`denied: ${what}`, async () => {
      const { buildMatchDocPayload } = await import('../../src/firebase/matches.ts');
      const d = { ...buildMatchDocPayload({ uid: 'hana', displayName: 'Hana' }, 'QZ7K2M'), ...over };
      await denied(setDoc(doc(as('hana'), 'matches/QZ7K2M'), d));
      await setDoc(doc(as('hana'), 'matches/QZ7K2M'), buildMatchDocPayload({ uid: 'hana', displayName: 'Hana' }, 'QZ7K2M'));
    });
  }
});
