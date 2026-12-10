import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStartingPosition } from '../../engine';
import { createStore } from '../../session/store';
import { createSession, step } from '../../session/step';
import type { Action, SessionEvent, SessionState } from '../../session/types';
import { CHAT_BOTS, countsAsVoter } from './bots';
import { channelName, JOIN_TIMEOUT_MS, twitchChat, type TwitchChatMessage, type TwitchModeration } from './chat';
import { twitchGame, type TwitchGameChange } from './game';
import { moveVoting } from './moveVoting';
import { PREDICTION_LOCK_PLIES } from './predictions';
import recorded from './__fixtures__/recorded-chat.irc?raw';

// A recorded Twitch chat (__fixtures__/recorded-chat.irc, raw IRC lines)
// played through the real client, parser, votes and calls, with a fake
// socket in place of the network: what the panel and the scores end up
// with is checked against what the lines say.

/** The fixture's "@section name" blocks, comments and blank lines dropped. */
function sections(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let cur: string[] | null = null;
  for (const line of recorded.split(/\r?\n/)) {
    if (line.startsWith('@section ')) out.set(line.slice(9).trim(), (cur = []));
    else if (line && !line.startsWith('#') && cur) cur.push(line);
  }
  return out;
}

/** A WebSocket that never touches the network. */
class FakeSocket {
  static all: FakeSocket[] = [];
  sent: string[] = [];
  closed = false;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.(new Event('open'));
  }
  /** One frame, as Twitch batches lines: CRLF-separated. */
  receive(lines: string[]) {
    this.onmessage?.({ data: `${lines.join('\r\n')}\r\n` } as MessageEvent);
  }
  /** The network lost it: closed, and the client hears the close. */
  drop() {
    this.closed = true;
    this.onclose?.({} as CloseEvent);
  }
  static last(): FakeSocket {
    return FakeSocket.all[FakeSocket.all.length - 1];
  }
}

const live = () => FakeSocket.all.filter((s) => !s.closed && s.onmessage);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.all = [];
});

