// What /ledger-admin does behind the scenes: checks, saves and describes a server's settings.
// The panel itself is in admin-panel.js. Only Administrators and members with Manage Server
// can use any of it; staff roles cannot. Every change is saved through GuildConfigStore,
// which records who changed what.
import { PermissionFlagsBits as P } from 'discord.js';
import { SETTINGS, SETTING, missingForMode, SettingError } from './guild-settings.js';
import { UserError } from './admin.js';
import { missingReviewPermissions, missingPlayerPermissions } from './review-posts.js';
import { card, message, clean, fitLines } from './ui.js';
import { approvalPreview, readApprovalForm } from './approval-welcome.js';
import { GREETINGS, INTENT_HELP, greetingPreview, readGreetingForm } from './greetings.js';

export const visible = quests => SETTINGS.filter(s => quests || !s.quests);
export const canSetup = interaction => Boolean(interaction.memberPermissions?.has(P.Administrator) || interaction.memberPermissions?.has(P.ManageGuild));
export function needSetup(interaction) {
  if (!canSetup(interaction)) throw new UserError('Only administrators or members with Manage Server can change the Ledger\u2019s setup.');
}

// Settings where the Ledger posts or reads messages, so it needs to see and send there.
const POSTS = new Set(['event_channel', 'welcome_channel', 'goodbye_channel', 'weather_channel', 'ticket_channel', 'ticket_archive_channel', 'rpxp_channel', 'log_channel', 'review_channel', 'birthday_channel', 'quest_feedback_forum', 'quest_feedback_log', 'quest_test_channel', 'quest_channel']);
const READS = new Set(['hunting_channel', 'mining_channel']);

// One line of status for a setting. Uses Discord's cache (no API calls).
export function settingStatus(s, value, guild, me, mode = 'off') {
  if (s.type === 'number' || s.type === 'choice') {
    const shown = v => s.type === 'choice' ? v.charAt(0).toUpperCase() + v.slice(1) : String(v);
    return value == null ? `✅ **${s.label}**: ${shown(s.default)} (default)` : `✅ **${s.label}**: ${shown(value)}`;
  }
  if (s.type === 'form') return `✅ **${s.label}**: ${value == null ? 'standard message' : 'custom message'}`;
  const required = s.required?.includes('live');
  if (value == null && s.default) return `✅ **${s.label}**: ${s.default} (default)`;
  if (value == null) return required ? `❌ **${s.label}**: not set (needed to go live)` : `➖ **${s.label}**: not set`;
  if (s.type === 'text') return `✅ **${s.label}**: ${clean(value)}`;
  if (s.type === 'roles' || s.type === 'role') {
    const ids = [value].flat();
    const shown = ids.map(id => guild?.roles?.cache?.get(id) ? `<@&${id}>` : `⚠️ missing role (${id})`);
    return `${shown.some(x => x.startsWith('⚠️')) ? '⚠️' : '✅'} **${s.label}**: ${shown.join(', ')}`;
  }
  if (s.type === 'channels' && READS.has(s.key)) {
    const shown = [value].flat().map(id => {
      const ch = guild?.channels?.cache?.get(id);
      if (!ch) return `⚠️ missing channel (${id})`;
      const perms = me ? ch.permissionsFor?.(me) : null;
      return perms && !perms.has(P.ViewChannel) ? `⚠️ <#${id}> (Ledger needs View Channel)` : `<#${id}>${ch.type === 4 ? ' (category)' : ''}`;
    });
    return `${shown.some(x => x.startsWith('⚠️')) ? '⚠️' : '✅'} **${s.label}**: ${shown.join(', ')}`;
  }
  if (s.type === 'channels') {
    const missing = value.filter(id => !guild?.channels?.cache?.get(id)).length;
    return `${missing ? '⚠️' : '✅'} **${s.label}**: ${value.length} channel${value.length === 1 ? '' : 's'}/categor${value.length === 1 ? 'y' : 'ies'}${missing ? ` (${missing} no longer exist)` : ''}`;
  }
  const ch = guild?.channels?.cache?.get(value);
  if (!ch) return `⚠️ **${s.label}**: channel no longer exists (${value})`;
  if (s.channelTypes && !s.channelTypes.includes(ch.type)) return `⚠️ **${s.label}**: <#${value}> is the wrong kind of channel`;
  const perms = me ? ch.permissionsFor?.(me) : null;
  const need = POSTS.has(s.key) ? [['View Channel', P.ViewChannel], ['Send Messages', P.SendMessages], ['Embed Links', P.EmbedLinks]] : READS.has(s.key) ? [['View Channel', P.ViewChannel]] : [];
  const lacking = perms ? need.filter(([, bit]) => !perms.has(bit)).map(([name]) => name) : [];
  return `${lacking.length ? '⚠️' : '✅'} **${s.label}**: <#${value}>${lacking.length ? ` (Ledger needs ${lacking.join(', ')})` : ''}`;
}

