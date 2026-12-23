import type { Dispatch, SetStateAction } from 'react';
import type { User } from 'firebase/auth';
import { Cast, Disc3, HelpCircle, Menu, MessageSquare, SlidersHorizontal, Trophy, X } from 'lucide-react';
import { AudioToggle } from './AudioToggle';
import { Effects3DToggle } from './Effects3DToggle';
import { EffectsToggle } from './EffectsToggle';
import { Icon } from '../components/Icon';
import type { MultiplayerSyncHandle } from '../features/online/useMultiplayerSync';
import { MusicToggle } from '../features/music/MusicToggle';
import { NeonLogo } from './NeonLogo';
import { ThemeToggle } from './ThemeToggle';
import { Tooltip } from '../components/Tooltip';
import { UserMenu } from './UserMenu';
import { MUSIC_UI, TWITCH_UI } from '../featureFlags';
import { logOf, modeOf, gameStatusOf } from '../features/game/boardView';
import { useSession } from '../session/useSession';
import { busy } from '../ui/busy';

type MobilePanel = 'none' | 'menu' | 'setup';
type View = 'game' | 'review' | 'leaderboard' | 'friend-lobby';

interface AppHeaderProps {
  isMultiplayer: boolean;
  /** The live match (useOnlineMatch); null outside one. */
  mpSync: MultiplayerSyncHandle | null;
  opponentMode: 'ai' | 'friend' | 'local';
  /** The phone drawers (useMobileDrawers). */
  mobilePanel: MobilePanel;
  setMobilePanel: Dispatch<SetStateAction<MobilePanel>>;
  /** The music dock (useMusicState, MUSIC_UI only) and the Twitch panel
   *  (useTwitchState, TWITCH_UI). */
  showMusicDock: boolean;
  setShowMusicDock: Dispatch<SetStateAction<boolean>>;
  showTwitch: boolean;
  setShowTwitch: Dispatch<SetStateAction<boolean>>;
  /** Feedback needs a signed-in, named player (useAuth). */
  user: User | null;
  displayName: string | null;
  setShowFeedbackModal: (open: boolean) => void;
  setShowHelp: (open: boolean) => void;
  setShowNameModal: (open: boolean) => void;
  /** Asks before leaving a game in progress (useNavigationGuards). */
  guardLeave: (what: string, destroys: boolean, run: () => void) => void;
  setView: (view: View) => void;
}

/**
 * The top bar: the phone drawers' buttons, the brand with the LIVE / READY
 * / OVER pill and the game's line, the music (MUSIC_UI) and Twitch buttons,
 * feedback, rules, the sound / effects / theme toggles, the leaderboard
 * and the player's name. The game's state comes from the session (the
 * match's while one is played here); the dialogs and panels it opens are
 * App's. The data-tour targets (mobile-menu, mobile-setup, header, music,
 * twitch) are on the same elements as before. Order does not matter.
 */