afterEach(() => {
  twitchChat.disconnect();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('a recorded chat session', () => {
  it('joins, counts calls and votes, follows moderators, reconnects, locks the calls', async () => {
    const fx = sections();
    const shown: TwitchChatMessage[] = [];
    const moderation: TwitchModeration[] = [];
    const statuses: string[] = [];
    twitchChat.onMessage((m) => shown.push(m));
    twitchChat.onModeration((e) => moderation.push(e));
    twitchChat.onStatus((s) => statuses.push(s));

    const store = createStore<SessionState, Action, SessionEvent>(
      createSession({ initial: createStartingPosition(7), seed: 7, now: 0 }),
      step,
    );
    const changes: TwitchGameChange[] = [];
    twitchGame.onChange((what) => changes.push(what));
    twitchGame.follow(store);

    // --- join: both capabilities, anonymous, 'connected' only on 366 ---
    twitchChat.connect('https://www.twitch.tv/RotorStreamer');
    const ws = FakeSocket.last();
    expect(ws.url).toBe('wss://irc-ws.chat.twitch.tv:443');
    expect(twitchChat.getStatus()).toBe('connecting');
    ws.open();
    expect(ws.sent[0]).toBe('CAP REQ :twitch.tv/tags twitch.tv/commands');
    expect(ws.sent[1]).toMatch(/^NICK justinfan\d+$/);
    expect(ws.sent[2]).toBe('JOIN #rotorstreamer');
    const join = fx.get('join')!;
    ws.receive(join.slice(0, join.findIndex((l) => l.includes(' 366 '))));
    expect(twitchChat.getStatus()).toBe('connecting');
    ws.receive(join.slice(join.findIndex((l) => l.includes(' 366 '))));
    expect(twitchChat.getStatus()).toBe('connected');
    expect(ws.sent).toContain('PONG :tmi.twitch.tv');
    // The join timer is gone: 10 s later it is still connected.
    vi.advanceTimersByTime(JOIN_TIMEOUT_MS * 2);
    expect(twitchChat.getStatus()).toBe('connected');

    // --- result calls ---
    ws.receive(fx.get('calls')!);
    expect(twitchGame.counts()).toEqual({ white: 2, black: 1, draw: 1 }); // bob, dee | ann | cy
    // Shown once each (the duplicate is dropped), bots and the streamer too.
    const ids = shown.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(shown.map((m) => m.nick)).toEqual([
      'ann_plays', 'ann_plays', 'bobtherook', 'cy', 'dee', 'nightbot', 'streamelements',
      'rotorstreamer', 'eve', 'eve', 'mallory', 'frank', 'gus',
    ]);
    expect(shown.filter((m) => !m.voter).map((m) => m.nick)).toEqual(['nightbot', 'streamelements', 'rotorstreamer']);
    expect(shown.find((m) => m.nick === 'dee')!.text).toBe('!white'); // /me unwrapped
    const mallory = shown.find((m) => m.nick === 'mallory')!;
    expect(mallory.color).toBe('');
    expect(mallory.displayName.length).toBeLessThanOrEqual(40);
    expect(shown.find((m) => m.nick === 'cy')!.color).toBe('');
    expect(moderation).toEqual([
      { kind: 'clearMsg', id: 'c0000001-0000-4000-8000-000000000012', nick: 'frank' },
      { kind: 'clearUser', nick: 'gus', ban: false },
    ]);

    // --- a Predict round: the engine's move and three decoys as !1..!4 ---
    moveVoting.setMode('predict');
    const s0 = store.getState();
    const chosen = s0.legal.find((m) => m.from && m.to)!;
    const played = moveVoting.gate(s0.board, [...s0.legal], chosen);
    const round = moveVoting.getRound()!;
    expect(round.candidates).toHaveLength(4);
    ws.receive(fx.get('round')!);
    // ann + bob (changed to !1), hal; cy; dee's deleted, ivy's banned, bots ignored.
    expect(moveVoting.getRound()!.counts).toEqual([2, 1, 1, 0]);
    await vi.advanceTimersByTimeAsync(15_000);
    const move = await played;
    const revealed = moveVoting.getRound()!;
    expect(move).toBe(revealed.candidates[revealed.revealIdx!].move);
    expect(move).toBe(chosen);
    const votedFor: Record<string, number> = { ann_plays: 0, bobtherook: 0, hal: 1, cy: 2 };
    const roundPoints = (nick: string) => (votedFor[nick] === revealed.revealIdx ? 1 : 0);
    for (const nick of Object.keys(votedFor)) {
      const got = moveVoting.getScores().find((s) => s.nick === nick)?.points ?? 0;
      expect(got, nick).toBe(roundPoints(nick));
    }
    expect(moveVoting.getScores().map((s) => s.nick)).not.toContain('ivy');
    moveVoting.setMode('off');
    vi.advanceTimersByTime(5_000); // the reveal banner clears

    // --- RECONNECT: a new socket, the same channel, no duplicate lines ---
    const before = shown.length;
    ws.receive(fx.get('reconnect')!);
    expect(twitchChat.getStatus()).toBe('reconnecting');
    expect(ws.closed).toBe(true);
    vi.advanceTimersByTime(1_000);
    const ws2 = FakeSocket.last();
    expect(ws2).not.toBe(ws);
    ws2.open();
    expect(ws2.sent).toContain('JOIN #rotorstreamer');
    ws2.receive(fx.get('rejoin')!);
    expect(twitchChat.getStatus()).toBe('connected');
    expect(shown.length).toBe(before); // eve's line came twice: shown once
    expect(live()).toEqual([ws2]);

    // --- after move 10 the calls are locked ---
    for (let i = 0; i < 100 && store.getState().log.moves.length < PREDICTION_LOCK_PLIES; i++) {
      const s = store.getState();
      // Quiet moves, a different one each ply: no capture ends it early,
      // and no piece shuffles back and forth into a repetition.
      const quiet = s.legal.filter((x) => x.kind === 'normal' && !s.board.pieces[x.to!]);
      const m = quiet[(i * 7) % quiet.length] ?? s.legal[0];
      store.dispatch({ type: 'move', move: m, actor: 'human', now: 1 });
    }
    expect(store.getState().phase.tag).not.toBe('ended');
    expect(changes).toContain('locked');
    ws2.receive(fx.get('late')!);
    expect(twitchGame.counts()).toEqual({ white: 2, black: 1, draw: 1 }); // eve and dee refused

    // --- a ban takes the call and the leaderboard entry ---
    ws2.receive(fx.get('ban')!);
    expect(twitchGame.counts()).toEqual({ white: 2, black: 1, draw: 0 });
    expect(moveVoting.getScores().map((s) => s.nick)).not.toContain('cy');

    // --- the whole chat cleared: an event for the overlay, calls stay ---
    ws2.receive(fx.get('clearall')!);
    expect(moderation[moderation.length - 1]).toEqual({ kind: 'clearAll' });
    expect(twitchGame.counts()).toEqual({ white: 2, black: 1, draw: 0 });

    // --- the game ends: black wins, only ann called it ---
    store.dispatch({ type: 'resign', side: 'white' });
    expect(changes[changes.length - 1]).toBe('ended');
    const ann = moveVoting.getScores().find((s) => s.nick === 'ann_plays')!;
    expect(ann.points).toBe(3 + roundPoints('ann_plays'));
    expect(moveVoting.getScores().find((s) => s.nick === 'dee')).toBeUndefined();

    // --- Disconnect: idle, no socket left, nothing reconnects ---
    twitchChat.disconnect();
    expect(twitchChat.getStatus()).toBe('idle');
    vi.advanceTimersByTime(60_000);
    expect(live()).toEqual([]);
    expect(statuses.filter((s) => s === 'error')).toEqual([]);
  });
});

describe('connecting', () => {
  it('a channel Twitch never confirms is an error after the timeout, naming the channel', () => {
    twitchChat.connect('nosuchchannel');
    FakeSocket.last().open();
    vi.advanceTimersByTime(JOIN_TIMEOUT_MS - 1);
    expect(twitchChat.getStatus()).toBe('connecting');
    let detail = '';
    const off = twitchChat.onStatus((_, d) => (detail = d ?? ''));
    vi.advanceTimersByTime(1);
    off();
    expect(twitchChat.getStatus()).toBe('error');
    expect(detail).toMatch(/#nosuchchannel.*may not exist/);
    expect(live()).toEqual([]);
  });

  it('no socket in time, or one that closes before the JOIN, is a network error', () => {
    let detail = '';
    const off = twitchChat.onStatus((_, d) => (detail = d ?? ''));
    twitchChat.connect('somechannel');
    vi.advanceTimersByTime(JOIN_TIMEOUT_MS);
    expect(twitchChat.getStatus()).toBe('error');
    expect(detail).toMatch(/network/);
    twitchChat.connect('somechannel');
    FakeSocket.last().drop();
    expect(twitchChat.getStatus()).toBe('error');
    expect(detail).toMatch(/network/);
    // A failed first connect does not loop.
    const n = FakeSocket.all.length;
    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.all.length).toBe(n);
    off();
  });

  it('a suspended or missing channel answered with a NOTICE fails at once', () => {
    twitchChat.connect('gonechannel');
    const ws = FakeSocket.last();
    ws.open();
    ws.receive([
      '@msg-id=msg_channel_suspended :tmi.twitch.tv NOTICE #gonechannel :This channel does not exist or has been suspended.',
    ]);
    expect(twitchChat.getStatus()).toBe('error');
    expect(ws.closed).toBe(true);
  });

  it('a name that cannot be a channel never reaches the socket', () => {
    twitchChat.connect('foo\r\nPRIVMSG #bar :hi');
    expect(twitchChat.getStatus()).toBe('error');
    twitchChat.connect('two words');
    expect(twitchChat.getStatus()).toBe('error');
    expect(FakeSocket.all).toEqual([]);
  });

  it('a lost socket after the JOIN reconnects with backoff until it is back', () => {
    twitchChat.connect('#steady');
    let ws = FakeSocket.last();
    ws.open();
    ws.receive([':x.tmi.twitch.tv 366 justinfan1 #steady :End of /NAMES list']);
    ws.drop();
    expect(twitchChat.getStatus()).toBe('reconnecting');
    // 1 s, then 2 s, then 4 s (each with up to 0.5 s of jitter).
    for (const wait of [1_500, 2_500, 4_500]) {
      const n = FakeSocket.all.length;
      vi.advanceTimersByTime(wait);
      expect(FakeSocket.all.length).toBe(n + 1);
      FakeSocket.last().drop();
      expect(twitchChat.getStatus()).toBe('reconnecting');
    }
    vi.advanceTimersByTime(8_500);
    ws = FakeSocket.last();
    ws.open();
    ws.receive([':x.tmi.twitch.tv 366 justinfan1 #steady :End of /NAMES list']);
    expect(twitchChat.getStatus()).toBe('connected');
    expect(live()).toEqual([ws]);
  });

  it('switching channel leaves exactly one socket, and the old one cannot come back', () => {
    twitchChat.connect('first');
    const a = FakeSocket.last();
    a.open();
    a.receive([':x.tmi.twitch.tv 366 justinfan1 #first :End of /NAMES list']);
    twitchChat.connect('second');
    const b = FakeSocket.last();
    expect(a.closed).toBe(true);
    a.drop(); // the old socket's close arrives late
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toEqual([a, b]);
    expect(twitchChat.getChannel()).toBe('second');
  });
});

describe('after the review', () => {
  const joinLine = (ch: string) => `:x.tmi.twitch.tv 366 justinfan1 #${ch} :End of /NAMES list`;

  it('channel links: the channel, not the route name', () => {
    expect(channelName('https://www.twitch.tv/popout/MyChannel/chat?popout=')).toBe('mychannel');
    expect(channelName('twitch.tv/moderator/mychannel')).toBe('mychannel');
    expect(channelName('https://www.twitch.tv/embed/mychannel/chat?parent=x')).toBe('mychannel');
    expect(channelName('https://twitch.tv/mychannel?tt_medium=x')).toBe('mychannel');
    expect(channelName('#MyChannel')).toBe('mychannel');
    expect(channelName('twitch.tv/')).toBeNull();
  });

  it('a channel suspended while reconnecting stops with an error instead of retrying forever', () => {
    twitchChat.connect('soon_gone');
    let ws = FakeSocket.last();
    ws.open();
    ws.receive([joinLine('soon_gone')]);
    ws.drop();
    vi.advanceTimersByTime(1_500);
    ws = FakeSocket.last();
    ws.open();
    ws.receive(['@msg-id=msg_channel_suspended :tmi.twitch.tv NOTICE #soon_gone :This channel does not exist or has been suspended.']);
    expect(twitchChat.getStatus()).toBe('error');
    const n = FakeSocket.all.length;
    vi.advanceTimersByTime(120_000);
    expect(FakeSocket.all.length).toBe(n);
  });

  it('RECONNECT before the JOIN: a new socket a second later, and the first-connect deadline still holds', () => {
    twitchChat.connect('busy');
    FakeSocket.last().open();
    vi.advanceTimersByTime(4_000);
    FakeSocket.last().receive([':tmi.twitch.tv RECONNECT']);
    expect(FakeSocket.all.length).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(FakeSocket.all.length).toBe(2);
    FakeSocket.last().open();
    FakeSocket.last().receive([':tmi.twitch.tv RECONNECT']);
    vi.advanceTimersByTime(5_000); // 10 s since connect()
    expect(twitchChat.getStatus()).toBe('error');
    expect(live()).toEqual([]);
  });

  it('Disconnect during a vote round lets the bot move at once', async () => {
    const store = createStore<SessionState, Action, SessionEvent>(
      createSession({ initial: createStartingPosition(3), seed: 3, now: 0 }),
      step,
    );
    twitchChat.connect('quick');
    FakeSocket.last().open();
    FakeSocket.last().receive([joinLine('quick')]);
    moveVoting.setMode('chat');
    const s = store.getState();
    const chosen = s.legal.find((m) => m.from && m.to)!;
    let done = false;
    const played = moveVoting.gate(s.board, [...s.legal], chosen).then((m) => ((done = true), m));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(moveVoting.getRound()).not.toBeNull();
    twitchChat.disconnect();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(await played).toBe(chosen);
    expect(moveVoting.getRound()).toBeNull();
    moveVoting.setMode('off');
  });
});

describe('the bot list', () => {
  it('bots and the channel itself never vote; everyone else does', () => {
    for (const bot of CHAT_BOTS) expect(countsAsVoter(bot, 'somechannel')).toBe(false);
    expect(countsAsVoter('somechannel', 'somechannel')).toBe(false);
    expect(countsAsVoter('viewer', 'somechannel')).toBe(true);
    expect(CHAT_BOTS).toEqual(expect.arrayContaining(['nightbot', 'streamelements', 'streamlabs', 'moobot', 'fossabot', 'wizebot']));
  });
});
