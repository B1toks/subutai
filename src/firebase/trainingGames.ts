import {
  addDoc,
  collection,
  serverTimestamp,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db } from './client';
import type { GameLog, LoggedMove } from '../recording/log';
import type { GameOutcome } from '../analysis/points';
import type { TopologyState } from '../engine/types';

interface StoredMove {
  san?: string;
  move: LoggedMove['move'];
  topology?: TopologyState;
  timestamp: number;
  /** Optional shallow-search label from White's perspective (centipawns). */
  searchScore?: number;
}

interface StoredGameLog {
  initialTopology: TopologyState;
  moves: StoredMove[];
}

/** Shape of a /training_games/{id} document. Intentionally separate from
 *  /games — auto-played runs don't earn points and don't show in the
 *  leaderboard. Written only signed in (DEF-11), by the uid in playerId. */
export interface TrainingGameDoc {
  /** Security branch 2026-12: the uid that wrote it (the rules ask for the
   *  writer's own uid, so a run's games can be told apart and cleaned up).
   *  Absent on the games saved before it. */
  playerId?: string;
  chess960Id: string;
  seed: number;
  moveCount: number;
  outcome: GameOutcome;
  log: StoredGameLog;
  finalEvalFromWhite: number;
  aiVersion: string;
  createdAt: Timestamp;
  /** Wall-clock duration of the run in ms. Stage P addendum 7 — used by
   *  the /?stats=1 dashboard to surface "Avg game duration". Optional for
   *  back-compat with docs written before this field was added. */
  durationMs?: number;
}

function serializeGameLog(log: GameLog): StoredGameLog {
  return {
    initialTopology: log.initialTopology,
    moves: log.moves.map((m) => {
      // Firestore rejects `undefined` values — only include searchScore when
      // the labeller actually produced one.
      const stored: StoredMove = {
        san: m.san,
        move: m.move,
        topology: m.topology,
        timestamp: m.timestamp,
      };
      if (typeof m.searchScore === 'number') stored.searchScore = m.searchScore;
      return stored;
    }),
  };
}

export async function saveTrainingGame(args: {
  log: GameLog;
  chess960Id: string;
  seed: number;
  outcome: GameOutcome;
  moveCount: number;
  finalEvalFromWhite: number;
  aiVersion: string;
  durationMs?: number;
}): Promise<string> {
  // Auth may still be restoring the saved session on a cold start; a
  // Firestore write would wait for it too, so wait before reading the uid.
  await auth.authStateReady();
  const playerId = auth.currentUser?.uid;
  if (!playerId) throw new Error('saveTrainingGame: not signed in');
  const payload: Record<string, unknown> = {
    playerId,
    chess960Id: args.chess960Id,
    seed: args.seed,
    moveCount: args.moveCount,
    outcome: args.outcome,
    log: serializeGameLog(args.log),
    finalEvalFromWhite: args.finalEvalFromWhite,
    aiVersion: args.aiVersion,
    createdAt: serverTimestamp(),
  };
  // The rules take no negative duration; a wall clock set back during the
  // game would give one (as saveCompletedGame does for /games).
  if (typeof args.durationMs === 'number') payload.durationMs = Math.max(0, args.durationMs);
  const ref = await addDoc(collection(db, 'training_games'), payload);
  return ref.id;
}
