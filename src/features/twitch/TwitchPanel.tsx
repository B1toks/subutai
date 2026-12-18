import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Cast, ChevronRight, GripVertical, PanelRight, X } from 'lucide-react';
import { Icon } from '../../components/Icon';
import { twitchChat, type TwitchChatMessage, type TwitchChatStatus } from '../../integrations/twitch/chat';
import { twitchGame } from '../../integrations/twitch/game';
import {
  moveVoting,
  type GuessLevel,
  type ViewerScore,
  type VoteMode,
  type VoteRound,
} from '../../integrations/twitch/moveVoting';
import { PREDICTION_LOCK_MOVE } from '../../integrations/twitch/predictions';
import { loadEmoteMap, type EmoteMap } from '../../integrations/twitch/seventv';
import { dockLayout, DOCK_WIDTH } from '../../ui/dockLayout';
import { localData, LOCAL_KEYS } from '../../infra/localData';
// The panel's styles load with this chunk, not with the first load;
// TwitchDrawer.css (the phone drawer) after them, to override.
import './TwitchPanel.css';
import './TwitchDrawer.css';

const CHANNEL_KEY = LOCAL_KEYS.twitchChannel;
const POS_KEY = LOCAL_KEYS.twitchPos;
const MAX_MESSAGES = 60;
const LEADERBOARD_SIZE = 10;
/** Change / Disconnect: pills sized to their words (the mode pills share
 *  the row's width). Inline, so the first-load stylesheet stays as is. */
const SESSION_BTN: React.CSSProperties = { flex: '0 0 auto', padding: '5px 12px' };
/** Where the panel turns into the phone drawer (TwitchDrawer.css). */
const PHONE_QUERY = '(max-width: 720px)';
/** A swipe to the right this long (px), mostly sideways, tucks it away. */
const SWIPE_PX = 60;

interface TwitchPanelProps {
  onClose: () => void;
}

/** Message text with 7TV emote tokens swapped for <img> tags. */
function EmoteText({ text, emotes }: { text: string; emotes: EmoteMap | null }) {
  const parts = useMemo(() => {
    if (!emotes || emotes.size === 0) return [text];
    const out: (string | { name: string; url: string })[] = [];
    let buf: string[] = [];
    for (const word of text.split(' ')) {
      const url = emotes.get(word);
      if (url) {
        if (buf.length) out.push(buf.join(' ') + ' ');
        buf = [];
        out.push({ name: word, url });
        out.push(' ');
      } else {
        buf.push(word);
      }
    }
    if (buf.length) out.push(buf.join(' '));
    return out;
  }, [text, emotes]);

  return (
    <span className="twitch-msg-text">
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          p
        ) : (
          <img key={i} className="twitch-emote" src={p.url} alt={p.name} title={p.name} loading="lazy" />
        ),
      )}
    </span>
  );
}

/* M.13 — memoised chat row. The feed re-renders every 300ms flush; on a
 * busy channel that's 60 emote-laden rows re-rendering several times a
 * second, which saturated the main thread and froze the panel (so the
 * scoring "stopped"). memo() means only the NEW rows in a batch render —
 * existing message objects keep their reference, so React skips them. */
const TwitchMessageRow = memo(function TwitchMessageRow({
  msg,
  emotes,
}: {
  msg: TwitchChatMessage;
  emotes: EmoteMap | null;
}) {
  return (
    <div className="twitch-msg">
      <span className="twitch-msg-nick" style={msg.color ? { color: msg.color } : undefined}>
        {msg.displayName}
      </span>
      <EmoteText text={msg.text} emotes={emotes} />
    </div>
  );
});

/**
 * T3/T4/T5 — Twitch overlay: live chat (with 7TV emotes), per-move
 * vote rounds (predict / chat-plays-the-AI), result calls, and a
 * match leaderboard. Freely draggable by the header — the first brick
 * of the stream-layout constructor.
 */
/** Chat, its result calls and votes. What chat does in the game (the calls,
 *  the leaderboard, a new game clearing them) is twitchGame's, which
 *  follows the session; the panel shows it. */
