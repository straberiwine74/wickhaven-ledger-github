// /ledger-setup: server admins assign the Ledger's channels and roles and turn it
// on or off for their server (multi-server Step 5). Only Administrators and
// members with Manage Server can use it; staff roles cannot.
// Every change is saved through GuildConfigStore, which records who changed what.
import { PermissionFlagsBits as P } from 'discord.js';
import { SETTINGS, SETTING, GROUPS, MODES, missingForMode, SettingError } from './guild-settings.js';
import { UserError } from './admin.js';
import { missingReviewPermissions } from './review-posts.js';
import { card, message, clean } from './ui.js';
import { approvalPreview, readApprovalForm } from './approval-welcome.js';
import { GREETINGS, INTENT_HELP, greetingPreview, readGreetingForm } from './greetings.js';

const visible = quests => SETTINGS.filter(s => quests || !s.quests);
const choices = (list) => list.map(s => ({ name: s.label, value: s.key }));
const ALL_CHANNEL_TYPES = [0, 4, 5, 15];
const GATHERING = { hunting: 'hunting_channel', mining: 'mining_channel' };
const GATHERING_CHOICES = [{ name: 'Hunting', value: 'hunting' }, { name: 'Mining', value: 'mining' }];

// Built per server so quest settings only appear where quests are on.
export function setupCommand({ quests = false } = {}) {
  const list = visible(quests);
  const channelSettings = list.filter(s => s.type === 'channel' && !s.command), roleSettings = list.filter(s => s.type === 'role'), textSettings = list.filter(s => s.type === 'text' && !s.command);
  const valueSettings = list.filter(s => s.type === 'number' || s.type === 'choice');
  const rewardSettings = valueSettings.filter(s => s.group === 'RP rewards'), optionSettings = valueSettings.filter(s => s.group !== 'RP rewards');
  const setting = (from, description = 'Which setting') => ({ type: 3, name: 'setting', description, required: true, choices: choices(from) });
  return {
    name: 'ledger-setup', description: 'Admins: set up the Ledger for this server', default_member_permissions: String(P.ManageGuild), dm_permission: false,
    options: [
      { type: 1, name: 'view', description: 'See every Ledger setting and what still needs setting up' },
      { type: 1, name: 'check', description: 'Check the Ledger\u2019s permissions in this server' },
      { type: 1, name: 'channel', description: 'Assign a channel to a Ledger setting', options: [setting(channelSettings), { type: 7, name: 'channel', description: 'Channel, forum or category', required: true, channel_types: ALL_CHANNEL_TYPES }] },
      { type: 1, name: 'role', description: 'Assign a role to a Ledger setting', options: [setting(roleSettings), { type: 8, name: 'role', description: 'Role', required: true }] },
      { type: 1, name: 'staff-add', description: 'Let a role use Ledger staff commands', options: [{ type: 8, name: 'role', description: 'Staff role', required: true }] },
      { type: 1, name: 'staff-remove', description: 'Remove a role from Ledger staff', options: [{ type: 8, name: 'role', description: 'Staff role', required: true }] },
      { type: 1, name: 'exclude-add', description: 'Stop a channel or whole category from earning AP', options: [{ type: 7, name: 'channel', description: 'Channel, forum or category', required: true, channel_types: ALL_CHANNEL_TYPES }] },
      { type: 1, name: 'exclude-remove', description: 'Let an excluded channel or category earn AP again', options: [{ type: 7, name: 'channel', description: 'Channel, forum or category', required: true, channel_types: ALL_CHANNEL_TYPES }] },
      { type: 1, name: 'gathering-add', description: 'Add a hunting or mining channel (or a whole category)', options: [{ type: 3, name: 'kind', description: 'Hunting or mining', required: true, choices: GATHERING_CHOICES }, { type: 7, name: 'channel', description: 'Channel or category', required: true, channel_types: [0, 4, 5] }] },
      { type: 1, name: 'gathering-remove', description: 'Remove a hunting or mining channel or category', options: [{ type: 3, name: 'kind', description: 'Hunting or mining', required: true, choices: GATHERING_CHOICES }, { type: 7, name: 'channel', description: 'Channel or category', required: true, channel_types: [0, 4, 5] }] },
      { type: 1, name: 'text', description: 'Set the display name or directory template link', options: [setting(textSettings), { type: 3, name: 'value', description: 'New value', required: true, max_length: 200 }] },
      { type: 1, name: 'rewards', description: 'Set an RP XP number or option', options: [setting(rewardSettings), { type: 3, name: 'value', description: 'New value, e.g. 0.08, 1000, on, sunday, or default', required: true, max_length: 20 }] },
      { type: 1, name: 'option', description: 'Set a scene, alert, ticket or weather option', options: [setting(optionSettings), { type: 3, name: 'value', description: 'New value, e.g. 24, lock, desert, or default', required: true, max_length: 20 }] },
      { type: 1, name: 'clear', description: 'Unset a Ledger setting', options: [setting(list.filter(s => !valueSettings.includes(s) && s.type !== 'form' && !s.command), 'Setting to clear')] },
      { type: 1, name: 'approval-dm', description: 'Write the DM players get when their character is approved', options: [{ type: 3, name: 'action', description: 'Edit opens a form with the current message', required: true, choices: [{ name: 'Edit', value: 'edit' }, { name: 'Preview', value: 'preview' }, { name: 'Reset to the standard message', value: 'reset' }] }] },
      ...Object.entries(GREETINGS).map(([kind, x]) => ({ type: 1, name: kind, description: `Message posted when someone ${x.when}`, options: [
        { type: 3, name: 'action', description: 'Edit opens a form', required: true, choices: [{ name: 'Edit', value: 'edit' }, { name: 'Preview', value: 'preview' }, { name: 'Set channel', value: 'channel' }, { name: 'Turn off', value: 'off' }, { name: 'Reset', value: 'reset' }] },
        { type: 7, name: 'channel', description: 'Where to post it', required: false, channel_types: [0, 5] }] })),
      { type: 1, name: 'events', description: 'Set where events post and who can host', options: [
        { type: 7, name: 'channel', description: 'Turns events on here', required: false, channel_types: [0, 5] },
        { type: 8, name: 'add_host', description: 'Role that can host', required: false },
        { type: 8, name: 'remove_host', description: 'Take hosting away', required: false },
        { type: 3, name: 'timezone', description: 'e.g. America/Chicago', required: false, max_length: 60 },
        { type: 5, name: 'turn_off', description: 'Turn events off', required: false }] },
      { type: 1, name: 'mode', description: 'Turn the Ledger on (live) or off for this server', options: [{ type: 3, name: 'value', description: 'off or live', required: true, choices: MODES.map(m => ({ name: m, value: m })) }] }
    ]
  };
}

