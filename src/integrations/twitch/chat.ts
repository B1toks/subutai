/**
 * T1 — anonymous read-only Twitch chat client.
 *
 * Twitch IRC accepts anonymous logins with a `justinfan<digits>` nick
 * and no OAuth token — read-only, which is exactly what an on-screen
 * chat overlay needs. No client id, no secrets, no rate-limit worries
 * beyond JOIN throttling (we join a single channel).
 *
 * Capabilities: `twitch.tv/tags` adds per-message metadata (we use the
 * message id, `display-name` and `color`); `twitch.tv/commands` adds the
 * moderation lines (CLEARCHAT: a ban, a timeout or a cleared chat;
 * CLEARMSG: one deleted message) and RECONNECT, which the panel and the
 * votes act on.
 *
 * Status: 'connected' only once Twitch confirms the JOIN (366, the end
 * of the channel's NAMES). A first connect that gets no 366 within
 * JOIN_TIMEOUT_MS is an error that says why (no socket: the network; a
 * socket but no JOIN: the channel name). Once joined, a lost socket or a
 * RECONNECT reconnects on its own with backoff ('reconnecting').
 */

import { countsAsVoter } from './bots';

export interface TwitchChatMessage {
  id: string;
  /** Lowercase login (stable identity for prediction tracking). */
  nick: string;
  /** Capitalised display name as the viewer styled it. */
  displayName: string;
  /** Hex color from tags, or '' when the user never picked one. */
  color: string;
  text: string;
  ts: number;
  /** False for the channel's own account and the chat bots (bots.ts):
   *  their messages show, but never count as a vote. */
  voter: boolean;
}

/** What a moderator did (twitch.tv/commands). */
export type TwitchModeration =
  /** CLEARCHAT with a user: a ban (no ban-duration) or a timeout. */
  | { kind: 'clearUser'; nick: string; ban: boolean }
  /** CLEARCHAT without one: the whole chat was cleared. */
  | { kind: 'clearAll' }
  /** CLEARMSG: one message deleted. */
  | { kind: 'clearMsg'; id: string; nick: string };

export type TwitchChatStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';

type MessageCb = (msg: TwitchChatMessage) => void;
type StatusCb = (status: TwitchChatStatus, detail?: string) => void;
type ModerationCb = (event: TwitchModeration) => void;

const TWITCH_IRC_WS = 'wss://irc-ws.chat.twitch.tv:443';
/** How long a first connect waits for Twitch to confirm the JOIN. */
export const JOIN_TIMEOUT_MS = 10_000;
/** Reconnect backoff after a lost socket: 1 s, 2 s, 4 s ... up to this. */
const RECONNECT_MAX_MS = 30_000;
/** How many message ids are remembered to drop a line Twitch sends twice. */
const SEEN_IDS = 500;

/** A Twitch login: what a channel or a nick can be. */
const LOGIN = /^[a-z0-9_]{1,25}$/;

/** twitch.tv paths whose channel is the second segment
 *  (twitch.tv/popout/<channel>/chat, /moderator/<channel>, /embed/...). */
const ROUTES = ['popout', 'moderator', 'embed'];

/** The channel a typed name, "#name" or a twitch.tv link means; null if it
 *  cannot be a Twitch login (it also goes into the JOIN line as is). */
