import { session } from '../session/session';
import { twitchGame } from './twitch/game';

/**
 * The Twitch integration, loaded with TWITCH_UI when the Twitch panel
 * first opens (./index.ts loads this module), never in the first load.
 * What the app uses of it is here; TwitchPanel, lazy itself, imports the
 * rest directly. It imports nothing of the music.
 */
export { moveVoting } from './twitch/moveVoting';

let connected = false;

/** Hooks chat's game (its result calls and leaderboard) to the game on
 *  the board, once. */
export function connect(): void {
  if (connected) return;
  connected = true;
  twitchGame.follow(session);
}