export const canSetup = interaction => Boolean(interaction.memberPermissions?.has(P.Administrator) || interaction.memberPermissions?.has(P.ManageGuild));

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

export function setupView(config, guild, me, { quests = false } = {}) {
  const list = visible(quests);
  const missing = missingForMode(config, 'live', { quests });
  const fields = GROUPS.filter(g => list.some(s => s.group === g)).map(g => ({
    name: g, value: list.filter(s => s.group === g).map(s => settingStatus(s, config.settings[s.key], guild, me, config.mode)).join('\n')
  }));
  const state = config.mode === 'live' ? '🟢 **Live.** AP, characters and staff tools are on.'
    : missing.length ? `⚪ **Off.** Set ${missing.map(k => `**${SETTING[k].label}**`).join(', ')}, then run \`/ledger-setup mode live\`.`
    : '⚪ **Off.** Everything required is set. Run `/ledger-setup check`, then `/ledger-setup mode live`.';
  return message(card({ title: `⚙️ Ledger setup: ${clean(guild?.name ?? 'this server')}`, description: `${state}\n✅ set · ⚠️ needs attention · ❌ required · ➖ optional`, tone: config.mode === 'live' ? 'success' : 'info', fields, footer: 'Change a setting with /ledger-setup channel, role, text, rewards, option, welcome, goodbye, events or clear' }));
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
    description: problems.length ? 'Fix these, then run `/ledger-setup check` again.' : config.mode === 'live' ? 'Everything checks out.' : 'Everything checks out. Turn it on with `/ledger-setup mode live`.',
    tone: problems.length ? 'warning' : 'success',
    fields: [...(problems.length ? [{ name: 'To fix', value: problems.map(p => `• ${p}`).join('\n') }] : []), ...(good.length ? [{ name: 'Working', value: good.map(g => `• ${g}`).join('\n') }] : [])]
  }));
}

const saved = (title, description, config, quests) => {
  const missing = missingForMode(config, 'live', { quests });
  return message(card({ title, description, tone: 'success', fields: config.mode !== 'live' && missing.length ? [{ name: 'Still needed to go live', value: missing.map(k => SETTING[k].label).join(', ') }] : [] }));
};