// Server-wide permission check, plus the review channel's thread permissions.
export function setupCheck(config, guild, me, { quests = false, memberEvents = true } = {}) {
  const s = config.settings, problems = [], good = [];
  const perms = me?.permissions;
  const has = bit => Boolean(perms?.has?.(bit));
  (has(P.ManageWebhooks) ? good : problems).push(has(P.ManageWebhooks) ? 'Manage Webhooks: on (needed to confirm Tupper posts)' : 'Turn on **Manage Webhooks** for the Ledger\u2019s role. Without it, Tupper posts can\u2019t be confirmed and earn no AP.');
  const roleKeys = ['applicant_role', 'adventurer_role', 'birthday_role'].filter(k => s[k]);
  if (roleKeys.length) {
    if (!has(P.ManageRoles)) problems.push(`Turn on **Manage Roles** for the Ledger\u2019s role so it can give ${roleKeys.map(k => SETTING[k].label).join(', ')}.`);
    const top = me?.roles?.highest?.position ?? 0;
    for (const k of roleKeys) {
      const role = guild?.roles?.cache?.get(s[k]);
      if (!role) problems.push(`**${SETTING[k].label}** points to a role that no longer exists.`);
      else if (role.position >= top) problems.push(`Move the Ledger\u2019s role **above** <@&${role.id}> in Server Settings → Roles, so it can give and remove it.`);
    }
    if (has(P.ManageRoles) && !problems.some(p => p.includes('above') || p.includes('Manage Roles'))) good.push('Approval and birthday roles: the Ledger can manage them');
  }
  const review = s.review_channel ? guild?.channels?.cache?.get(s.review_channel) : null;
  if (s.review_channel && !review) problems.push('**Character review channel** no longer exists.');
  if (review) {
    const lacking = me ? missingReviewPermissions(review, me) : [];
    if (lacking.length) problems.push(`In <#${review.id}> the Ledger needs: ${lacking.join(', ')}.`); else good.push(`Review threads: the Ledger can open them in <#${review.id}>`);
    // Players need the channel too, or their private thread disappears for them (for example when approval swaps their role).
    let shut = false;
    for (const k of ['applicant_role', 'adventurer_role']) {
      const role = s[k] ? guild?.roles?.cache?.get(s[k]) : null, short = role ? missingPlayerPermissions(review, role) : [];
      if (short.length) { shut = true; problems.push(`In <#${review.id}>, <@&${role.id}> needs: ${short.join(', ')}. Without ${short.length === 1 ? 'it' : 'them'}, players with that role can\u2019t use their own review thread.`); }
    }
    if (!shut && (s.applicant_role || s.adventurer_role)) good.push('Review threads: players keep access before and after approval');
    const ping = s.review_ping_role ? guild?.roles?.cache?.get(s.review_ping_role) : null;
    if (ping && !ping.mentionable && !review.permissionsFor?.(me)?.has(P.MentionEveryone)) problems.push(`Make <@&${ping.id}> mentionable, or allow the Ledger **Mention @everyone, @here, and All Roles** in <#${review.id}>, so reviews can ping staff.`);
  }
  const tickets = s.ticket_channel ? guild?.channels?.cache?.get(s.ticket_channel) : null;
  if (tickets) {
    const lacking = me ? missingReviewPermissions(tickets, me) : [];
    if (lacking.length) problems.push(`In <#${tickets.id}> the Ledger needs: ${lacking.join(', ')} (for ticket threads).`); else good.push(`Ticket threads: the Ledger can open them in <#${tickets.id}>`);
  }
  const archive = s.ticket_archive_channel ? guild?.channels?.cache?.get(s.ticket_archive_channel) : null;
  if (archive) {
    const everyone = guild?.roles?.everyone;
    if (everyone && archive.permissionsFor?.(everyone)?.has(P.ViewChannel)) problems.push(`<#${archive.id}> (ticket archive) is visible to @everyone. Make it staff-only: transcripts can hold private reports.`);
    if (me && !archive.permissionsFor?.(me)?.has(P.AttachFiles)) problems.push(`In <#${archive.id}> the Ledger needs **Attach Files** to save ticket transcripts.`);
  }
  if (s.event_channel) {
    if (!has(P.ManageRoles)) problems.push('Turn on **Manage Roles** for the Ledger\u2019s role so it can make each event\u2019s party role.'); else good.push('Event party roles: the Ledger can make them');
    const ch = guild?.channels?.cache?.get(s.event_channel);
    if (ch && me && !ch.permissionsFor?.(me)?.has(P.AttachFiles)) problems.push(`In <#${ch.id}> the Ledger needs **Attach Files** to post events with a picture.`);
  }
  if (!memberEvents && (s.welcome_channel || s.goodbye_channel)) problems.push(`Welcome and goodbye messages: ${INTENT_HELP}`);
  for (const sv of visible(quests)) {
    const line = settingStatus(sv, s[sv.key], guild, me, config.mode);
    if (line.startsWith('⚠️') || line.startsWith('❌')) problems.push(line.slice(2).trim());
  }
  return message(card({
    title: problems.length ? `🔧 ${problems.length} thing${problems.length === 1 ? '' : 's'} to fix` : '✅ The Ledger is ready',
    description: problems.length ? fitLines(problems.map(p => `• ${p}`), 3500) : config.mode === 'live' ? 'Everything checks out.' : 'Everything checks out. You can turn it on.',
    tone: problems.length ? 'warning' : 'success', fields: good.length ? [{ name: 'Working', value: fitLines(good.map(g => `• ${g}`)) }] : []
  }));
}

