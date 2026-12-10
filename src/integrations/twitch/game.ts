import { winnerOf } from '../../features/endgame/result';
import type { Store } from '../../session/store';
import type { Action, SessionEvent, SessionState } from '../../session/types';
import { twitchChat } from './chat';
import { moveVoting } from './moveVoting';
import {
  applyPrediction,
  emptyPredictions,
  lockPredictions,
  PREDICTION_LOCK_PLIES,
  removeCaller,
  removeCallMessage,
  tally,
  winnersFor,
  type GameResult,
  type PredictionPick,
} from './predictions';

type SessionStore = Store<SessionState, Action, SessionEvent>;
/** A new game, the calls locked (T1), a call removed by a moderator or a
 *  channel switch, the game's end. */
export type TwitchGameChange = 'newGame' | 'locked' | 'calls' | 'ended';

/** How the game on the board ended, as chat predicts it; null while it runs.
 *  Who won is winnerOf's (features/endgame/result.ts, as the board's own
 *  line under it), so every decisive ending counts, a loss on time too. */
export function resultOf(s: SessionState): GameResult | null {
  // statusOf (session/step.ts), read off the phase here: this module is in
  // the lazy streaming chunk, and an import of step.ts from it splits
  // step.ts out of the entry chunk into one more first-load file (+0.8 KB).
  if (s.phase.tag !== 'ended') return null;
  const status = s.phase.status;
  const board = s.online?.game?.board ?? s.board;
  return winnerOf(status, board.sideToMove) ?? (status.startsWith('draw') ? 'draw' : null);
}

/** How many plies the game on the board has (the online match's, while
 *  one is on it). */
function pliesOf(s: SessionState): number {
  return (s.online?.game?.log ?? s.log).moves.length;
}

/** Which game is on the board: an online match by its code, else the solo
 *  log. A match coming on or off the board, or one match after another,
 *  is a new game for chat (fresh calls, unlocked), like a new solo log. */
function gameKey(s: SessionState): string {
  return s.online ? `match:${s.online.doc.code}` : s.log.id;
}

/**
 * Chat's game: T2 result calls (!white / !black / !draw, the latest per
 * viewer, locked after move PREDICTION_LOCK_MOVE) and the per-game
 * leaderboard. It follows the session, so the game on the board drives
 * it, not the panel: a new game (another log) clears the calls and the
 * scores; the end of the game awards +3 to whoever called it. A ban, a
 * timeout or a deleted call takes the call away; a switch to another
 * channel clears them. TwitchPanel shows it.
 */
class TwitchGame {
  private predictions = emptyPredictions();
  private logId: string | null = null;
  private result: GameResult | null = null;
  private listeners = new Set<(what: TwitchGameChange) => void>();
  private following = false;
  private channel: string | null = null;

  /** Starts following the session and chat (connect()), once. */
  follow(store: SessionStore): void {
    if (this.following) return;
    this.following = true;
    twitchChat.onMessage((msg) => {
      applyPrediction(this.predictions, msg);
    });
    twitchChat.onModeration((e) => {
      const removed =
        e.kind === 'clearUser'
          ? removeCaller(this.predictions, e.nick)
          : e.kind === 'clearMsg' && removeCallMessage(this.predictions, e.nick, e.id);
      if (removed) this.emit('calls');
    });
    // Calls made in one channel do not carry over to the next.
    twitchChat.onStatus((status) => {
      const ch = twitchChat.getChannel();
      if (status !== 'connected' || ch === this.channel) return;
      const switched = this.channel !== null;
      this.channel = ch;
      if (switched) {
        // The calls and the points were the other channel's viewers'.
        this.predictions.votes.clear();
        moveVoting.resetScores();
        this.emit('calls');
      }
    });
    const refresh = () => {
      const s = store.getState();
      const key = gameKey(s);
      if (key !== this.logId) {
        const first = this.logId === null;
        this.logId = key;
        this.result = null;
        if (!first) {
          this.predictions = emptyPredictions();
          moveVoting.resetScores();
          this.emit('newGame');
        }
      }
      if (pliesOf(s) >= PREDICTION_LOCK_PLIES && lockPredictions(this.predictions)) {
        this.emit('locked');
      }
      const result = resultOf(s);
      if (result !== this.result) {
        this.result = result;
        if (result) {
          moveVoting.awardResultCall(winnersFor(this.predictions, result));
          this.emit('ended');
        }
      }
    };
    store.subscribe(refresh);
    refresh();
  }

  /** The calls so far, per pick. */
  counts(): Record<PredictionPick, number> {
    return tally(this.predictions);
  }

  /** The calls are closed for this game (T1). */
  isLocked(): boolean {
    return this.predictions.locked;
  }

  /** How the game ended; null while it runs. */
  getResult(): GameResult | null {
    return this.result;
  }

  /** A new game, the lock, a call removed, or the game's end. */
  onChange(cb: (what: TwitchGameChange) => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  private emit(what: TwitchGameChange) {
    for (const cb of this.listeners) cb(what);
  }
}

export const twitchGame = new TwitchGame();