// Whether a welcome or goodbye will really post, and what's stopping it.
function greetingState(kind, config, guild, me, memberEvents) {
  const x = GREETINGS[kind], id = config.settings[x.channel];
  if (!id) return `➖ It\u2019s **off**. Turn it on with \`/ledger-setup ${kind} action:Set channel channel:\`.`;
  const status = settingStatus(SETTING[x.channel], id, guild, me, config.mode);
  if (status.startsWith('⚠️')) return status;
  if (!memberEvents) return `⚠️ ${INTENT_HELP}`;
  if (config.mode !== 'live') return `⚪ It will post in <#${id}> once the Ledger is live in this server.`;
  return `🟢 It posts in <#${id}> whenever someone ${x.when}.`;
}

// store: GuildConfigStore. onChange(guildId): rebuilds the server's runtime after a save.
export async function handleSetup(interaction, { store, quests = false, onChange, memberEvents = true }) {
  if (!canSetup(interaction)) throw new UserError('Only administrators or members with Manage Server can change the Ledger\u2019s setup.');
  const g = interaction.guildId, who = interaction.user.id, guild = interaction.guild, me = guild?.members?.me;
  const sub = interaction.options.getSubcommand();
  let config = await store.get(g);
  if (sub === 'view') return setupView(config, guild, me, { quests });
  if (sub === 'check') return setupCheck(config, guild, me, { quests, memberEvents });
  const key = ['channel', 'role', 'text', 'rewards', 'option', 'clear'].includes(sub) ? interaction.options.getString('setting', true) : null;
  const s = key ? SETTING[key] : null;
  if (key && (!s || (s.quests && !quests))) throw new UserError('That setting isn\u2019t available in this server.');
  let result;
  try {
    if (sub === 'channel') {
      if (s.type !== 'channel') throw new UserError(`${s.label} isn\u2019t a channel setting.`);
      const ch = interaction.options.getChannel('channel', true);
      if (!s.channelTypes.includes(ch.type)) throw new UserError(`${s.label} needs ${s.channelTypes.includes(15) && !s.channelTypes.includes(0) ? 'a forum' : s.channelTypes.includes(15) ? 'a text channel or forum' : 'a text channel'}.`);
      config = await store.set(g, key, ch.id, who);
      result = saved('✅ Setting saved', `**${s.label}** → <#${ch.id}>`, config, quests);
    } else if (sub === 'role') {
      if (s.type !== 'role') throw new UserError(`${s.label} isn\u2019t a role setting.`);
      const role = interaction.options.getRole('role', true);
      if (role.id === g || role.managed) throw new UserError('Choose a normal role, not @everyone or a bot\u2019s role.');
      config = await store.set(g, key, role.id, who);
      result = saved('✅ Setting saved', `**${s.label}** → <@&${role.id}>`, config, quests);
    } else if (sub === 'staff-add' || sub === 'staff-remove') {
      const role = interaction.options.getRole('role', true);
      if (role.id === g || role.managed) throw new UserError('Choose a normal role, not @everyone or a bot\u2019s role.');
      const current = config.settings.staff_roles ?? [];
      const next = sub === 'staff-add' ? [...new Set([...current, role.id])] : current.filter(id => id !== role.id);
      config = await store.set(g, 'staff_roles', next, who);
      result = saved('✅ Staff roles updated', `${sub === 'staff-add' ? 'Added' : 'Removed'} <@&${role.id}>.\nStaff roles: ${(config.settings.staff_roles ?? []).map(id => `<@&${id}>`).join(', ') || 'none (Administrators only)'}`, config, quests);
    } else if (sub === 'exclude-add' || sub === 'exclude-remove') {
      const ch = interaction.options.getChannel('channel', true);
      const current = config.settings.ap_excluded ?? [];
      const next = sub === 'exclude-add' ? [...new Set([...current, ch.id])] : current.filter(id => id !== ch.id);
      config = await store.set(g, 'ap_excluded', next, who);
      result = saved('✅ No-AP list updated', `${sub === 'exclude-add' ? `<#${ch.id}> no longer earns AP${ch.type === 4 ? ', nor does anything in that category' : ''}.` : `<#${ch.id}> can earn AP again.`}\nNo-AP entries: ${(config.settings.ap_excluded ?? []).length}`, config, quests);
    } else if (sub === 'gathering-add' || sub === 'gathering-remove') {
      const kind = interaction.options.getString('kind', true), gk = GATHERING[kind];
      if (!gk) throw new UserError('Choose hunting or mining.');
      const ch = interaction.options.getChannel('channel', true);
      if (!SETTING[gk].channelTypes.includes(ch.type)) throw new UserError(`${SETTING[gk].label} need a text channel or a category.`);
      const current = [config.settings[gk] ?? []].flat();
      if (sub === 'gathering-remove' && !current.includes(ch.id)) throw new UserError(`<#${ch.id}> isn\u2019t in ${SETTING[gk].label}.`);
      const next = sub === 'gathering-add' ? [...new Set([...current, ch.id])] : current.filter(id => id !== ch.id);
      config = await store.set(g, gk, next, who);
      const list = [config.settings[gk] ?? []].flat();
      const cmd = kind === 'hunting' ? '`!hunt end`' : '`!mine`';
      result = saved(`✅ ${SETTING[gk].label} updated`, `${sub === 'gathering-add' ? `${cmd} in <#${ch.id}>${ch.type === 4 ? ' (and every channel in that category)' : ''} now earns daily gathering AP.` : `<#${ch.id}> no longer earns ${kind} AP.`}\n${SETTING[gk].label}: ${list.map(id => `<#${id}>`).join(', ') || `none (${kind} AP is off)`}`, config, quests);
    } else if (sub === 'text') {
      if (s.type !== 'text') throw new UserError(`${s.label} isn\u2019t a text setting.`);
      config = await store.set(g, key, interaction.options.getString('value', true), who);
      result = saved('✅ Setting saved', `**${s.label}** → ${clean(config.settings[key])}`, config, quests);
    } else if (sub === 'rewards' || sub === 'option') {
      if ((s.type !== 'number' && s.type !== 'choice') || (sub === 'rewards') !== (s.group === 'RP rewards')) throw new UserError(sub === 'rewards' ? `${s.label} isn\u2019t an RP XP setting.` : `${s.label} isn\u2019t a scene, alert, ticket or weather option.`);
      const value = interaction.options.getString('value', true).trim();
      const reset = value.toLowerCase() === 'default';
      config = await store.set(g, key, reset ? null : value, who);
      result = saved('✅ Setting saved', reset ? `**${s.label}** is back to its default (${s.default}).` : `**${s.label}** → ${clean(config.settings[key])}`, config, quests);
    } else if (sub === 'clear') {
      config = await store.clear(g, key, who);
      result = saved('✅ Setting cleared', s.default !== undefined ? `**${s.label}** is back to its default (${s.default}).` : `**${s.label}** is no longer set.`, config, quests);
    } else if (sub === 'approval-dm') {
      const action = interaction.options.getString('action', true);
      if (action === 'preview') return message([card({ title: '👀 Approval DM preview', description: `This is the ${config.settings.approval_dm ? 'custom' : 'standard'} message, shown for a character named Lira Moonclaw. The real one also links the player\u2019s review thread.`, tone: 'info' }), await approvalPreview(interaction.client, g, config.settings, who)]);
      if (action !== 'reset') throw new UserError('Choose Edit, Preview or Reset.');
      config = await store.clear(g, 'approval_dm', who);
      result = saved('✅ Approval DM reset', 'Players get the standard message again, built from this server\u2019s channels and roles.', config, quests);
    } else if (Object.hasOwn(GREETINGS, sub)) {
      const x = GREETINGS[sub], action = interaction.options.getString('action', true);
      const state = () => greetingState(sub, config, guild, me, memberEvents);
      const look = () => greetingPreview(sub, { member: interaction.member, guild, settings: config.settings });
      if (action === 'preview') return message([card({ title: `👀 ${x.label} preview`, description: `This is the ${config.settings[x.message] ? 'custom' : 'standard'} message, shown as if it were for you.\n${state()}`, tone: 'info' }), look()]);
      if (action === 'channel') {
        const ch = interaction.options.getChannel('channel');
        if (!ch) throw new UserError('Pick a channel too, in the **channel** option.');
        if (!SETTING[x.channel].channelTypes.includes(ch.type)) throw new UserError(`${SETTING[x.channel].label} needs a text channel.`);
        config = await store.set(g, x.channel, ch.id, who);
        const head = saved(`✅ ${SETTING[x.channel].label} saved`, `${state()}\nHere\u2019s how it looks:`, config, quests).embeds[0];
        result = message([head, look()]);
      } else if (action === 'off') {
        config = await store.clear(g, x.channel, who);
        result = saved(`✅ ${x.label} turned off`, `Nothing posts when someone ${x.when}. Your wording is kept.`, config, quests);
      } else if (action === 'reset') {
        config = await store.clear(g, x.message, who);
        result = message([saved(`✅ ${x.label} reset`, `It\u2019s back to the standard message.\n${state()}`, config, quests).embeds[0], look()]);
      } else throw new UserError('Choose Edit, Preview, Set channel, Turn off or Reset.');
    } else if (sub === 'events') {
      const ch = interaction.options.getChannel('channel'), add = interaction.options.getRole('add_host'), remove = interaction.options.getRole('remove_host'), zone = interaction.options.getString('timezone'), off = interaction.options.getBoolean('turn_off');
      if (off && ch) throw new UserError('Pick a channel or turn events off, not both.');
      if (ch && !SETTING.event_channel.channelTypes.includes(ch.type)) throw new UserError('Event channel needs a text channel.');
      if (add && (add.id === g || add.managed)) throw new UserError('Choose a normal role, not @everyone or a bot\u2019s role.');
      const changes = {}, hosts = config.settings.event_host_roles ?? [];
      if (ch) changes.event_channel = ch.id;
      if (off) changes.event_channel = null;
      if (zone) changes.event_timezone = zone;
      if (add || remove) changes.event_host_roles = [...new Set([...hosts, ...(add ? [add.id] : [])])].filter(id => id !== remove?.id);
      const changed = Object.keys(changes).length > 0;
      if (changed) config = await store.update(g, changes, who);
      const on = config.settings.event_channel;
      result = saved(changed ? '✅ Events updated' : '📅 Events', `${on ? '🟢 Events are **on**. Hosts post them with `/ledger-event create`.' : '➖ Events are **off**. Turn them on with `/ledger-setup events channel:`.'}\n${SETTINGS.filter(x => x.group === 'Events').map(x => settingStatus(x, config.settings[x.key], guild, me, config.mode)).join('\n')}\nStaff can always host.`, config, quests);
      if (!changed) return result;
    } else if (sub === 'mode') {
      const mode = interaction.options.getString('value', true);
      config = await store.setMode(g, mode, who, { quests });
      result = message(card({ title: mode === 'live' ? '🟢 The Ledger is live' : '⚪ The Ledger is off', description: mode === 'live' ? 'In-character posts now earn AP, and character and staff commands are on. Run `/ledger-setup check` if anything doesn\u2019t work.' : 'The Ledger now ignores this server. Saved AP and characters are kept.', tone: mode === 'live' ? 'success' : 'neutral' }));
    } else throw new UserError('Unknown setup command.');
  } catch (e) { if (e instanceof SettingError) throw new UserError(e.message); throw e; }
  await onChange?.(g);
  return result;
}

// The approval DM form was submitted: save it and show what players will see.
export async function saveApprovalForm(interaction, { store, quests = false, onChange }) {
  if (!canSetup(interaction)) throw new UserError('Only administrators or members with Manage Server can change the Ledger\u2019s setup.');
  const g = interaction.guildId, who = interaction.user.id;
  const { value, notes } = readApprovalForm(interaction.fields, interaction.guild);
  let config;
  try { config = await store.set(g, 'approval_dm', value, who); }
  catch (e) { if (e instanceof SettingError) throw new UserError(e.message); throw e; }
  await onChange?.(g);
  const head = saved('✅ Approval DM saved', 'Players get this when their character is approved. Here\u2019s how it looks for a character named Lira Moonclaw (the real one also links their review thread):', config, quests).embeds[0];
  if (notes.length) head.fields.push({ name: '⚠️ Worth a look', value: notes.join('\n').slice(0, 1024) });
  return message([head, await approvalPreview(interaction.client, g, config.settings, who)]);
}

// The welcome or goodbye form was submitted. channelId: the channel picked along with Edit, if any.
export async function saveGreetingForm(interaction, { kind, channelId = null }, { store, quests = false, onChange, memberEvents = true }) {
  if (!canSetup(interaction)) throw new UserError('Only administrators or members with Manage Server can change the Ledger\u2019s setup.');
  const g = interaction.guildId, guild = interaction.guild, x = GREETINGS[kind];
  const { value, notes } = readGreetingForm(kind, interaction.fields, guild);
  let config;
  try { config = await store.update(g, { [x.message]: value, ...(channelId ? { [x.channel]: channelId } : {}) }, interaction.user.id); }
  catch (e) { if (e instanceof SettingError) throw new UserError(e.message); throw e; }
  await onChange?.(g);
  const head = saved(`✅ ${x.label} saved`, `${greetingState(kind, config, guild, guild?.members?.me, memberEvents)}\nHere\u2019s how it looks, as if it were for you:`, config, quests).embeds[0];
  if (notes.length) head.fields.push({ name: '⚠️ Worth a look', value: notes.join('\n').slice(0, 1024) });
  return message([head, greetingPreview(kind, { member: interaction.member, guild, settings: config.settings })]);
}
