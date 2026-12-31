// /ledger-staff: every staff tool in one command, grouped as character, ap, xp and weather.
// Discord hides it from everyone but administrators (default_member_permissions '0') until a server
// opens it up under Integrations. The staff role check below always runs as well.
import { UserError, staffAllowed } from './admin.js';
import { serverDay } from './activity.js';
import { characterOptions, handleCharacterStaff } from './character-commands.js';
import { xpAdjustOption, adjustXP } from './rpxp.js';
import { weatherOptions, handleWeatherStaff, weatherOn } from './weather.js';
import { serverSettings } from './guild-settings.js';
import { card, message, clean } from './ui.js';

const text = (name, description, required, max_length) => ({ type: 3, name, description, required, max_length });
const player = description => ({ type: 6, name: 'player', description, required: true });
const apOptions = [
  { type: 1, name: 'adjust', description: 'Adjust a player\u2019s AP with a recorded reason', options: [
    player('Player to adjust'), text('reason', 'Reason for the correction; no sensitive scene text', true, 300),
    { type: 4, name: 'change', description: 'AP to add or remove, -4 through +4 (use this OR words)', required: false, min_value: -4, max_value: 4 },
    { type: 4, name: 'words', description: 'Words to credit toward AP, e.g. a held post (use this OR change; counts today)', required: false, min_value: 1, max_value: 3000 },
    text('day', 'AP changes only: YYYY-MM-DD; defaults to today (UTC)', false, 10)] },
  { type: 1, name: 'history', description: 'Review a player\u2019s recent AP adjustments', options: [player('Player to review')] }
];
const group = (name, description, options) => ({ type: 2, name, description, options });

export function staffCommandFor(settings = {}) {
  return { name: 'ledger-staff', description: 'Staff: character reviews, AP, RP XP and weather', default_member_permissions: '0', dm_permission: false, options: [
    group('character', 'Character submissions and slots', characterOptions),
    group('ap', 'AP corrections', apOptions),
    group('xp', 'RP XP corrections', [xpAdjustOption]),
    ...(weatherOn(settings) ? [group('weather', 'Weather for story events', weatherOptions)] : [])] };
}

// weather: { store, name, report(payload), refreshPost(day) }
export async function handleStaff(interaction, ledger, guildId, { weather } = {}) {
  const settings = await serverSettings(ledger, guildId);
  const member = await interaction.guild.members.fetch(interaction.user.id);
  if (!staffAllowed(member, settings.staff_roles ?? [])) throw new UserError('Only administrators or configured moderator roles can use this command.');
  const area = interaction.options.getSubcommandGroup(), action = interaction.options.getSubcommand();
  if (area === 'weather') {
    if (!weatherOn(settings) || !weather) throw new UserError('Weather is off in this server. An administrator can set its channel in `/ledger-admin` → **Weather**.');
    return handleWeatherStaff(interaction, action, guildId, { ...weather, settings });
  }
  const target = interaction.options.getUser('player', true);
  if (target.bot) throw new UserError('Choose a player, not a bot.');
  if (area === 'character') return handleCharacterStaff(interaction, action, ledger, guildId, { player: target, settings });
  if (area === 'xp' && action === 'adjust') return adjustXP(interaction, ledger, guildId, target);
  if (area === 'ap' && action === 'adjust') return adjustAP(interaction, ledger, guildId, target);
  if (area === 'ap' && action === 'history') return apHistory(ledger, guildId, target);
  throw new UserError('Unknown command.');
}

// Posts an AP correction to the staff log. Returns a line for the moderator if it couldn't be posted.
async function logAP(ledger, r, { playerId, moderatorId, reason }, title, fields) {
  if (r.duplicate) return '';
  try { await ledger.staffNotice(message(card({ title, description: `<@${playerId}> • by <@${moderatorId}>`, tone: 'neutral', fields: [...fields, { name: 'Reason', value: clean(reason) }] }))); return ''; }
  catch { return '\n⚠️ Saved, but the staff log couldn\u2019t be posted.'; }
}
async function adjustAP(interaction, ledger, guildId, target) {
  const base = { guildId, playerId: target.id, moderatorId: interaction.user.id, requestId: interaction.id, reason: interaction.options.getString('reason', true) };
  const change = interaction.options.getInteger('change'), words = interaction.options.getInteger('words');
  if ((change === null) === (words === null)) throw new UserError('Use either `change` (whole AP) or `words` (word credit), not both or neither.');
  if (words !== null) {
    if (interaction.options.getString('day')) throw new UserError('Word credit always counts toward today. Leave `day` empty, or use `change` for an earlier day.');
    const r = await ledger.adjustWords({ ...base, words });
    const fields = [{ name: 'AP earned', value: `+${r.awarded}`, inline: true }, { name: 'Today', value: `${r.before_ap} → **${r.after_ap}** / 4 AP`, inline: true }, { name: 'Toward next AP', value: `${r.remainder} / 300 words`, inline: true }];
    const log = await logAP(ledger, r, base, `✍️ Word credit: +${words} words`, [...fields, ...(r.capped ? [{ name: 'Daily cap', value: 'Already at 4 AP, so these words didn\u2019t count.' }] : [])]);
    return message(card({ title: `✍️ Word credit ${r.duplicate ? 'already recorded' : 'saved'}`, description: `<@${target.id}> • **+${words}** words, counted like regular writing. The reason and your moderator ID are recorded.${log}`, tone: r.duplicate ? 'neutral' : 'success', fields: [...fields,
      ...(r.capped ? [{ name: 'Daily cap', value: 'They were already at 4 AP today, so these words didn\u2019t count. Credit them tomorrow, or use `change` for an earlier day.' }] : [])] }));
  }
  const day = interaction.options.getString('day') ?? serverDay(new Date());
  const r = await ledger.adjust({ ...base, delta: change, day });
  const log = await logAP(ledger, r, base, `⚖️ AP adjusted: ${change > 0 ? '+' : ''}${change}`, [{ name: 'Day', value: day, inline: true }, { name: 'Daily AP', value: `${r.before_ap} → **${r.after_ap}**`, inline: true }]);
  return message(card({ title: `⚖️ AP adjustment ${r.duplicate ? 'already recorded' : 'saved'}`, description: `<@${target.id}>\nTotal AP and active days reflect this correction. The reason and your moderator ID are recorded.${log}`, tone: r.duplicate ? 'neutral' : 'success', fields: [
    { name: 'Day', value: day, inline: true }, { name: 'Daily AP', value: `${r.before_ap} → **${r.after_ap}**`, inline: true },
    { name: 'Note', value: 'This adjusts AP only. Unfinished words are unchanged, and the source writing may still earn credit later.' }] }));
}
async function apHistory(ledger, guildId, target) {
  const rows = await ledger.audit(guildId, target.id), signed = n => `${n > 0 ? '+' : ''}${n}`;
  return message(card({ title: '⚖️ AP adjustment history', description: rows.length ? `<@${target.id}> • most recent first` : `No AP adjustments recorded for <@${target.id}>.`, tone: 'info',
    fields: rows.slice(0, 20).map(r => ({ name: `${r.day} • ${r.words ? `+${r.words} words (${signed(r.delta)} AP)` : `${signed(r.delta)} AP`} (${r.before_ap} → ${r.after_ap})`, value: `${clean(r.reason)}\nModerator: <@${r.moderator_id}>` })) }));
}
