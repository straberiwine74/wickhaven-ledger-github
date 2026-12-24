// Opt-in posts (reaction roles). Admins attach a role to a message;
// reacting gives the role and removing the reaction takes it back. A rule is either for
// one emoji or for any reaction ('*'). Each server sets its own in /ledger-admin (Community).
import { PermissionFlagsBits as P } from 'discord.js';
import { UserError } from './admin.js';
import { card, message, fitLines } from './ui.js';

export const ANY = '*';
export const optinSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_reaction_roles (
    guild_id text NOT NULL, message_id text NOT NULL, channel_id text NOT NULL, emoji text NOT NULL,
    emoji_label text NOT NULL, role_id text NOT NULL, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (guild_id, message_id, emoji))`,
  `CREATE TABLE IF NOT EXISTS ledger_reaction_role_events (
    guild_id text NOT NULL, user_id text NOT NULL, role_id text NOT NULL, message_id text NOT NULL,
    action text NOT NULL CHECK (action IN ('added','removed')), created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS ledger_reaction_role_events_user ON ledger_reaction_role_events (guild_id, user_id, created_at)`
];

// Roles that would hand out moderator or admin powers can never be given by reaction.
const DANGEROUS = [['Administrator', P.Administrator], ['Manage Server', P.ManageGuild], ['Manage Roles', P.ManageRoles], ['Manage Channels', P.ManageChannels],
  ['Kick Members', P.KickMembers], ['Ban Members', P.BanMembers], ['Manage Messages', P.ManageMessages], ['Moderate Members', P.ModerateMembers],
  ['Mention Everyone', P.MentionEveryone], ['Manage Webhooks', P.ManageWebhooks]];

// Unicode emoji are stored without the variation selector; custom emoji by ID.
const stripVS = s => s.replace(/\uFE0F/g, '');
export function parseEmoji(input) {
  const t = String(input ?? '').trim();
  if (!t || t.toLowerCase() === 'any') return { key: ANY, label: 'any reaction', react: null };
  const custom = /^<(a?):(\w{2,32}):(\d{17,20})>$/.exec(t);
  if (custom) return { key: custom[3], label: t, react: custom[3] };
  if (/^\d{17,20}$/.test(t)) return { key: t, label: `<:emoji:${t}>`, react: t };
  if (t.length > 16 || /[\s<>:]/.test(t) || !/\p{Extended_Pictographic}|\p{Regional_Indicator}|[#*0-9]\uFE0F?\u20E3/u.test(t))
    throw new UserError('Use one emoji (pick it from Discord\u2019s emoji picker), or leave it blank for any reaction.');
  return { key: stripVS(t), label: t, react: t };
}
export const reactionKey = emoji => emoji?.id ?? stripVS(emoji?.name ?? '');

// "https://discord.com/channels/<guild>/<channel>/<message>"
export function messageLinkParts(link, guildId) {
  const m = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})\/?$/.exec(String(link ?? '').trim());
  if (!m) throw new UserError('Paste a message link: right-click the message → Copy Message Link.');
  if (m[1] !== guildId) throw new UserError('That message is in a different server.');
  return { channelId: m[2], messageId: m[3] };
}

// Refuses roles the Ledger can't or shouldn't hand out.
export function roleProblem(role, guild) {
  if (!role || role.id === guild.id) return 'Choose a normal role, not @everyone.';
  if (role.managed) return 'That role belongs to a bot or integration and can\u2019t be given out.';
  const bad = DANGEROUS.filter(([, bit]) => role.permissions?.has?.(bit)).map(([n]) => n);
  if (bad.length) return `<@&${role.id}> has ${bad.join(', ')}. Roles with staff powers can\u2019t be given by reaction.`;
  const me = guild.members?.me;
  if (me && !me.permissions?.has?.(P.ManageRoles)) return 'The Ledger needs the **Manage Roles** permission.';
  if (me && role.position >= (me.roles?.highest?.position ?? 0)) return `Move the Ledger\u2019s role **above** <@&${role.id}> in Server Settings → Roles, then try again.`;
  return null;
}

export class OptinStore {
  constructor(pool) { this.pool = pool; this.cache = new Map(); }
  async init() { for (const sql of optinSchema) await this.pool.query(sql); }
  // Rules for one message (cached; most messages have none).
  async rules(guildId, messageId) {
    const k = `${guildId}:${messageId}`;
    if (!this.cache.has(k)) this.cache.set(k, (await this.pool.query('SELECT emoji,role_id FROM ledger_reaction_roles WHERE guild_id=$1 AND message_id=$2', [guildId, messageId])).rows);
    return this.cache.get(k);
  }
  async add({ guildId, channelId, messageId, emoji, roleId, by }) {
    await this.pool.query(`INSERT INTO ledger_reaction_roles (guild_id,message_id,channel_id,emoji,emoji_label,role_id,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (guild_id,message_id,emoji) DO UPDATE SET role_id=EXCLUDED.role_id, emoji_label=EXCLUDED.emoji_label, created_by=EXCLUDED.created_by, created_at=now()`,
    [guildId, messageId, channelId, emoji.key, emoji.label, roleId, by]);
    this.cache.delete(`${guildId}:${messageId}`);
  }
  async remove({ guildId, messageId, emoji = null }) {
    const r = await this.pool.query(`DELETE FROM ledger_reaction_roles WHERE guild_id=$1 AND message_id=$2${emoji ? ' AND emoji=$3' : ''}`, emoji ? [guildId, messageId, emoji.key] : [guildId, messageId]);
    this.cache.delete(`${guildId}:${messageId}`);
    return r.rowCount ?? r.affectedRows ?? 0;
  }
  async list(guildId) {
    return (await this.pool.query('SELECT message_id,channel_id,emoji,emoji_label,role_id FROM ledger_reaction_roles WHERE guild_id=$1 ORDER BY channel_id,message_id,emoji', [guildId])).rows;
  }
  async event(guildId, userId, roleId, messageId, action) {
    await this.pool.query('INSERT INTO ledger_reaction_role_events (guild_id,user_id,role_id,message_id,action) VALUES ($1,$2,$3,$4,$5)', [guildId, userId, roleId, messageId, action]);
  }
}
// Roles a reaction with `key` earns on a message.
export const rolesFor = (rules, key) => [...new Set(rules.filter(r => r.emoji === ANY || r.emoji === key).map(r => r.role_id))];

// ---- Setting them up (/ledger-admin, Community page) ----
const jump = (g, c, m) => `https://discord.com/channels/${g}/${c}/${m}`;
export const ruleLabel = r => r.emoji === ANY ? 'Any reaction' : r.emoji_label;
// rows: from OptinStore.list.
export function optinList(guildId, rows, total = rows.length) {
  const byMsg = new Map();
  for (const r of rows) { const k = jump(guildId, r.channel_id, r.message_id); byMsg.set(k, [...(byMsg.get(k) ?? []), `${ruleLabel(r)} → <@&${r.role_id}>`]); }
  return card({ title: '📌 Opt-in posts', description: total ? `${total} rule${total === 1 ? '' : 's'}. Reacting gives the role, and removing the reaction takes it back.` : 'None yet. Post a new opt-in message, or add a role to a message that\u2019s already there.', tone: 'info',
    fields: [...byMsg].map(([k, lines]) => ({ name: 'Post', value: fitLines([`[Jump to message](${k})`, ...lines]) })) });
}
// Give channelId and text to post a new message, or link to use one that exists.
export async function saveOptin({ client, guild, guildId, userId }, store, { channelId, text, link, roleId, emoji: typed }) {
  const emoji = parseEmoji(typed), problem = roleProblem(guild.roles?.cache?.get(roleId), guild);
  if (problem) throw new UserError(problem);
  let channel, msg;
  if (channelId) {
    if (!String(text ?? '').trim()) throw new UserError('Write the message to post.');
    channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || channel.guildId !== guildId) throw new UserError('The Ledger can\u2019t see that channel.');
    msg = await channel.send({ content: text.trim(), allowedMentions: { parse: [] } }).catch(() => { throw new UserError(`The Ledger couldn\u2019t post in <#${channel.id}>. It needs View Channel, Send Messages and Add Reactions there.`); });
  } else {
    const at = messageLinkParts(link, guildId);
    channel = await client.channels.fetch(at.channelId).catch(() => null);
    msg = channel?.guildId === guildId ? await channel.messages.fetch(at.messageId).catch(() => null) : null;
    if (!msg) throw new UserError('The Ledger can\u2019t see that message. Check the link and that the Ledger can view that channel.');
  }
  await store.add({ guildId, channelId: channel.id, messageId: msg.id, emoji, roleId, by: userId });
  let reactNote = '';
  if (emoji.react) await msg.react(emoji.react).catch(() => { reactNote = '\n⚠️ The Ledger couldn\u2019t add the emoji itself (it needs Add Reactions, and custom emoji must be from this server). Players can still react with it.'; });
  return card({ title: '✅ Opt-in ready', description: `Reacting to [this message](${jump(guildId, channel.id, msg.id)}) with **${emoji.key === ANY ? 'any emoji' : emoji.label}** gives <@&${roleId}>. Removing the reaction takes it back.${reactNote}`, tone: 'success',
    fields: [{ name: 'Good to know', value: 'Every opt-in and opt-out is recorded and posted to the staff log. Add the same message again to give a different role for another emoji.' }] });
}
// picks: "messageId|emoji" values from the remove menu.
export async function removeOptins(store, guildId, picks) {
  let n = 0;
  for (const pick of picks) { const at = pick.indexOf('|'); if (at > 0) n += await store.remove({ guildId, messageId: pick.slice(0, at), emoji: { key: pick.slice(at + 1) } }); }
  return card({ title: n ? '✅ Opt-in removed' : 'Nothing to remove', description: n ? `${n} rule${n === 1 ? '' : 's'} removed. Players keep roles they already have; remove those by hand if needed.` : 'That rule was already removed.', tone: n ? 'success' : 'neutral' });
}

// ---- Reaction events ----
// Players who still have a reaction on `msg` that earns `roleId` (other than the one just removed).
async function stillEarns(msg, rules, roleId, userId) {
  for (const reaction of msg.reactions?.cache?.values?.() ?? []) {
    if (!rolesFor(rules, reactionKey(reaction.emoji)).includes(roleId)) continue;
    let after;
    for (let page = 0; page < 20; page++) {
      const users = await reaction.users.fetch({ limit: 100, after }).catch(() => null);
      if (!users?.size) break;
      if (users.has(userId)) return true;
      after = users.lastKey();
      if (users.size < 100) break;
    }
  }
  return false;
}
// added: true for a new reaction, false for a removed one. report(payload) posts to the staff log.
export async function handleReaction(reaction, user, added, store, report) {
  if (user.bot) return;
  if (reaction.partial) reaction = await reaction.fetch().catch(() => null);
  const msg = reaction?.message, guild = msg?.guild;
  if (!guild) return;
  const rules = await store.rules(guild.id, msg.id);
  if (!rules.length) return;
  const roles = rolesFor(rules, reactionKey(reaction.emoji));
  if (!roles.length) return;
  const member = await guild.members.fetch(user.id).catch(() => null);
  if (!member) return;
  for (const roleId of roles) {
    if (added === member.roles.cache.has(roleId)) continue;
    if (!added && await stillEarns(msg.partial ? await msg.fetch().catch(() => msg) : msg, rules, roleId, user.id)) continue;
    try {
      if (added) await member.roles.add(roleId, 'Ledger opt-in reaction'); else await member.roles.remove(roleId, 'Ledger opt-in reaction removed');
      await store.event(guild.id, user.id, roleId, msg.id, added ? 'added' : 'removed').catch(() => {});
      await report(message(card({ title: added ? '📌 Opted in' : '📌 Opted out', description: `<@${user.id}> ${added ? 'reacted to' : 'removed their reaction from'} [the opt-in post](${jump(guild.id, msg.channelId, msg.id)}) and ${added ? 'got' : 'lost'} <@&${roleId}>.`, tone: added ? 'success' : 'neutral' }))).catch(() => {});
    } catch (e) {
      console.error(`Opt-in role could not be ${added ? 'given' : 'removed'} in ${guild.name}: ${e?.code ?? ''} ${e?.message ?? ''}`);
      await report(message(card({ title: '⚠️ Opt-in role not changed', description: `<@${user.id}> • <@&${roleId}> • [opt-in post](${jump(guild.id, msg.channelId, msg.id)})\nThe Ledger couldn\u2019t ${added ? 'give' : 'remove'} the role. Check that it has Manage Roles and its role is above <@&${roleId}>.`, tone: 'warning' }))).catch(() => {});
    }
  }
}