export function channelName(raw: string): string | null {
  let ch = raw.trim().toLowerCase();
  const link = /twitch\.tv\/([^?#]*)/.exec(ch);
  if (link) {
    const parts = link[1].split('/').filter(Boolean);
    ch = (ROUTES.includes(parts[0]) ? parts[1] : parts[0]) ?? '';
  }
  ch = ch.replace(/^#/, '');
  return LOGIN.test(ch) ? ch : null;
}

/** One IRC line, split (RFC 1459 with IRCv3 tags). */
export interface IrcLine {
  tags: Record<string, string>;
  /** The prefix without its ':' ("nick!nick@nick.tmi.twitch.tv"), or ''. */
  prefix: string;
  command: string;
  /** The middle parameters ("#channel"). */
  params: string[];
  /** The last parameter, after " :"; null when the line has none. */
  trailing: string | null;
}

/** IRCv3 tag values escape ';', ' ', '\\', CR and LF. */
function unescapeTag(v: string): string {
  return v.replace(/\\(.)?/g, (_, c: string | undefined) =>
    c === ':' ? ';' : c === 's' ? ' ' : c === 'r' ? '\r' : c === 'n' ? '\n' : (c ?? ''),
  );
}

/** Split one line; null for an empty or malformed one. */
export function parseIrcLine(line: string): IrcLine | null {
  let rest = line;
  // No prototype: a tag named __proto__ or constructor is just a tag.
  const tags: Record<string, string> = Object.create(null);
  if (rest.startsWith('@')) {
    const sp = rest.indexOf(' ');
    if (sp === -1) return null;
    for (const part of rest.slice(1, sp).split(';')) {
      const eq = part.indexOf('=');
      if (eq === -1) tags[part] = '';
      else tags[part.slice(0, eq)] = unescapeTag(part.slice(eq + 1));
    }
    rest = rest.slice(sp + 1);
  }
  let prefix = '';
  if (rest.startsWith(':')) {
    const sp = rest.indexOf(' ');
    if (sp === -1) return null;
    prefix = rest.slice(1, sp);
    rest = rest.slice(sp + 1);
  }
  let trailing: string | null = null;
  const t = rest.indexOf(' :');
  if (t !== -1) {
    trailing = rest.slice(t + 2);
    rest = rest.slice(0, t);
  }
  const [command, ...params] = rest.split(' ').filter(Boolean);
  if (!command) return null;
  return { tags, prefix, command, params, trailing };
}

/** A PRIVMSG as a chat message, or null for anything else. `channel` is
 *  the joined one (its own account does not vote). */
export function toChatMessage(p: IrcLine, channel: string | null): TwitchChatMessage | null {
  if (p.command !== 'PRIVMSG' || p.trailing === null) return null;
  const nick = p.prefix.split('!')[0].toLowerCase();
  if (!LOGIN.test(nick)) return null;
  // Tags are attacker-influenced strings that end up in the DOM (display
  // name as text, color as an inline style). Clamp them to the shapes
  // Twitch actually emits: a #rrggbb color and a short display name.
  const color = /^#[0-9a-fA-F]{6}$/.test(p.tags['color'] ?? '') ? p.tags['color'] : '';
  const displayName = (p.tags['display-name'] || nick).slice(0, 40);
  // "/me waves" arrives wrapped as a CTCP ACTION.
  const t = p.trailing;
  const action = t.startsWith('\u0001ACTION ') && t.endsWith('\u0001');
  return {
    id: p.tags['id'] || `${nick}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    nick,
    displayName,
    color,
    text: (action ? t.slice(8, -1) : t).slice(0, 500),
    ts: Date.now(),
    voter: countsAsVoter(nick, channel),
  };
}

/** Parse one IRC line into a chat message, or null for non-PRIVMSG. */
export function parsePrivmsg(line: string, channel: string | null = null): TwitchChatMessage | null {
  const p = parseIrcLine(line);
  return p ? toChatMessage(p, channel) : null;
}

/** The moderation a CLEARCHAT / CLEARMSG line carries, or null. */
export function toModeration(p: IrcLine): TwitchModeration | null {
  if (p.command === 'CLEARCHAT') {
    if (p.trailing === null) return { kind: 'clearAll' };
    const nick = p.trailing.trim().toLowerCase();
    if (!LOGIN.test(nick)) return null;
    return { kind: 'clearUser', nick, ban: !('ban-duration' in p.tags) };
  }
  if (p.command === 'CLEARMSG') {
    const id = p.tags['target-msg-id'];
    const nick = (p.tags['login'] ?? '').toLowerCase();
    if (!id) return null;
    return { kind: 'clearMsg', id, nick };
  }
  return null;
}

/** What the client needs of a WebSocket (a fake one in tests). */
interface ChatSocket {
  send(data: string): void;
  close(): void;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
}

export class TwitchChatClient {
  private ws: ChatSocket | null = null;
  private channel: string | null = null;
  private status: TwitchChatStatus = 'idle';
  private messageCbs: MessageCb[] = [];
  private statusCbs: StatusCb[] = [];
  private moderationCbs: ModerationCb[] = [];
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  /** Twitch has confirmed this channel's JOIN since connect(). */
  private joined = false;
  /** The current socket has opened (for the timeout's explanation). */
  private opened = false;
  private seen = new Set<string>();

  onMessage(cb: MessageCb): () => void {
    this.messageCbs.push(cb);
    return () => {
      this.messageCbs = this.messageCbs.filter((c) => c !== cb);
    };
  }

  onStatus(cb: StatusCb): () => void {
    this.statusCbs.push(cb);
    return () => {
      this.statusCbs = this.statusCbs.filter((c) => c !== cb);
    };
  }

  onModeration(cb: ModerationCb): () => void {
    this.moderationCbs.push(cb);
    return () => {
      this.moderationCbs = this.moderationCbs.filter((c) => c !== cb);
    };
  }

  getStatus(): TwitchChatStatus {
    return this.status;
  }

  getChannel(): string | null {
    return this.channel;
  }

  /** Joins a channel (a name, "#name" or a twitch.tv link), leaving the
   *  one before. A name that cannot be a channel is an error at once. */
  connect(channelRaw: string) {
    const channel = channelName(channelRaw);
    this.stop();
    this.channel = channel;
    this.joined = false;
    this.reconnectAttempts = 0;
    this.seen.clear();
    if (!channel) {
      this.setStatus('error', 'That is not a Twitch channel name (letters, digits and _ only).');
      return;
    }
    this.open();
  }

  /** Leaves the channel; nothing reconnects. */
  disconnect() {
    this.stop();
    this.channel = null;
    this.joined = false;
    this.reconnectAttempts = 0;
    this.setStatus('idle');
  }

  /** Closes the socket and cancels every timer. The socket's handlers go
   *  first, so its close can never schedule a reconnect. */
  private stop() {
    if (this.joinTimer) clearTimeout(this.joinTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.joinTimer = this.reconnectTimer = null;
    this.closeSocket();
  }

  private closeSocket() {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try { ws.close(); } catch { /* already closed */ }
    }
  }

  private open() {
    const channel = this.channel;
    if (!channel) return;
    this.opened = false;
    if (!this.joined) this.setStatus('connecting');
    let ws: ChatSocket;
    try {
      ws = new WebSocket(TWITCH_IRC_WS);
    } catch {
      this.lost();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.opened = true;
      // Anonymous login: any justinfan nick, no PASS needed.
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 80000)}`);
      ws.send(`JOIN #${channel}`);
    };
    ws.onmessage = (ev) => {
      for (const line of String(ev.data).split('\r\n')) {
        if (line && this.ws === ws) this.handleLine(line);
      }
    };
    // An error is always followed by a close, which decides what next.
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.lost();
    };
    // One deadline per connect: a socket replaced before the JOIN (a
    // RECONNECT) keeps the timer already running.
    this.joinTimer ??= setTimeout(() => this.joinTimedOut(), JOIN_TIMEOUT_MS);
  }

  /** No 366 in time. A first connect stops with the reason; a reconnect
   *  that hangs tries again. */
  private joinTimedOut() {
    this.joinTimer = null;
    if (this.joined) {
      this.stop();
      this.retry();
      return;
    }
    const opened = this.opened;
    this.stop();
    this.setStatus('error', opened ? this.noJoinReason() : this.noNetworkReason());
  }

  private noJoinReason(): string {
    return `Twitch did not confirm #${this.channel}: check the name, the channel may not exist.`;
  }

  private noNetworkReason(): string {
    return 'Could not reach Twitch chat: check your network connection.';
  }

  /** The socket closed without us closing it. */
  private lost() {
    if (this.joinTimer) clearTimeout(this.joinTimer);
    this.joinTimer = null;
    if (!this.joined) {
      // A first connect that failed: say why, do not loop on it.
      this.setStatus('error', this.opened ? this.noJoinReason() : this.noNetworkReason());
      return;
    }
    this.retry();
  }

  /** Reconnect later: 1 s, 2 s, 4 s ... capped, with a little jitter so a
   *  room of overlays does not come back in the same millisecond. */
  private retry(delayMs?: number) {
    const ms = delayMs ?? Math.min(RECONNECT_MAX_MS, 1000 * 2 ** this.reconnectAttempts) + Math.random() * 500;
    this.reconnectAttempts++;
    this.setStatus('reconnecting', 'Connection lost, reconnecting…');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, ms);
  }

  private handleLine(line: string) {
    if (line.startsWith('PING')) {
      this.ws?.send(`PONG${line.slice(4)}`);
      return;
    }
    const p = parseIrcLine(line);
    if (!p) return;
    // Lines for another channel (none are joined) are not ours.
    if (p.params[0]?.startsWith('#') && p.params[0] !== `#${this.channel}`) return;
    switch (p.command) {
      case '366': // end of NAMES — the JOIN is confirmed
        if (!p.params.includes(`#${this.channel}`)) return;
        if (this.joinTimer) clearTimeout(this.joinTimer);
        this.joinTimer = null;
        this.joined = true;
        this.reconnectAttempts = 0;
        this.setStatus('connected');
        return;
      case 'RECONNECT': // Twitch is about to drop this socket: move now
        if (this.joined) {
          this.stop();
          this.retry(250);
        } else {
          // Not joined yet: a new socket in a second, within the same
          // first-connect deadline (no loop, and the timeout still fires).
          this.closeSocket();
          if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.open();
          }, 1000);
        }
        return;
      case 'NOTICE':
        // A channel suspended or gone, on the first JOIN or on a rejoin
        // after a reconnect: stop, say so, do not retry.
        if (/suspended|banned|not_found|does not exist/i.test(`${p.tags['msg-id']} ${p.trailing}`)) {
          this.stop();
          this.joined = false;
          this.setStatus('error', `#${this.channel} is suspended or does not exist.`);
        }
        return;
      case 'CLEARCHAT':
      case 'CLEARMSG': {
        const event = toModeration(p);
        if (event) for (const cb of this.moderationCbs) cb(event);
        return;
      }
      case 'PRIVMSG': {
        const msg = toChatMessage(p, this.channel);
        if (!msg) return;
        // Twitch can send a line twice (a reconnect overlap): once only.
        if (this.seen.has(msg.id)) return;
        this.seen.add(msg.id);
        if (this.seen.size > SEEN_IDS) this.seen.delete(this.seen.values().next().value as string);
        for (const cb of this.messageCbs) cb(msg);
        return;
      }
    }
  }

  private setStatus(status: TwitchChatStatus, detail?: string) {
    this.status = status;
    for (const cb of this.statusCbs) cb(status, detail);
  }
}

export const twitchChat = new TwitchChatClient();

// Dev seam (same pattern as __liveBpm): lets manual testing inject
// synthetic chat traffic without a live channel.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __twitchChat?: TwitchChatClient }).__twitchChat = twitchChat;
}
