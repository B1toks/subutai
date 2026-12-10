/**
 * Who chat's votes are for. Chat bots post in chat on their own (timers,
 * command replies, giveaways), and the channel's own account is the
 * streamer: neither votes on behalf of the viewers. Their messages still
 * show in the panel's feed; they only never count as a vote (moveVoting,
 * predictions).
 *
 * To add a bot: its Twitch login, lowercase, to this list.
 */
export const CHAT_BOTS: readonly string[] = [
  'nightbot',
  'streamelements',
  'streamlabs',
  'moobot',
  'fossabot',
  'wizebot',
];

/** Whether a message from `nick` (a lowercase login) in `channel` counts
 *  as a viewer's vote. */
export function countsAsVoter(nick: string, channel: string | null): boolean {
  return nick !== channel && !CHAT_BOTS.includes(nick);
}
