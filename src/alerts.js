// Keyword alerts. A player picks words (usually character names) in /ledger, and the
// Ledger DMs them a link whenever someone says one in a channel that player can see.
// Tupper posts and normal messages both count; bots' own replies and the player's own
// posts don't. Message text is only held in memory for a few seconds, never saved.
import { PermissionFlagsBits as P } from 'discord.js';
import { UserError } from './admin.js';
import { settingValue } from './guild-settings.js';
import { isAppReply, stripReplyQuote } from './proxy.js';
import { card, message as payload, clean, fitLines } from './ui.js';

export const alertSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_keyword_alerts (
    guild_id text NOT NULL, player_id text NOT NULL, keyword_key text NOT NULL, keyword text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (guild_id, player_id, keyword_key))`
];
export const MAX_KEYWORDS = 25;
export const alertsOn = settings => settingValue(settings, 'keyword_alerts') === 'on';

// ---- Matching ----
const tidy = s => String(s ?? '').normalize('NFC').replace(/[\u2018\u2019]/g, '\'').replace(/\s+/g, ' ').trim();
// Alerts are case-sensitive, so the key keeps its capitals: "Aura" and "aura" are different words.
export const keywordKey = s => tidy(s);
// Words so common they'd DM someone on nearly every message.
const COMMON = new Set('the and you your for are was were his her him she they them their this that with have has had not but all can who what when where why how out our its it is in on to of at as an or if so no yes he we me my be do by up go us am i a lol ok okay just like get got from there then than'.split(' '));
export function checkKeyword(input) {
  const word = tidy(input), key = word;
  if ([...word].length < 2 || [...word].length > 50) throw new UserError('Use a word or name from 2 to 50 characters long.');
  if (!/[\p{L}\p{N}]/u.test(word) || /[<>@`]/.test(word)) throw new UserError('Use a plain word, name or short phrase.');
  if (COMMON.has(key.toLowerCase())) throw new UserError(`**${clean(word)}** comes up in almost every message. Pick something more specific.`);
  return { word, key };
}
// Whole words only, capitals must match: "Aura" matches "Aura's" but not "aura" or "Aurafall".
export function keywordPattern(key) {
  const body = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${body}(?![\\p{L}\\p{N}\\p{M}])`, 'u');
}
// Links and custom emoji names aren't something anyone "said".
export const searchable = text => String(text ?? '').normalize('NFC').replace(/[\u2018\u2019]/g, '\'').replace(/<a?:\w+:\d+>/g, ' ').replace(/https?:\/\/\S+/g, ' ');

export function excerpt(text, pattern, max = 240) {
  const t = searchable(text).replace(/\|\|[\s\S]*?\|\|/g, '[spoiler]').replace(/[*_~`|]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const at = Math.max(0, t.search(pattern)), start = Math.max(0, Math.min(at - max / 3 | 0, t.length - max));
  return `${start ? '…' : ''}${t.slice(start, start + max).trim()}${start + max < t.length ? '…' : ''}`;
}