const saved = (title, description, config, quests) => {
  const missing = missingForMode(config, 'live', { quests });
  return card({ title, description, tone: 'success', fields: config.mode !== 'live' && missing.length ? [{ name: 'Still needed to go live', value: missing.map(k => SETTING[k].label).join(', ') }] : [] });
};
const friendly = async fn => { try { return await fn(); } catch (e) { throw e instanceof SettingError ? new UserError(e.message) : e; } };

// Whether a welcome or goodbye will really post, and what's stopping it.
export function greetingState(kind, config, guild, me, memberEvents) {
  const x = GREETINGS[kind], id = config.settings[x.channel];
  if (!id) return `➖ It\u2019s **off**. Pick a **${SETTING[x.channel].label}** to turn it on.`;
  const status = settingStatus(SETTING[x.channel], id, guild, me, config.mode);
  if (status.startsWith('⚠️')) return status;
  if (!memberEvents) return `⚠️ ${INTENT_HELP}`;
  if (config.mode !== 'live') return `⚪ It will post in <#${id}> once the Ledger is live in this server.`;
  return `🟢 It posts in <#${id}> whenever someone ${x.when}.`;
}

// ---- Saving ----
// Every function below takes ctx: { store, guildId, guild, userId, quests, onChange, memberEvents }.
// store: GuildConfigStore. onChange(guildId): rebuilds the server's runtime after a save.
export function settingFor(key, quests) {
  const s = Object.hasOwn(SETTING, key ?? '') ? SETTING[key] : null;
  if (!s || (s.quests && !quests)) throw new UserError('That setting isn\u2019t available in this server.');
  return s;
}
const kindNeeded = types => types.includes(4) ? (types.includes(15) ? 'a text channel, forum or category' : 'a text channel or a category') : types.includes(15) ? (types.includes(0) ? 'a text channel or forum' : 'a forum') : 'a text channel';
const isList = s => s.type === 'channels' || s.type === 'roles';
const mention = (s, id) => s.type.startsWith('role') ? `<@&${id}>` : `<#${id}>`;

