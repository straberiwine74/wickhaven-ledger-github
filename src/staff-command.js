// AP corrections: what the AP buttons in the /ledger-staff panel (staff-panel.js) do. The panel checks
// the staff role before calling anything here. Each returns a card.
import { serverDay } from './activity.js';
import { card, message, clean } from './ui.js';

// Posts an AP correction to the staff log. Returns a line for the moderator if it couldn't be posted.
async function logAP(ledger, r, { playerId, moderatorId, reason }, title, fields) {
  if (r.duplicate) return '';
  try { await ledger.staffNotice(message(card({ title, description: `<@${playerId}> • by <@${moderatorId}>`, tone: 'neutral', fields: [...fields, { name: 'Reason', value: clean(reason) }] }))); return ''; }
  catch { return '\n⚠️ Saved, but the staff log couldn\u2019t be posted.'; }
}
// base: { playerId, moderatorId, requestId, reason }
export async function creditWords(ledger, guildId, { words, ...base }) {
  const r = await ledger.adjustWords({ guildId, ...base, words });
  const fields = [{ name: 'AP earned', value: `+${r.awarded}`, inline: true }, { name: 'Today', value: `${r.before_ap} → **${r.after_ap}** / 4 AP`, inline: true }, { name: 'Toward next AP', value: `${r.remainder} / 300 words`, inline: true }];
  const log = await logAP(ledger, r, base, `✍️ Word credit: +${words} words`, [...fields, ...(r.capped ? [{ name: 'Daily cap', value: 'Already at 4 AP, so these words didn\u2019t count.' }] : [])]);
  return card({ title: `✍️ Word credit ${r.duplicate ? 'already recorded' : 'saved'}`, description: `<@${base.playerId}> • **+${words}** words, counted like regular writing. The reason and your moderator ID are recorded.${log}`, tone: r.duplicate ? 'neutral' : 'success', fields: [...fields,
    ...(r.capped ? [{ name: 'Daily cap', value: 'They were already at 4 AP today, so these words didn\u2019t count. Credit them tomorrow, or use **Adjust AP** for an earlier day.' }] : [])] });
}
// day: YYYY-MM-DD, or blank for today (UTC).
export async function adjustAP(ledger, guildId, { change, day, ...base }) {
  day = day || serverDay(new Date());
  const r = await ledger.adjust({ guildId, ...base, delta: change, day });
  const log = await logAP(ledger, r, base, `⚖️ AP adjusted: ${change > 0 ? '+' : ''}${change}`, [{ name: 'Day', value: day, inline: true }, { name: 'Daily AP', value: `${r.before_ap} → **${r.after_ap}**`, inline: true }]);
  return card({ title: `⚖️ AP adjustment ${r.duplicate ? 'already recorded' : 'saved'}`, description: `<@${base.playerId}>\nTotal AP and active days reflect this correction. The reason and your moderator ID are recorded.${log}`, tone: r.duplicate ? 'neutral' : 'success', fields: [
    { name: 'Day', value: day, inline: true }, { name: 'Daily AP', value: `${r.before_ap} → **${r.after_ap}**`, inline: true },
    { name: 'Note', value: 'This adjusts AP only. Unfinished words are unchanged, and the source writing may still earn credit later.' }] });
}
export async function apHistory(ledger, guildId, playerId) {
  const rows = await ledger.audit(guildId, playerId), signed = n => `${n > 0 ? '+' : ''}${n}`;
  return card({ title: '⚖️ AP adjustment history', description: rows.length ? `<@${playerId}> • most recent first` : `No AP adjustments recorded for <@${playerId}>.`, tone: 'info',
    fields: rows.map(r => ({ name: `${r.day} • ${r.words ? `+${r.words} words (${signed(r.delta)} AP)` : `${signed(r.delta)} AP`} (${r.before_ap} → ${r.after_ap})`, value: `${clean(r.reason)}\nModerator: <@${r.moderator_id}>` })) });
}
