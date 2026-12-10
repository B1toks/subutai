/**
 * T2 — chat predictions. Viewers type !white / !black / !draw (or the
 * short forms !w !b !d) while a game is running. One call per viewer:
 * a later command replaces the earlier one, until the calls lock after
 * move PREDICTION_LOCK_MOVE (T1). From then on nothing is accepted, a
 * change of mind included, so a call made when the game is already
 * decided cannot score. When the game ends, everyone who called the
 * result is a winner (+3, moveVoting.awardResultCall).
 *
 * Why a lock and not fewer points for a late call: a lock is one rule a
 * streamer can say out loud ("calls close after move 10") and the panel
 * can show; a sliding score still pays a little for calling a mate in
 * one, and is hard to read off the screen. Twitch's own Predictions work
 * the same way (a window, then locked).
 */

import type { TwitchChatMessage } from './chat';

export type PredictionPick = 'white' | 'black' | 'draw';
export type GameResult = PredictionPick;

/** The calls lock once this many moves (both sides) are on the board. */
export const PREDICTION_LOCK_MOVE = 10;
/** The same in plies, the game log's entries. */
export const PREDICTION_LOCK_PLIES = PREDICTION_LOCK_MOVE * 2;

export interface PredictionState {
  /** nick → the viewer's call, and the message it came in (for CLEARMSG). */
  votes: Map<string, { pick: PredictionPick; displayName: string; color: string; msgId: string }>;
  /** No call is accepted or changed any more (T1). */
  locked: boolean;
}

export function emptyPredictions(): PredictionState {
  return { votes: new Map(), locked: false };
}

const COMMANDS: Record<string, PredictionPick> = {
  '!white': 'white',
  '!w': 'white',
  '!black': 'black',
  '!b': 'black',
  '!draw': 'draw',
  '!d': 'draw',
};

/** Returns the pick if the message is a prediction command, else null. */
export function parsePrediction(text: string): PredictionPick | null {
  const word = text.trim().toLowerCase().split(/\s+/)[0];
  return COMMANDS[word] ?? null;
}

/** Apply a chat message to the state. Returns true when it was a call that
 *  counted (callers re-render the tally only then): not from a bot or the
 *  channel, and not after the lock. */
export function applyPrediction(state: PredictionState, msg: TwitchChatMessage): boolean {
  if (state.locked || !msg.voter) return false;
  const pick = parsePrediction(msg.text);
  if (!pick) return false;
  state.votes.set(msg.nick, {
    pick,
    displayName: msg.displayName,
    color: msg.color,
    msgId: msg.id,
  });
  return true;
}

/** Locks the calls (T1); true if they were open. */
export function lockPredictions(state: PredictionState): boolean {
  if (state.locked) return false;
  state.locked = true;
  return true;
}

/** A banned or timed-out viewer's call goes (CLEARCHAT), locked or not. */
export function removeCaller(state: PredictionState, nick: string): boolean {
  return state.votes.delete(nick);
}

/** A deleted message takes its call with it (CLEARMSG), if that message is
 *  the viewer's current call. */
export function removeCallMessage(state: PredictionState, nick: string, msgId: string): boolean {
  if (state.votes.get(nick)?.msgId !== msgId) return false;
  return state.votes.delete(nick);
}

export function tally(state: PredictionState): Record<PredictionPick, number> {
  const t: Record<PredictionPick, number> = { white: 0, black: 0, draw: 0 };
  for (const v of state.votes.values()) t[v.pick]++;
  return t;
}

export interface PredictionWinner {
  nick: string;
  displayName: string;
  color: string;
}

export function winnersFor(state: PredictionState, result: GameResult): PredictionWinner[] {
  const out: PredictionWinner[] = [];
  for (const [nick, v] of state.votes) {
    if (v.pick === result) out.push({ nick, displayName: v.displayName, color: v.color });
  }
  return out;
}