// ---- Storage ----
export class AlertStore {
  constructor(pool) { this.pool = pool; this.guilds = new Map(); }
  async init() { for (const sql of alertSchema) await this.pool.query(sql); await this.load(); }
  // Every keyword is kept in memory so ordinary messages never touch the database.
  async load() {
    this.guilds = new Map();
    for (const r of (await this.pool.query('SELECT guild_id,player_id,keyword_key,keyword FROM ledger_keyword_alerts')).rows) this.remember(r.guild_id, r.player_id, r.keyword_key, r.keyword);
  }
  remember(guildId, playerId, key, keyword) {
    if (!this.guilds.has(guildId)) this.guilds.set(guildId, new Map());
    const words = this.guilds.get(guildId);
    if (!words.has(key)) words.set(key, { pattern: keywordPattern(key), players: new Map() });
    words.get(key).players.set(playerId, keyword);
  }
  list(guildId, playerId) {
    return [...(this.guilds.get(guildId)?.values() ?? [])].map(w => w.players.get(playerId)).filter(Boolean).sort((a, b) => a.localeCompare(b));
  }
  async add(guildId, playerId, input) {
    const { word, key } = checkKeyword(input), mine = this.list(guildId, playerId);
    if (mine.some(k => keywordKey(k) === key)) return { word, added: false, first: false };
    if (mine.length >= MAX_KEYWORDS) throw new UserError(`You can have up to ${MAX_KEYWORDS} alert words in a server. Remove one first.`);
    await this.pool.query('INSERT INTO ledger_keyword_alerts (guild_id,player_id,keyword_key,keyword) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [guildId, playerId, key, word]);
    this.remember(guildId, playerId, key, word);
    return { word, added: true, first: !mine.length };
  }
  async remove(guildId, playerId, input) {
    const words = this.guilds.get(guildId), typed = keywordKey(input);
    // Removing forgives capitals when only one of their words could be meant.
    const close = this.list(guildId, playerId).filter(k => k.toLowerCase() === typed.toLowerCase());
    const key = close.includes(typed) ? typed : close.length === 1 ? close[0] : typed, had = words?.get(key)?.players.get(playerId);
    if (!had) return null;
    await this.pool.query('DELETE FROM ledger_keyword_alerts WHERE guild_id=$1 AND player_id=$2 AND keyword_key=$3', [guildId, playerId, key]);
    words.get(key).players.delete(playerId);
    if (!words.get(key).players.size) words.delete(key);
    return had;
  }
  // Map of playerId -> [{ keyword, pattern }] for one message.
  matches(guildId, text) {
    const found = new Map(), words = this.guilds.get(guildId);
    if (!words?.size) return found;
    const t = searchable(text);
    for (const { pattern, players } of words.values()) if (pattern.test(t))
      for (const [playerId, keyword] of players) found.set(playerId, [...(found.get(playerId) ?? []), { keyword, pattern }]);
    return found;
  }
}

// ---- Who can see the message ----
// The member is fetched fresh (at most once a minute), so someone who lost a role stops
// getting alerts from channels that role opened.
export async function canSee(channel, member, playerId) {
  if (!channel?.permissionsFor?.(member)?.has(P.ViewChannel)) return false;
  if (channel.type !== 12) return true;
  if (channel.permissionsFor(member).has(P.ManageThreads)) return true;
  return Boolean(await channel.members.fetch(playerId).catch(() => null)); // private thread: only people in it
}

// ---- Watching messages ----
const HOLD = 6000, PROXY_WAIT = 3000, WINDOW = 15000;
const flat = s => tidy(s);
export class AlertWatcher {
  // send(playerId, payload): DMs a player.
  constructor({ store, send, serverName = () => 'your server', wait = ms => new Promise(r => setTimeout(r, ms)), now = Date.now, batchMs = 3000, gapMs = 30000 }) {
    Object.assign(this, { store, send, serverName, wait, now, batchMs, gapMs });
    this.originals = new Map(); this.members = new Map(); this.queues = new Map(); this.blocked = new Map();
  }
  deleted(id) { const o = this.originals.get(id); if (o) o.deleted = true; }
  // Who typed a Tupper post: the recent message in that channel whose text contains it.
  // Tupperbox deletes the original, so deleted messages win; then the closest length.
  ownerOf(channelId, content, time) {
    const texts = [flat(content), flat(stripReplyQuote(content))].filter(Boolean);
    return [...this.originals.values()].filter(o => o.channelId === channelId && o.time <= time + 1000 && time - o.time <= WINDOW && texts.some(t => o.text.includes(t)))
      .sort((a, b) => b.deleted - a.deleted || a.text.length - b.text.length)[0]?.playerId ?? null;
  }
  async handle(msg) {
    const guildId = msg.guildId;
    if (!msg.content || msg.system || !this.store.guilds.get(guildId)?.size) return;
    if (msg.webhookId ? isAppReply(msg) : msg.author.bot) return;
    let authorId = null, speaker;
    if (msg.webhookId) {
      const content = stripReplyQuote(msg.content), found = this.store.matches(guildId, content);
      if (!found.size) return;
      await this.wait(PROXY_WAIT);
      authorId = this.ownerOf(msg.channelId, msg.content, msg.createdTimestamp);
      speaker = msg.author.username;
      return this.deliver(msg, content, found, authorId, speaker);
    }
    for (const [id, o] of this.originals) if (this.now() - o.at > 60000) this.originals.delete(id);
    const original = { playerId: msg.author.id, channelId: msg.channelId, text: flat(msg.content), time: msg.createdTimestamp, at: this.now(), deleted: false };
    this.originals.set(msg.id, original);
    const found = this.store.matches(guildId, msg.content);
    if (!found.size) return;
    // A Tupper's original message is deleted within moments; only the Tupper post should alert.
    await this.wait(HOLD);
    if (original.deleted) return;
    return this.deliver(msg, msg.content, found, msg.author.id, msg.member?.displayName ?? msg.author.displayName ?? msg.author.username);
  }
  async member(guild, playerId) {
    const k = `${guild.id}:${playerId}`, hit = this.members.get(k);
    if (hit && this.now() - hit.at < 60000) return hit.member;
    const member = await guild.members.fetch({ user: playerId, force: true }).catch(() => null);
    this.members.set(k, { member, at: this.now() });
    return member;
  }
  async deliver(msg, content, found, authorId, speaker) {
    for (const [playerId, hits] of found) {
      if (playerId === authorId) continue;
      const member = await this.member(msg.guild, playerId);
      if (!member || !await canSee(msg.channel, member, playerId)) continue;
      // Age-restricted channels: link only, no text in the DM.
      const nsfw = Boolean(msg.channel.nsfw || msg.channel.parent?.nsfw);
      this.queue(msg.guildId, playerId, { keywords: hits.map(h => h.keyword), speaker, channelId: msg.channelId, channelName: msg.channel.name, messageId: msg.id, text: nsfw ? null : excerpt(content, hits[0].pattern) });
    }
  }
  // Several mentions close together arrive as one DM, and a player gets at most one DM every gapMs.
  queue(guildId, playerId, hit) {
    const k = `${guildId}:${playerId}`;
    let q = this.queues.get(k);
    if (!q) this.queues.set(k, q = { hits: [], timer: null, last: 0 });
    q.hits.push(hit);
    if (q.timer) return;
    q.timer = setTimeout(() => { void this.flush(guildId, playerId); }, Math.max(this.batchMs, q.last + this.gapMs - this.now()));
    q.timer.unref?.();
  }
  async flush(guildId, playerId) {
    const q = this.queues.get(`${guildId}:${playerId}`);
    if (!q) return;
    clearTimeout(q.timer); q.timer = null;
    const hits = q.hits.splice(0);
    if (!hits.length || (this.blocked.get(playerId) ?? 0) > this.now()) return;
    q.last = this.now();
    try { await this.send(playerId, alertCard(hits, guildId, this.serverName(guildId))); }
    catch (e) {
      if (e?.code === 50007) this.blocked.set(playerId, this.now() + 3600000); // DMs closed: try again in an hour
      else console.error(`A keyword alert could not be sent (Discord ${e?.code ?? 'error'}).`);
    }
  }
  close() { for (const q of this.queues.values()) clearTimeout(q.timer); }
}

const link = (g, h) => `https://discord.com/channels/${g}/${h.channelId}/${h.messageId}`;
export function alertCard(hits, guildId, serverName) {
  const words = [...new Set(hits.flatMap(h => h.keywords))].map(clean);
  const shown = hits.slice(0, 8), more = hits.length - shown.length;
  return payload(card({
    title: hits.length === 1 ? `🔔 ${words.join(', ')} mentioned` : `🔔 ${hits.length} mentions: ${words.join(', ')}`,
    description: `In **${clean(serverName)}**${more ? `. Showing the first ${shown.length}.` : ''}`,
    tone: 'info', footer: 'Change these with /ledger in the server',
    fields: shown.map(h => ({ name: `${clean(h.speaker)} in #${h.channelName}`, value: `${h.text ? `${h.text}\n` : 'Age-restricted channel, so the text isn’t shown here.\n'}[Jump to message](${link(guildId, h)})` }))
  }));
}

// ---- What players do with their alerts (the /ledger panel) ----
const need = settings => { if (!alertsOn(settings)) throw new UserError('Keyword alerts are turned off in this server.'); };
export function alertList(store, guildId, playerId) {
  const words = store.list(guildId, playerId);
  return card({ title: '🔔 Your keyword alerts', description: words.length ? `${words.length} of ${MAX_KEYWORDS} words in this server. Whole words only, and capitals have to match.` : 'None yet. Add a name or word and the Ledger DMs you when someone says it in a channel you can see.', tone: 'info',
    fields: words.length ? [{ name: 'Your alert words', value: fitLines(words.map(k => `• ${clean(k)}`)) }] : [] });
}
export async function addAlert(watcher, guildId, playerId, input, settings = {}) {
  need(settings);
  const r = await watcher.store.add(guildId, playerId, input);
  if (!r.added) return card({ title: 'Already on your list', description: `You’re already watching for **${clean(r.word)}**.`, tone: 'neutral' });
  // The first word sends a test DM, so closed DMs show up now and not as silence later.
  if (r.first || watcher.blocked.has(playerId)) {
    try {
      await watcher.send(playerId, payload(card({ title: '🔔 Keyword alerts are on', description: `You’ll get a DM here when someone says **${clean(r.word)}** in **${clean(watcher.serverName(guildId))}**.`, tone: 'success' })));
      watcher.blocked.delete(playerId);
    } catch { return card({ title: '⚠️ Saved, but I can’t DM you', description: `**${clean(r.word)}** is on your list, but Discord blocked my test DM. Right-click the server icon → **Privacy Settings** → turn on **Direct Messages**, then add another word (or remove and re-add this one) to test again.`, tone: 'warning' }); }
  }
  return card({ title: '🔔 Alert added', description: `You’ll get a DM when someone says **${clean(r.word)}** in a channel you can see. Capitals have to match, and your own posts don’t count.`, tone: 'success' });
}
export async function removeAlert(watcher, guildId, playerId, word, settings = {}) {
  need(settings);
  const had = await watcher.store.remove(guildId, playerId, word);
  if (!had) throw new UserError('That word isn’t on your list.');
  return card({ title: '🔕 Alert removed', description: `You won’t get DMs about **${clean(had)}** anymore.`, tone: 'neutral' });
}