export function TwitchPanel({ onClose }: TwitchPanelProps) {
  const [channelInput, setChannelInput] = useState(() => {
    try {
      return localData.get(CHANNEL_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [status, setStatus] = useState<TwitchChatStatus>(twitchChat.getStatus());
  const [statusDetail, setStatusDetail] = useState<string>('');
  const [messages, setMessages] = useState<TwitchChatMessage[]>([]);
  const [counts, setCounts] = useState(() => twitchGame.counts());
  const [voteMode, setVoteMode] = useState<VoteMode>(() => moveVoting.getMode());
  const [round, setRound] = useState<VoteRound | null>(() => moveVoting.getRound());
  const [roundNow, setRoundNow] = useState(() => Date.now());
  const [scores, setScores] = useState<ViewerScore[]>(() => moveVoting.getScores());
  // Shown once the game has ended, until the next one.
  const [showLeaderboard, setShowLeaderboard] = useState(() => twitchGame.getResult() !== null);
  // T1 — the result calls close after move PREDICTION_LOCK_MOVE.
  const [callsLocked, setCallsLocked] = useState(() => twitchGame.isLocked());
  const [emotes, setEmotes] = useState<EmoteMap | null>(null);
  // M.13 — dock to the RIGHT edge (Spotify left, chat right stream layout).
  const [dockedRight, setDockedRight] = useState(() => {
    try { return localData.get(LOCAL_KEYS.twitchDocked) === '1'; } catch { return false; }
  });
  const feedRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // ── phone: a drawer from the right edge ──
  // Open, it takes the side of the screen; tucked away (the chevron, a
  // tap on the scrim, or a swipe to the right), only a small button stays
  // at the bottom right, and the chat, its votes and calls go on. The
  // panel stays mounted either way: closing (X) is what leaves the chat.
  const [isPhone, setIsPhone] = useState(() => window.matchMedia(PHONE_QUERY).matches);
  const [tucked, setTucked] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const sync = () => setIsPhone(mq.matches);
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const drawerTucked = isPhone && tucked;
  // The header's Twitch button (in the phone's tools drawer) opens a
  // tucked drawer instead of closing the panel: caught here, in the
  // capture phase, before the header's own handler, so the app shell
  // (first load) needs no new state for it.
  useEffect(() => {
    if (!drawerTucked) return;
    const onClick = (e: MouseEvent) => {
      const btn = (e.target as Element | null)?.closest?.('[data-tour="twitch"]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      setTucked(false);
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, [drawerTucked]);
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const onSwipeStart = (e: React.PointerEvent) => {
    swipeRef.current = isPhone && e.pointerType !== 'mouse' ? { x: e.clientX, y: e.clientY } : null;
  };
  const onSwipeEnd = (e: React.PointerEvent) => {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (dx > SWIPE_PX && Math.abs(dx) > 2 * Math.abs(dy)) setTucked(true);
  };

  // R3 — reserve a right column in the app layout while docked on desktop
  // so the board and shell slide clear of the stream panel. Mobile
  // (full-width bottom) reserves nothing. Cleanup zeroes on unmount/float.
  useEffect(() => {
    const reserve = () =>
      dockLayout.setRight(dockedRight && window.innerWidth > 720 ? DOCK_WIDTH : 0);
    reserve();
    window.addEventListener('resize', reserve);
    return () => {
      window.removeEventListener('resize', reserve);
      dockLayout.setRight(0);
    };
  }, [dockedRight]);

  // ── chat plumbing (buffered: big channels push 50+ msg/s) ──
  const pendingRef = useRef<TwitchChatMessage[]>([]);
  useEffect(() => {
    const offMsg = twitchChat.onMessage((msg) => {
      pendingRef.current.push(msg);
      if (pendingRef.current.length > MAX_MESSAGES) {
        pendingRef.current = pendingRef.current.slice(-MAX_MESSAGES);
      }
    });
    const offStatus = twitchChat.onStatus((s, detail) => {
      setStatus(s);
      setStatusDetail(detail ?? '');
    });
    // T2 — a moderator's action reaches the overlay too: a ban or a
    // timeout takes the viewer's messages away, a deleted message goes,
    // a cleared chat empties the feed.
    const offModeration = twitchChat.onModeration((e) => {
      const keep =
        e.kind === 'clearAll'
          ? () => false
          : e.kind === 'clearUser'
            ? (m: TwitchChatMessage) => m.nick !== e.nick
            : (m: TwitchChatMessage) => m.id !== e.id;
      pendingRef.current = pendingRef.current.filter(keep);
      setMessages((cur) => {
        const next = cur.filter(keep);
        return next.length === cur.length ? cur : next;
      });
    });
    const flush = setInterval(() => {
      if (pendingRef.current.length === 0) return;
      const batch = pendingRef.current;
      pendingRef.current = [];
      setMessages((cur) => {
        const next = [...cur, ...batch];
        return next.length > MAX_MESSAGES ? next.slice(next.length - MAX_MESSAGES) : next;
      });
      setCounts(twitchGame.counts());
    }, 300);
    return () => {
      offMsg();
      offStatus();
      offModeration();
      clearInterval(flush);
    };
  }, []);

  // ── vote rounds + scores ──
  useEffect(() => {
    const offRound = moveVoting.onRound(setRound);
    const offScores = moveVoting.onScores(setScores);
    return () => {
      offRound();
      offScores();
    };
  }, []);

  // Countdown tick while a round is open.
  useEffect(() => {
    if (!round || round.revealIdx !== null) return;
    const id = setInterval(() => setRoundNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [round]);

  // New game: the calls and the leaderboard are cleared (twitchGame), chat
  // history stays. Game ended: the result calls are scored, the board shown.
  useEffect(
    () =>
      twitchGame.onChange(() => {
        setCounts(twitchGame.counts());
        setCallsLocked(twitchGame.isLocked());
        setShowLeaderboard(twitchGame.getResult() !== null);
      }),
    [],
  );

  // 7TV emotes for the connected channel.
  useEffect(() => {
    if (status !== 'connected') return;
    const ch = twitchChat.getChannel();
    if (!ch) return;
    let cancelled = false;
    void loadEmoteMap(ch).then((map) => {
      if (!cancelled) setEmotes(map);
    });
    return () => {
      cancelled = true;
    };
  }, [status]);

  // Stick to the newest message.
  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  // ── free drag (desktop) — header is the handle ──
  const [pos, setPos] = useState<{ x: number; y: number } | null>(() => {
    try {
      const raw = localData.get(POS_KEY);
      return raw ? (JSON.parse(raw) as { x: number; y: number }) : null;
    } catch {
      return null;
    }
  });
  const panelRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const lastPosRef = useRef<{ x: number; y: number } | null>(null);

  const onDragStart = useCallback((e: React.PointerEvent) => {
    if (window.innerWidth <= 720) return; // bottom sheet on mobile
    const panel = panelRef.current;
    if (!panel) return;
    const r = panel.getBoundingClientRect();
    dragRef.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    try {
      (e.target as Element).setPointerCapture?.(e.pointerId);
    } catch { /* synthetic/stale pointer — capture is best-effort */ }

    const move = (ev: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const w = panel.offsetWidth;
      // Keep at least the header on screen — a fully off-screen panel
      // is unrecoverable without the double-click reset.
      const x = Math.max(0, Math.min(ev.clientX - d.dx, window.innerWidth - w));
      const y = Math.max(0, Math.min(ev.clientY - d.dy, window.innerHeight - 48));
      lastPosRef.current = { x, y };
      setPos({ x, y });
    };
    const up = () => {
      dragRef.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (lastPosRef.current) {
        try {
          localData.set(POS_KEY, JSON.stringify(lastPosRef.current));
        } catch { /* private mode */ }
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, []);

  function resetPos() {
    setPos(null);
    try {
      localData.remove(POS_KEY);
    } catch { /* private mode */ }
  }

  function connect() {
    const ch = channelInput.trim();
    if (!ch) return;
    try {
      localData.set(CHANNEL_KEY, ch);
    } catch { /* private mode */ }
    pendingRef.current = [];
    setMessages([]);
    setEmotes(null);
    twitchChat.connect(ch);
  }

  // T3 — leave the channel. The feed stays until the next connect; an open
  // vote round ends (moveVoting), the bot plays its own move.
  function disconnect() {
    twitchChat.disconnect();
  }

  // T3 — another channel: leave this one, then type the new name.
  const focusInputRef = useRef(false);
  function changeChannel() {
    focusInputRef.current = true;
    twitchChat.disconnect();
  }
  useEffect(() => {
    const el = inputRef.current;
    if (!focusInputRef.current || !el) return;
    focusInputRef.current = false;
    el.focus();
    el.select();
  }, [status]);

  function pickMode(m: VoteMode) {
    moveVoting.setMode(m);
    setVoteMode(m);
  }

  // R10 — guess difficulty (exact move +2 / piece type +1); takes effect
  // on the next round.
  const [guessLevel, setGuessLevelState] = useState<GuessLevel>(() =>
    moveVoting.getGuessLevel(),
  );
  function pickGuessLevel(l: GuessLevel) {
    moveVoting.setGuessLevel(l);
    setGuessLevelState(l);
  }

  const connected = status === 'connected';
  // Joined, or briefly lost and coming back: the panel keeps the chat.
  const joined = connected || status === 'reconnecting';
  const channel = twitchChat.getChannel();
  const secondsLeft = round && round.revealIdx === null
    ? Math.max(0, Math.ceil((round.endsAt - roundNow) / 1000))
    : 0;

  const panelStyle: React.CSSProperties | undefined = dockedRight
    ? undefined
    : pos && window.innerWidth > 720
      ? { left: pos.x, top: pos.y, right: 'auto', bottom: 'auto' }
      : undefined;

  // Portal to <body>: ancestors inside the app shell carry transforms
  // (3D tilt, eval-gradient layers), which turn position:fixed into
  // "fixed relative to the transformed box" and break both the default
  // placement and drag math.
  return createPortal(
    <>
    {isPhone && !tucked && (
      <button
        type="button"
        className="twitch-drawer-scrim"
        onClick={() => setTucked(true)}
        aria-hidden
        tabIndex={-1}
      />
    )}
    {drawerTucked && (
      <button
        type="button"
        className="twitch-drawer-fab"
        onClick={() => setTucked(false)}
        aria-label={secondsLeft > 0 ? `Show Twitch chat, vote ends in ${secondsLeft} s` : 'Show Twitch chat'}
      >
        <Icon icon={Cast} size="md" aria-hidden />
        {secondsLeft > 0 ? (
          <span className="twitch-drawer-fab-badge" aria-hidden>{secondsLeft}</span>
        ) : joined ? (
          <span className={`twitch-drawer-fab-dot${connected ? '' : ' is-waiting'}`} aria-hidden />
        ) : null}
      </button>
    )}
    <aside
      className={`twitch-panel${dockedRight ? ' is-docked-right' : ''}${drawerTucked ? ' is-tucked' : ''}`}
      ref={panelRef}
      style={panelStyle}
      aria-label="Twitch chat"
      aria-hidden={drawerTucked || undefined}
      inert={drawerTucked}
      onPointerDown={onSwipeStart}
      onPointerUp={onSwipeEnd}
      onPointerCancel={() => { swipeRef.current = null; }}
    >
      <div
        className="twitch-panel-header twitch-drag-handle"
        onPointerDown={onDragStart}
        onDoubleClick={resetPos}
        title={isPhone ? undefined : 'Drag to move · double-click to reset position'}
      >
        <span className="twitch-panel-title">
          {!isPhone && <Icon icon={GripVertical} size="sm" aria-hidden />}
          <Icon icon={Cast} size="md" aria-hidden /> Twitch
        </span>
        <span className="twitch-header-actions">
          {isPhone && (
            <button
              type="button"
              className="twitch-close-btn"
              onClick={() => setTucked(true)}
              aria-label="Tuck the Twitch chat away"
              title="Tuck away (the chat stays on)"
            >
              <Icon icon={ChevronRight} size="sm" aria-hidden />
            </button>
          )}
          <button
            type="button"
            className={`twitch-close-btn twitch-dock-btn${dockedRight ? ' is-on' : ''}`}
            onClick={() => {
              setDockedRight((v) => {
                const next = !v;
                try { localData.set(LOCAL_KEYS.twitchDocked, next ? '1' : '0'); } catch { /* private */ }
                return next;
              });
            }}
            aria-label={dockedRight ? 'Float Twitch panel' : 'Dock to right edge'}
            title={dockedRight ? 'Float (free position)' : 'Dock to the right side'}
          >
            <Icon icon={PanelRight} size="sm" aria-hidden />
          </button>
          <button type="button" className="twitch-close-btn" onClick={onClose} aria-label="Close Twitch panel">
            <Icon icon={X} size="sm" aria-hidden />
          </button>
        </span>
      </div>

      {!joined && (
        <div className="twitch-connect-row">
          <input
            ref={inputRef}
            type="text"
            className="twitch-channel-input"
            placeholder="channel name"
            aria-label="Twitch channel name"
            value={channelInput}
            onChange={(e) => setChannelInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') connect();
            }}
          />
          <button
            type="button"
            className="twitch-connect-btn"
            onClick={connect}
            disabled={status === 'connecting' || !channelInput.trim()}
          >
            {status === 'connecting' ? 'Connecting…' : 'Connect'}
          </button>
          {status === 'connecting' && (
            <button type="button" className="twitch-mode-pill" style={SESSION_BTN} onClick={disconnect}>
              Cancel
            </button>
          )}
        </div>
      )}
      {status === 'error' && (
        <div className="twitch-status twitch-status-error" role="alert">{statusDetail || 'Connection error'}</div>
      )}

      {joined && (
        <>
          {/* T3 — the channel, whether it is live, and the way out */}
          <div className="twitch-mode-row" aria-label="Twitch channel">
            <span className="twitch-channel-name" role="status" style={{ flex: 1, minWidth: 0, alignSelf: 'center', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              #{channel}
              {status === 'reconnecting' && ' · reconnecting…'}
            </span>
            <button type="button" className="twitch-mode-pill" style={SESSION_BTN} onClick={changeChannel} aria-label="Change channel" title="Leave this channel and type another">
              Change
            </button>
            <button type="button" className="twitch-mode-pill" style={SESSION_BTN} onClick={disconnect} title="Leave the channel">
              Disconnect
            </button>
          </div>
          {/* T4 — move-vote mode selector */}
          <div className="twitch-mode-row" role="radiogroup" aria-label="Move voting mode">
            {(['off', 'predict', 'chat', 'chatvsbot', 'guess'] as VoteMode[]).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={voteMode === m}
                className={`twitch-mode-pill${voteMode === m ? ' is-active' : ''}`}
                onClick={() => pickMode(m)}
              >
                {m === 'off'
                  ? 'Off'
                  : m === 'predict'
                    ? 'Predict'
                    : m === 'chat'
                      ? 'Vs streamer'
                      : m === 'chatvsbot'
                        ? 'Vs bot'
                        : 'Guess'}
              </button>
            ))}
          </div>

          {/* R10 — guess difficulty selector (next round picks it up) */}
          {voteMode === 'guess' && (
            <div className="twitch-mode-row twitch-level-row" role="radiogroup" aria-label="Guess difficulty">
              {(['move', 'piece'] as GuessLevel[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  role="radio"
                  aria-checked={guessLevel === l}
                  className={`twitch-mode-pill${guessLevel === l ? ' is-active' : ''}`}
                  onClick={() => pickGuessLevel(l)}
                  title={
                    l === 'move'
                      ? 'Chat names the exact move (+2 points)'
                      : 'Chat names just the piece type (+1 point)'
                  }
                >
                  {l === 'move' ? 'Exact move +2' : 'Piece +1'}
                </button>
              ))}
            </div>
          )}

          {/* T4 — live vote round */}
          {round && (
            <div className={`twitch-round${round.revealIdx !== null ? ' is-revealed' : ''}`}>
              <div className="twitch-round-title">
                {round.revealIdx !== null
                  ? round.mode === 'predict'
                    ? 'The engine played:'
                    : round.mode === 'guess'
                      ? 'The streamer played:'
                      : 'Chat picked:'
                  : round.mode === 'predict'
                    ? `Which move will the AI play? · ${secondsLeft}s`
                    : round.mode === 'chatvsbot'
                      ? `Chat, type your move! (e4, Nf3, O-O, rotate) · ${secondsLeft}s`
                      : round.mode === 'guess'
                        ? round.guessKind === 'piece'
                          ? 'Guess which piece the streamer moves! (pawn, knight, rotate…)'
                          : 'Guess the streamer’s move! (e4, Nf3, O-O, rotate)'
                        : `Chat, pick the AI's move! · ${secondsLeft}s`}
              </div>
              {round.freeform ? (
                round.candidates.length === 0 ? (
                  <div className="twitch-round-option twitch-round-empty">
                    <span className="twitch-round-san">waiting for moves…</span>
                  </div>
                ) : (
                  // T6 — freeform slate: show the top proposals by votes.
                  round.candidates
                    .map((c, i) => ({ c, i }))
                    .sort((a, b) => round.counts[b.i] - round.counts[a.i])
                    .slice(0, 6)
                    .map(({ c, i }) => (
                      <div
                        key={c.san}
                        className={`twitch-round-option${round.revealIdx === i ? ' is-winner' : ''}`}
                      >
                        <span className="twitch-round-san">{c.san}</span>
                        <span className="twitch-round-count">{round.counts[i]}</span>
                      </div>
                    ))
                )
              ) : (
                round.candidates.map((c, i) => (
                  <div
                    key={i}
                    className={`twitch-round-option${round.revealIdx === i ? ' is-winner' : ''}`}
                  >
                    <span className="twitch-round-cmd">!{i + 1}</span>
                    <span className="twitch-round-san">{c.san}</span>
                    <span className="twitch-round-count">{round.counts[i]}</span>
                  </div>
                ))
              )}
            </div>
          )}

          {/* leaderboard at match end */}
          {showLeaderboard && scores.length > 0 && (
            <div className="twitch-leaderboard" role="status">
              <div className="twitch-leaderboard-title">🏆 Chat leaderboard</div>
              {scores.slice(0, LEADERBOARD_SIZE).map((s, i) => (
                <div key={s.nick} className="twitch-leaderboard-row">
                  <span className="twitch-lb-rank">{i + 1}.</span>
                  <span
                    className="twitch-winner-nick"
                    style={s.color ? { color: s.color } : undefined}
                  >
                    {s.displayName}
                  </span>
                  <span className="twitch-lb-points">{s.points}</span>
                </div>
              ))}
            </div>
          )}

          <div className="twitch-predict-bar" aria-label="Result calls">
            <span className="twitch-predict-hint">
              {callsLocked
                ? `Result calls closed at move ${PREDICTION_LOCK_MOVE}`
                : `Result: !white !black !draw (+3, until move ${PREDICTION_LOCK_MOVE})`}
              {voteMode === 'chatvsbot' ? ' · Moves: e4 / Nf3 / O-O (+1)' : ' · Moves: !1–!4 (+1)'}
            </span>
            <span className="twitch-predict-counts">
              <span className="predict-chip predict-white">♙ {counts.white}</span>
              <span className="predict-chip predict-black">♟ {counts.black}</span>
              <span className="predict-chip predict-draw">½ {counts.draw}</span>
            </span>
          </div>

          <div className="twitch-feed" ref={feedRef}>
            {messages.length === 0 ? (
              <div className="twitch-feed-empty">Waiting for chat…</div>
            ) : (
              messages.map((m) => <TwitchMessageRow key={m.id} msg={m} emotes={emotes} />)
            )}
          </div>
        </>
      )}
    </aside>
    </>,
    document.body,
  );
}