export function AppHeader({
  isMultiplayer,
  mpSync,
  opponentMode,
  mobilePanel,
  setMobilePanel,
  showMusicDock,
  setShowMusicDock,
  showTwitch,
  setShowTwitch,
  user,
  displayName,
  setShowFeedbackModal,
  setShowHelp,
  setShowNameModal,
  guardLeave,
  setView,
}: AppHeaderProps) {
  const gameStatus = useSession(gameStatusOf);
  const log = useSession(logOf(isMultiplayer));
  const seed = useSession((s) => s.seed);
  const gameMode = useSession(modeOf(isMultiplayer));
  return (
    <header className="app-header">
      {/* V1 — the left drawer opens from the LEFT edge of the header, the
          right one from the right: each button sits on the side its
          panel comes in from. */}
      <button
        type="button"
        className="mobile-panel-btn mobile-panel-btn-menu"
        data-tour="mobile-menu"
        onClick={() => setMobilePanel((v) => (v === 'menu' ? 'none' : 'menu'))}
        aria-expanded={mobilePanel === 'menu'}
        aria-label="Tools and settings"
      >
        <Icon icon={Menu} size="md" aria-hidden />
      </button>
      {/* The open phone drawer's own close button, at its top (CSS places
          it over the menu rail or the setup panel; hidden otherwise). The
          setup panel covers the header's buttons, and a scrim strip is
          not something anyone looks for. */}
      <button
        type="button"
        className="mobile-drawer-close"
        onClick={() => setMobilePanel('none')}
        aria-label="Close panel"
      >
        <Icon icon={X} size="md" aria-hidden />
      </button>
      <div className="app-brand">
        <NeonLogo />
        <h1>subutai</h1>
        {/* Stitch layout: the mock's LIVE strip replaces
            the plain tagline. Solo shows a short seed-derived game tag. */}
        <div className="live-strip">
          {/* V1 — the pill reports the real game state: LIVE while a
              game is running, READY before the first move, OVER after
              the result. */}
          {(() => {
            const mpLive = isMultiplayer && mpSync
              ? mpSync.matchState.status === 'active' && !mpSync.matchState.outcome
              : false;
            const phase: 'live' | 'ready' | 'over' = isMultiplayer
              ? (mpLive ? 'live' : 'over')
              : gameStatus !== 'active'
                ? 'over'
                : log.moves.length > 0
                  ? 'live'
                  : 'ready';
            return (
              <span className={`live-pill is-${phase}`}>
                <span className="live-dot" aria-hidden />
                {phase === 'live' ? 'LIVE' : phase === 'over' ? 'OVER' : 'READY'}
              </span>
            );
          })()}
          {(() => {
            // V1 — this line is the first thing to go when the header
            // runs out of room. It is context, not a control: which
            // opponent and which game id. Below 600px it moves into the
            // LIVE pill's own tooltip, where a hover or a long-press
            // still reaches it, and the header stops being three things
            // fighting over one row.
            // The seed-derived game tag means nothing to read, so it
            // lives in the tooltip only; Classic's goal there is the one
            // Help states (checkmate), not the 50-move survival milestone.
            const label =
              isMultiplayer && mpSync
                ? `vs ${mpSync.opponentDisplayName} · ${mpSync.matchState.code}`
                : 'vs AI';
            const gameTag = `Game #${Math.abs(seed).toString(36).toUpperCase().slice(-5) || '0'}`;
            const hint =
              !isMultiplayer && gameMode === 'classic' && opponentMode === 'ai'
                ? "Checkmate the AI's king to win"
                : undefined;
            const title = isMultiplayer && mpSync ? label : hint ? `${hint} · ${gameTag}` : gameTag;
            return (
              <span className="live-title" title={title} data-label={label}>
                {isMultiplayer && mpSync ? (
                  <>
                    vs <strong>{mpSync.opponentDisplayName}</strong> · {mpSync.matchState.code}
                  </>
                ) : (
                  label
                )}
              </span>
            );
          })()}
        </div>
      </div>
      <div className="mobile-panel-buttons">
        <button
          type="button"
          className="mobile-panel-btn"
          data-tour="mobile-setup"
          onClick={() => setMobilePanel((v) => (v === 'setup' ? 'none' : 'setup'))}
          aria-expanded={mobilePanel === 'setup'}
          aria-label="Game setup"
        >
          <Icon icon={SlidersHorizontal} size="md" aria-hidden />
        </button>
      </div>
      <div className="header-controls" data-tour="header">
        {MUSIC_UI && (
        <Tooltip text={showMusicDock ? 'Hide music dock' : 'Music + beat sync (beta)'} side="bottom">
          <button
            type="button"
            className={`header-action-btn${showMusicDock ? ' is-active' : ''}`}
            onClick={() => {
              setShowMusicDock((v) => !v);
              // On a phone the dock opens over the board: the menu closes.
              setMobilePanel('none');
            }}
            aria-label="Toggle music dock (beta)"
            aria-pressed={showMusicDock}
            data-tour="music"
          >
            <Icon icon={Disc3} size="md" aria-hidden />
            <span className="beta-corner" aria-hidden>β</span>
          </button>
        </Tooltip>
        )}
        {TWITCH_UI && (
          <>
        <Tooltip text={showTwitch ? 'Hide Twitch chat' : 'Twitch chat + predictions (beta)'} side="bottom">
          <button
            type="button"
            className={`header-action-btn${showTwitch ? ' is-active' : ''}`}
            onClick={() => setShowTwitch((v) => !v)}
            aria-label="Toggle Twitch chat (beta)"
            aria-pressed={showTwitch}
            data-tour="twitch"
          >
            <Icon icon={Cast} size="md" aria-hidden />
            <span className="beta-corner" aria-hidden>β</span>
          </button>
        </Tooltip>
        <span className="rail-sep" aria-hidden />
          </>
        )}
        {/* fix/v1.1.4 — on a phone these two sit in the left drawer, and
            their dialogs render under it (and its scrim): close it first,
            as Change name does. */}
        <Tooltip
          text={user && displayName ? 'Send feedback' : 'Sign in to send feedback'}
          side="bottom"
          disabled={!user || !displayName}
        >
          <button
            type="button"
            className="header-action-btn"
            onClick={() => {
              setMobilePanel('none');
              setShowFeedbackModal(true);
            }}
            disabled={!user || !displayName}
            aria-label="Send feedback"
          >
            <Icon icon={MessageSquare} size="md" aria-hidden />
          </button>
        </Tooltip>
        <Tooltip text="Rules & info" side="bottom">
          <button
            type="button"
            className="header-action-btn"
            onClick={() => {
              setMobilePanel('none');
              setShowHelp(true);
            }}
            aria-label="Rules & info"
          >
            <Icon icon={HelpCircle} size="md" aria-hidden />
          </button>
        </Tooltip>
        <span className="rail-sep rail-sep-tray" aria-hidden />
        <MusicToggle />
        <AudioToggle />
        <Effects3DToggle />
        <EffectsToggle />
        <ThemeToggle />
      </div>
      {/* V1 — the two things a player reaches for most often stay in the
          top bar on every viewport: the leaderboard and their own name.
          Everything else lives in the left rail (desktop) / header row
          (mobile). */}
      <div className="topbar-actions">
        <button
          type="button"
          className="topbar-btn"
          onClick={() =>
            guardLeave('Open leaderboard', false, () =>
              busy.navigate('Opening leaderboard', () => setView('leaderboard')),
            )
          }
          aria-label="Leaderboard"
          title="Leaderboard"
        >
          <Icon icon={Trophy} size="md" aria-hidden />
          <span className="topbar-btn-label">Leaderboard</span>
        </button>
        {/* fix/v1.1.4 — the name is back here from 721px, where the
            header has room; CSS hides it on a phone, where PlayerRow
            in the setup drawer carries it. */}
        {displayName && (
          <UserMenu
            displayName={displayName}
            onChangeName={() => setShowNameModal(true)}
          />
        )}
      </div>
    </header>
  );
}
