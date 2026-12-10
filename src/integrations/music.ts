import { session } from '../session/session';
import { beatComboOnEvents } from '../services/beatCombo';
import { startBoardPulse } from './music/boardPulse';

/**
 * The music integration, loaded only with MUSIC_UI and only after the
 * first load (./index.ts loads this module). What the app uses of it is
 * here; MusicDock, lazy itself, imports the rest directly. Nothing of
 * Twitch is in here, and nothing of this is in ./twitch.ts.
 */
export { beatEngine } from './music/beatEngine';
export { beatMode } from './music/beatMode';
export { eqSettings } from './music/eqSettings';
export { micEq } from './music/micEqualizer';
export { vizMode } from './music/vizMode';
export { BeatCombo } from './music/BeatCombo';
export { MusicScorePanel } from './music/MusicScorePanel';
export { PerimeterEqualizer } from './music/PerimeterEqualizer';

let connected = false;

/** Hooks the music to the game, once: the beat combo scores the moves
 *  made here, and the board pulses on the beat. */
export function connect(): void {
  if (connected) return;
  connected = true;
  session.onEvents(beatComboOnEvents);
  startBoardPulse();
}
