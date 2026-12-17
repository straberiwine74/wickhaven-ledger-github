// Opt-in posts (reaction roles), replacing Carl-bot's. Admins attach a role to a message;
// reacting gives the role and removing the reaction takes it back. A rule is either for
// one emoji or for any reaction ('*'). Each server sets its own with /ledger-optin.
import { PermissionFlagsBits as P } from 'discord.js';
import { UserError } from './admin.js';
import { card, message, clean } from './ui.js';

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
    return (await this.pool.query('SELECT message_id,channel_id,emoji_label,role_id FROM ledger_reaction_roles WHERE guild_id=$1 ORDER BY channel_id,message_id,emoji', [guildId])).rows;
  }
  async event(guildId, userId, roleId, messageId, action) {
    await this.pool.query('INSERT INTO ledger_reaction_role_events (guild_id,user_id,role_id,message_id,action) VALUES ($1,$2,$3,$4,$5)', [guildId, userId, roleId, messageId, action]);
  }
}
// Roles a reaction with `key` earns on a message.
export const rolesFor = (rules, key) => [...new Set(rules.filter(r => r.emoji === ANY || r.emoji === key).map(r => r.role_id))];

// ---- Slash command ----
const roleOpt = { type: 8, name: 'role', description: 'Role to give', required: true };
const emojiOpt = { type: 3, name: 'emoji', description: 'One emoji, e.g. 🔞. Leave blank to accept any reaction.', required: false, max_length: 80 };
const linkOpt = { type: 3, name: 'message', description: 'Message link (right-click → Copy Message Link)', required: true, max_length: 200 };
export const optinCommand = {
  name: 'ledger-optin', description: 'Admins: opt-in posts that give a role when players react', default_member_permissions: String(P.ManageGuild), dm_permission: false,
  options: [
    { type: 1, name: 'post', description: 'Post a new opt-in message and give a role for reacting to it', options: [
      { type: 7, name: 'channel', description: 'Channel to post in', required: true, channel_types: [0, 5] }, roleOpt,
      { type: 3, name: 'text', description: 'Message text. Use \\n for a new line.', required: true, max_length: 2000 }, emojiOpt] },
    { type: 1, name: 'add', description: 'Give a role for reacting to an existing message (or add another emoji)', options: [linkOpt, roleOpt, emojiOpt] },
    { type: 1, name: 'remove', description: 'Stop a message (or one of its emoji) from giving a role', options: [linkOpt, { ...emojiOpt, description: 'Emoji to stop; blank = every rule on the message' }] },
    { type: 1, name: 'list', description: 'Show every opt-in post in this server' }
  ]
};
const canSetup = i => Boolean(i.memberPermissions?.has(P.Administrator) || i.memberPermissions?.has(P.ManageGuild));
const jump = (g, c, m) => `https://discord.com/channels/${g}/${c}/${m}`;

export async function handleOptin(interaction, store, guildId) {
  if (!canSetup(interaction)) throw new UserError('Only administrators or members with Manage Server can set up opt-in posts.');
  const sub = interaction.options.getSubcommand(), guild = interaction.guild, who = interaction.user.id;
  if (sub === 'list') {
    const rows = await store.list(guildId);
    const byMsg = new Map();
    for (const r of rows) { const k = jump(guildId, r.channel_id, r.message_id); byMsg.set(k, [...(byMsg.get(k) ?? []), `${r.emoji_label === 'any reaction' ? 'Any reaction' : r.emoji_label} → <@&${r.role_id}>`]); }
    return message(card({ title: '📌 Opt-in posts', description: rows.length ? `${byMsg.size} post${byMsg.size === 1 ? '' : 's'}. Removing a reaction takes the role back.` : 'None yet. Create one with `/ledger-optin post`, or attach a role to an existing message with `/ledger-optin add`.', tone: 'info',
      fields: [...byMsg].slice(0, 25).map(([k, lines], i) => ({ name: `Post ${i + 1}`, value: `[Jump to message](${k})\n${lines.join('\n')}` })) }));
  }
  const emoji = parseEmoji(interaction.options.getString('emoji'));
  if (sub === 'remove') {
    const { messageId } = messageLinkParts(interaction.options.getString('message', true), guildId);
    const n = await store.remove({ guildId, messageId, emoji: interaction.options.getString('emoji') ? emoji : null });
    return message(card({ title: n ? '✅ Opt-in removed' : 'Nothing to remove', description: n ? `${n} rule${n === 1 ? '' : 's'} removed. Players keep roles they already have; remove those by hand if needed.` : 'That message has no opt-in rule for that emoji.', tone: n ? 'success' : 'neutral' }));
  }
  const role = interaction.options.getRole('role', true);
  const problem = roleProblem(guild.roles?.cache?.get(role.id) ?? role, guild);
  if (problem) throw new UserError(problem);
  let channel, msg;
  if (sub === 'post') {
    channel = interaction.options.getChannel('channel', true);
    channel = await interaction.client.channels.fetch(channel.id);
    const text = interaction.options.getString('text', true).replace(/\\n/g, '\n');
    msg = await channel.send({ content: text, allowedMentions: { parse: [] } }).catch(() => { throw new UserError(`The Ledger couldn\u2019t post in <#${channel.id}>. It needs View Channel, Send Messages and Add Reactions there.`); });
  } else {
    const { channelId, messageId } = messageLinkParts(interaction.options.getString('message', true), guildId);
    channel = await interaction.client.channels.fetch(channelId).catch(() => null);
    msg = channel ? await channel.messages.fetch(messageId).catch(() => null) : null;
    if (!msg) throw new UserError('The Ledger can\u2019t see that message. Check the link and that the Ledger can view that channel.');
  }
  await store.add({ guildId, channelId: channel.id, messageId: msg.id, emoji, roleId: role.id, by: who });
  let reactNote = '';
  if (emoji.react) await msg.react(emoji.react).catch(() => { reactNote = '\n⚠️ The Ledger couldn\u2019t add the emoji itself (it needs Add Reactions, and custom emoji must be from this server). Players can still react with it.'; });
  return message(card({ title: '✅ Opt-in ready', description: `Reacting to [this message](${jump(guildId, channel.id, msg.id)}) with **${emoji.key === ANY ? 'any emoji' : emoji.label}** gives <@&${role.id}>. Removing the reaction takes it back.${reactNote}`, tone: 'success',
    fields: [{ name: 'Good to know', value: 'Every opt-in and opt-out is recorded and posted to the staff log. Run `/ledger-optin add` again on the same message to give a different role for another emoji.' }] }));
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