// op: set (one value), add or remove (lists; values are IDs), clear (unset, or back to its default).
// find(id): the channel or role someone picked, to check it's the right kind.
export async function changeSetting(ctx, key, op, values = [], find = () => null) {
  const { store, guildId, userId, quests } = ctx, s = settingFor(key, quests);
  const config = await store.get(guildId), current = [config.settings[key] ?? []].flat();
  if (op === 'set' ? isList(s) || s.type === 'form' : op !== 'clear' && !isList(s)) throw new UserError(`${s.label} can\u2019t be changed that way.`);
  if (op !== 'clear' && !values.length) throw new UserError('Nothing was chosen.');
  if (op !== 'remove' && op !== 'clear' && /^(channel|role)/.test(s.type)) for (const id of values) {
    const x = find(id);
    if (!x) throw new UserError('The Ledger can\u2019t find that in this server. Pick it again.');
    if (s.type.startsWith('channel') && !s.channelTypes.includes(x.type)) throw new UserError(`${s.label} needs ${kindNeeded(s.channelTypes)}.`);
    if (s.type.startsWith('role') && (x.id === guildId || x.managed)) throw new UserError('Choose a normal role, not @everyone or a bot\u2019s role.');
  }
  const next = op === 'clear' ? null : op === 'set' ? values[0] : op === 'add' ? [...new Set([...current, ...values])] : current.filter(id => !values.includes(id));
  const after = await friendly(() => store.set(guildId, key, next, userId));
  await ctx.onChange?.(guildId);
  const now = after.settings[key], shown = v => s.type === 'channel' || s.type === 'role' ? mention(s, v) : clean(v);
  const line = op === 'clear' ? (s.default !== undefined ? `**${s.label}** is back to its default (${s.default}).` : s.type === 'form' ? `**${s.label}** is back to the standard message.` : `**${s.label}** is no longer set.`)
    : op === 'set' ? `**${s.label}** → ${now == null ? 'not set' : shown(now)}`
    : `${op === 'add' ? 'Added' : 'Removed'} ${values.map(id => mention(s, id)).join(', ')}.\n**${s.label}**: ${(now ?? []).length || 'none'}`;
  return saved(op === 'clear' ? '✅ Setting cleared' : '✅ Setting saved', line, after, quests);
}

export async function setMode(ctx, mode) {
  await friendly(() => ctx.store.setMode(ctx.guildId, mode, ctx.userId, { quests: ctx.quests }));
  await ctx.onChange?.(ctx.guildId);
  return mode === 'live' ? card({ title: '🟢 The Ledger is live', description: 'In-character posts now earn AP, and character and staff commands are on.', tone: 'success' })
    : card({ title: '⚪ The Ledger is off', description: 'The Ledger now ignores this server. Saved AP and characters are kept.', tone: 'neutral' });
}

const withNotes = (head, notes) => { if (notes.length) head.fields.push({ name: '⚠️ Worth a look', value: notes.join('\n').slice(0, 1024) }); return head; };
// The approval DM form was submitted: save it and show what players will see.
export async function saveApprovalForm(ctx, fields, client) {
  const { value, notes } = readApprovalForm(fields, ctx.guild);
  const config = await friendly(() => ctx.store.set(ctx.guildId, 'approval_dm', value, ctx.userId));
  await ctx.onChange?.(ctx.guildId);
  return [withNotes(saved('✅ Approval DM saved', 'Players get this when their character is approved. Here\u2019s how it looks for a character named Lira Moonclaw (the real one also links their review thread):', config, ctx.quests), notes),
    await approvalPreview(client, ctx.guildId, config.settings, ctx.userId)];
}
// The welcome or goodbye form was submitted. member: the admin, shown in the preview.
export async function saveGreetingForm(ctx, kind, fields, member) {
  const { guild, guildId } = ctx, x = GREETINGS[kind], { value, notes } = readGreetingForm(kind, fields, guild);
  const config = await friendly(() => ctx.store.set(guildId, x.message, value, ctx.userId));
  await ctx.onChange?.(guildId);
  return [withNotes(saved(`✅ ${x.label} saved`, `${greetingState(kind, config, guild, guild?.members?.me, ctx.memberEvents)}\nHere\u2019s how it looks, as if it were for you:`, config, ctx.quests), notes),
    greetingPreview(kind, { member, guild, settings: config.settings })];
}
