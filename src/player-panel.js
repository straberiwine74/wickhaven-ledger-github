// /ledger: a player's private panel. It opens on their AP, characters and RP XP, and buttons
// lead to everything they manage themselves. Every page and action works only on the account
// of the person clicking. customIds start with "me:".
import { UserError } from './admin.js';
import { card, message, notice, clean, fitLines } from './ui.js';
import { settingValue } from './guild-settings.js';
import { submitCharacter, publishCharacter, resubmitCharacter, respecCharacter, retireCharacter, formatSlots, characterLine } from './character-commands.js';
import { claimXP, cancelXP, xpOverview, rpxpRules } from './rpxp.js';
import { alertsOn, alertList, addAlert, removeAlert } from './alerts.js';
import { sceneState, sceneLink } from './scenes.js';
import { EPHEMERAL, row, button, linkButton, option, menu, form, pageOf, pager, keyOf, isPanel, typedBack, fitEmbeds } from './panel.js';

export const WIKI_URL = 'https://straberiwine74.github.io/wickhaven-ledger-github/the-ledger.html';
export const ledgerCommand = { name: 'ledger', description: 'Your AP, characters, RP XP, Tuppers and more', dm_permission: false };
export const isPlayerPanel = interaction => isPanel(interaction, 'me:');

const back = (id = 'me:home', label = '◀ Back') => button(id, label);
const quoted = s => `\`${JSON.stringify(s)}\``;

// ctx: { ledger, guildId, settings, birthdays, guild } and playerId (always the person clicking).
async function home({ ledger, guildId, settings, birthdays, playerId }) {
  if (ledger.settle) await ledger.settle(guildId, playerId);
  const xpOn = rpxpRules(settings).on;
  const [s, slots, banks, scenes] = await Promise.all([ledger.status(guildId, playerId), ledger.characters.slots(guildId, playerId),
    xpOn ? ledger.rpxp.banks(guildId, playerId) : [], ledger.scenes.forPlayer(guildId, playerId)]);
  const opts = { turnHours: settingValue(settings, 'scene_turn_hours'), staleDays: settingValue(settings, 'scene_stale_days') };
  const waiting = scenes.filter(x => sceneState(x, Date.now(), opts).find(p => p.playerId === playerId)?.isTurn);
  const banked = banks.reduce((n, b) => n + b.banked, 0);
  const embed = card({ title: '📒 Your Ledger', description: 'Only you can see this. Pick a button to manage something.', tone: 'info', fields: [
    { name: 'AP today', value: `**${s.today}** / 4`, inline: true }, { name: 'Total AP', value: `**${s.total}**`, inline: true }, { name: 'Active days', value: `**${s.active_days}**`, inline: true },
    { name: 'Words toward next AP', value: `${s.remainder} / 300`, inline: true }, { name: 'Character slots', value: `**${slots.approved}** / ${slots.unlocked} used`, inline: true },
    ...(xpOn ? [{ name: 'Banked RP XP', value: `**${(Math.round(banked * 100) / 100).toLocaleString('en-US')}**`, inline: true }] : []),
    { name: '⏳ Held AP', value: s.held ? `**${s.held}** quest AP earned at the daily cap. It\u2019s added on your next day with room.` : 'None', inline: !s.held },
    { name: `🎭 Scenes waiting on you (${waiting.length})`, value: waiting.length ? fitLines(waiting.map(x => `• [${clean(x.title)}](${sceneLink(x)})`)) : 'None' }
  ], footer: 'AP resets at midnight UTC' });
  return { embeds: [embed], components: [
    row(button('me:chars:0', 'Characters', 'primary', { emoji: { name: '🧙' } }), button('me:xp:0', 'Claim XP', 'primary', { emoji: { name: '🎟️' } }), button('me:tups:0', 'Tuppers', 'primary', { emoji: { name: '🏷️' } })),
    row(alertsOn(settings) && button('me:alerts', 'Alerts', 'secondary', { emoji: { name: '🔔' } }), birthdays && button('me:bday', 'Birthday', 'secondary', { emoji: { name: '🎂' } }), button('me:help', 'Help', 'secondary', { emoji: { name: '❓' } }))] };
}

// ---- Characters ----
const charKey = c => keyOf(c.name_key);
async function findCharacter({ ledger, guildId, playerId }, key) {
  const c = (await ledger.characters.list(guildId, playerId)).find(x => charKey(x) === key);
  if (!c) throw new UserError('That character isn\u2019t on your account anymore. Go back and choose again.');
  return c;
}
async function characters({ ledger, guildId, playerId }, page) {
  const all = await ledger.characters.list(guildId, playerId), p = pageOf(all, page);
  const list = card({ title: '🧙 Your characters', description: all.length ? `${all.length} submitted. Choose one below to publish, resubmit, respec or retire it.` : 'No submissions yet. Click **Submit a character** to send one in.', tone: 'info',
    fields: p.items.map(r => ({ name: clean(r.name), value: characterLine(r), inline: r.status !== 'rejected' })) });
  return { embeds: [list, formatSlots(await ledger.characters.slots(guildId, playerId))], components: [
    ...(p.items.length ? [menu('me:charpick', 'Choose a character', p.items.map(c => option(c.name, charKey(c), characterLine(c).split('\n')[0].replace(/\*/g, ''))))] : []),
    pager(p, n => `me:chars:${n}`), row(button('me:submit', 'Submit a character', 'success'), back())].filter(Boolean) };
}
async function character(ctx, key) {
  const c = await findCharacter(ctx, key), is = s => c.status === s;
  const help = [!is('retired') && '**Publish** creates or repairs your review post.', is('rejected') && '**Resubmit** sends it back to staff with the same links and stat set.', is('approved') && '**Respec** asks staff to change parts of this character.', is('approved') && '**Retire** frees the slot. Your record is kept.'].filter(Boolean);
  return { embeds: [card({ title: `🧙 ${clean(c.name)}`, description: characterLine(c), tone: 'info', fields: help.length ? [{ name: 'What you can do', value: help.join('\n') }] : [] })], components: [
    row(!is('retired') && button(`me:publish:${key}`, 'Publish'), is('rejected') && button(`me:resubmit:${key}`, 'Resubmit', 'success'), is('approved') && button(`me:respec:${key}`, 'Respec', 'primary'), is('approved') && button(`me:retire:${key}`, 'Retire', 'danger'), back('me:chars:0'))] };
}
async function retire(ctx, key) {
  const c = await findCharacter(ctx, key);
  return { embeds: [card({ title: `Retire ${clean(c.name)}?`, description: 'How does their story end? The next step asks you to confirm.', tone: 'warning', fields: [
    { name: 'Retired', value: 'They step away from adventuring. Needs two weeks of play since approval.' }, { name: 'Deceased', value: 'They died in play.' }, { name: 'Good to know', value: 'This can\u2019t be undone without staff help.' }] })],
  components: [row(button(`me:fate:${key}:retired`, 'Retired', 'danger'), button(`me:fate:${key}:deceased`, 'Deceased', 'danger'), back(`me:char:${key}`, 'Cancel'))] };
}

// ---- RP XP, Tuppers, alerts, birthday, help ----
async function xp({ ledger, guildId, playerId, settings }, page) {
  const { embed, banks, open, canClaim } = await xpOverview(ledger.rpxp, { guildId, playerId, settings });
  const ready = canClaim ? banks.filter(b => b.banked >= 1) : [];
  // Both menus share one set of page buttons, sized for the longer list.
  const claims = pageOf(ready, page), cancels = pageOf(open, page), longer = claims.pages >= cancels.pages ? claims : cancels;
  return { embeds: [embed], components: [
    ...(claims.items.length ? [menu('me:claim', 'Claim XP for a character', claims.items.map(b => option(b.name, keyOf(b.key), `${b.banked.toLocaleString('en-US')} XP banked`)))] : []),
    ...(cancels.items.length ? [menu('me:cancel', 'Cancel an open claim', cancels.items.map(c => option(`${c.character_name}: ${c.amount} XP`, c.code, `Code ${c.code}`)))] : []),
    pager(longer, n => `me:xp:${n}`), row(open.length > 1 && button('me:cancelall', 'Cancel all claims', 'danger'), back())].filter(Boolean) };
}
async function tuppers({ ledger, guildId, playerId }, page) {
  const rows = await ledger.registrations(guildId, playerId), p = pageOf(rows, page);
  return { embeds: [card({ title: '🏷️ Your registered brackets', description: rows.length ? `${rows.length} registration${rows.length === 1 ? '' : 's'} on your account.` : 'No brackets registered yet. Register the same brackets you use in your Tupper so your writing earns AP.', tone: 'info',
    fields: p.items.map(r => ({ name: clean(r.name), value: `\`${JSON.stringify(r.prefix)}text${JSON.stringify(r.suffix)}\``, inline: true })) })], components: [
    ...(p.items.length ? [menu('me:tuprm', 'Remove a registration', p.items.map(r => option(r.name, keyOf(r.name.trim().toLowerCase()), `${r.prefix}text${r.suffix}`)))] : []),
    pager(p, n => `me:tups:${n}`), row(button('me:tupadd', 'Register brackets', 'success'), back())].filter(Boolean) };
}
function alerts({ ledger, guildId, playerId, settings }) {
  if (!alertsOn(settings)) throw new UserError('Keyword alerts are turned off in this server.');
  const words = ledger.alerts.store.list(guildId, playerId); // 25 at most
  return { embeds: [alertList(ledger.alerts.store, guildId, playerId)], components: [
    ...(words.length ? [menu('me:alertrm', 'Remove a word', words.slice(0, 25).map(w => option(w, keyOf(w))))] : []), row(button('me:alertadd', 'Add a word', 'success'), back())] };
}
const needBirthdays = ctx => { if (!ctx.birthdays) throw new UserError('Birthdays are off in this server.'); return ctx.birthdays; };
async function birthday(ctx) {
  const { saved, embed } = await needBirthdays(ctx).view(ctx.playerId);
  return { embeds: [embed], components: [row(button('me:bdayset', saved ? 'Change birthday' : 'Set birthday', 'success'), saved && button('me:bdayrm', 'Remove', 'danger'), back())] };
}
function help({ settings, birthdays }) {
  const lines = ['**…earn AP?** Write in character with your Tupper. Every 300 words is 1 AP, up to 4 a day.', '**…send in a character?** Characters → Submit a character.', '**…fix a character staff sent back?** Characters → choose it → Resubmit.', '**…change or retire a character?** Characters → choose it → Respec or Retire.',
    '**…get credit for my Tupper posts?** Tuppers → Register brackets, using the same brackets as your Tupper.',
    ...(rpxpRules(settings).on ? ['**…turn RP XP into real XP?** Claim XP → choose a character → paste the command it gives you.'] : []),
    ...(alertsOn(settings) ? ['**…know when someone mentions my character?** Alerts → Add a word.'] : []), ...(birthdays ? ['**…get a birthday shout-out?** Birthday → Set birthday.'] : []),
    '**…track a scene?** Run `/scene join` in its channel or thread.', '**…talk to staff?** Run `/ticket open` if this server uses tickets, or message a Moderator.'];
  return { embeds: [card({ title: '❓ How do I…', description: lines.join('\n\n'), tone: 'info' })], components: [row(linkButton(WIKI_URL, 'Open the wiki'), back())] };
}

// ---- Forms (a form has to be the first reply, so these never defer) ----
const FORMS = {
  submit: async () => form('me:submitted', 'Submit a character', [
    { custom_id: 'name', label: 'Character name', max_length: 80 }, { custom_id: 'sheet', label: 'D&D Beyond character link', max_length: 300, placeholder: 'https://www.dndbeyond.com/characters/…' },
    { custom_id: 'stats', label: 'Link to the message with your stat rolls', max_length: 300, placeholder: 'Right-click the message → Copy Message Link' }, { custom_id: 'set', label: 'Which stat set? 1, 2 or 3', max_length: 1, placeholder: 'React to that set on your roll post too' }]),
  respec: async (ctx, key) => form(`me:respecced:${key}`, `Respec ${(await findCharacter(ctx, key)).name}`, [{ custom_id: 'changes', label: 'What do you want to change, and why?', long: true, min_length: 10, max_length: 1000 }]),
  fate: async (ctx, key, fate) => form(`me:retired:${key}:${fate}`, `${fate === 'deceased' ? 'Deceased' : 'Retire'}: ${(await findCharacter(ctx, key)).name}`, [
    { custom_id: 'note', label: 'How do they leave the story? (optional)', long: true, required: false, max_length: 300, placeholder: 'Shared with staff' }, { custom_id: 'confirm', label: 'Type RETIRE to confirm', max_length: 6 }]),
  tupadd: async () => form('me:tupped', 'Register Tupper brackets', [{ custom_id: 'name', label: 'Character name', max_length: 80 },
    { custom_id: 'prefix', label: 'Opening bracket, e.g. R:', required: false, max_length: 32 }, { custom_id: 'suffix', label: 'Closing bracket, if any', required: false, max_length: 32 }]),
  alertadd: async ({ settings }) => { if (!alertsOn(settings)) throw new UserError('Keyword alerts are turned off in this server.');
    return form('me:alerted', 'Add an alert word', [{ custom_id: 'word', label: 'Name, word or short phrase', min_length: 2, max_length: 50, placeholder: 'e.g. Lira. Capitals have to match.' }]); },
  bdayset: async ctx => { needBirthdays(ctx); return form('me:bdayed', 'Your birthday', [{ custom_id: 'month', label: 'Month', max_length: 12, placeholder: 'March or 3' }, { custom_id: 'day', label: 'Day', max_length: 2, placeholder: '14' }]); }
};

// Buttons and menus. Each returns the page to show.
const PAGES = { home, chars: characters, char: character, charpick: character, retire, xp, tups: tuppers, alerts, bday: birthday, help };
// Actions do something, then show their result above the page they belong to.
const field = ix => k => ix.fields.getTextInputValue(k) ?? '';
const ACTIONS = {
  publish: [async (c, ix, key) => publishCharacter(c.ledger, c.guildId, c.playerId, (await findCharacter(c, key)).name), (c, key) => character(c, key)],
  resubmit: [async (c, ix, key) => resubmitCharacter(c.ledger, c.guildId, c.playerId, (await findCharacter(c, key)).name), (c, key) => character(c, key)],
  submitted: [async (c, ix) => { const f = field(ix); return submitCharacter(c.ledger, c.guildId, c.playerId, { name: f('name'), sheet: f('sheet').trim(), stats: f('stats').trim(), set: Number(f('set').trim()) }); }, c => characters(c, 0)],
  respecced: [async (c, ix, key) => respecCharacter(c.ledger, c.guildId, c.playerId, (await findCharacter(c, key)).name, field(ix)('changes'), ix.id), (c, key) => character(c, key)],
  retired: [async (c, ix, key, fate) => retireCharacter(c.ledger, c.guildId, c.playerId, (await findCharacter(c, key)).name, { fate, note: field(ix)('note'), confirmed: field(ix)('confirm').trim().toUpperCase() === 'RETIRE' }), c => characters(c, 0)],
  claim: [async (c, ix) => { const bank = (await c.ledger.rpxp.banks(c.guildId, c.playerId)).find(b => keyOf(b.key) === ix.values?.[0]); if (!bank) throw new UserError('That character has no RP XP banked.'); return claimXP(c.ledger.rpxp, { ...c, character: bank.name }); }, c => xp(c, 0)],
  cancel: [async (c, ix) => { if (!ix.values?.[0]) throw new UserError('Choose a claim to cancel.'); return cancelXP(c.ledger.rpxp, { ...c, code: ix.values[0] }); }, c => xp(c, 0)],
  cancelall: [async c => cancelXP(c.ledger.rpxp, c), c => xp(c, 0)],
  tupped: [async (c, ix) => { const f = field(ix), r = await c.ledger.register(c.guildId, c.playerId, f('name'), f('prefix'), f('suffix'));
    return card({ title: '🏷️ Brackets registered', description: `**${clean(r.name)}** is now linked to your account. The Ledger uses this to match your future Tupper messages.`, tone: 'success', fields: [{ name: 'Prefix', value: quoted(r.prefix), inline: true }, { name: 'Suffix', value: quoted(r.suffix), inline: true },
      { name: 'Good to know', value: 'Your Tupper\u2019s own settings are unchanged. This doesn\u2019t create or approve a character.' }] }); }, c => tuppers(c, 0)],
  tuprm: [async (c, ix) => { const r = (await c.ledger.registrations(c.guildId, c.playerId)).find(x => keyOf(x.name.trim().toLowerCase()) === ix.values?.[0]);
    if (!r || !await c.ledger.unregister(c.guildId, c.playerId, r.name)) throw new UserError('That registration isn\u2019t on your account anymore.');
    return card({ title: '🏷️ Registration removed', description: `**${clean(r.name)}**\u2019s brackets are no longer linked to your account. Saved AP is unchanged.`, tone: 'neutral' }); }, c => tuppers(c, 0)],
  alerted: [async (c, ix) => addAlert(c.ledger.alerts, c.guildId, c.playerId, field(ix)('word'), c.settings), alerts],
  alertrm: [async (c, ix) => removeAlert(c.ledger.alerts, c.guildId, c.playerId, c.ledger.alerts.store.list(c.guildId, c.playerId).find(w => keyOf(w) === ix.values?.[0]) ?? '', c.settings), alerts],
  bdayed: [async (c, ix) => needBirthdays(c).save(c.playerId, field(ix)('month'), field(ix)('day'), c.guild), birthday],
  bdayrm: [async c => needBirthdays(c).forget(c.playerId), birthday]
};
// Where "Back" goes when something on that page fails.
const HOME_OF = { submitted: 'me:chars:0', respecced: 'me:chars:0', retired: 'me:chars:0', publish: 'me:chars:0', resubmit: 'me:chars:0', claim: 'me:xp:0', cancel: 'me:xp:0', cancelall: 'me:xp:0', tupped: 'me:tups:0', tuprm: 'me:tups:0', alerted: 'me:alerts', alertrm: 'me:alerts', bdayed: 'me:bday', bdayrm: 'me:bday' };

export async function handlePlayerPanel(interaction, context) {
  const ctx = { ...context, playerId: interaction.user.id, guild: interaction.guild };
  const [, action, a, b] = interaction.isChatInputCommand() ? ['me', 'home'] : interaction.customId.split(':');
  const show = p => interaction.editReply({ ...message(fitEmbeds(p.embeds)), components: p.components });
  try {
    if (interaction.isChatInputCommand()) { await interaction.deferReply({ flags: EPHEMERAL }); return void await show(await home(ctx)); }
    if (interaction.isButton() && Object.hasOwn(FORMS, action)) return void await interaction.showModal(await FORMS[action](ctx, a, b));
    await interaction.deferUpdate();
    if (Object.hasOwn(PAGES, action)) return void await show(await PAGES[action](ctx, interaction.values?.[0] ?? a));
    if (!Object.hasOwn(ACTIONS, action)) throw new UserError('That button is out of date. Run `/ledger` again.');
    const [run, then] = ACTIONS[action], done = await run(ctx, interaction, a, b), page = await then(ctx, a);
    await show({ embeds: [done, ...page.embeds], components: page.components });
  } catch (error) {
    if (!(error instanceof UserError)) console.error(`Ledger panel action did not complete (${action}): ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`);
    const p = notice('Not done', error instanceof UserError ? error.message : 'That couldn\u2019t be confirmed. Go back to see what was saved before trying again.');
    const typed = typedBack(interaction);
    if (typed) p.embeds.push(typed);
    const reply = { ...p, components: [row(back(HOME_OF[action] ?? 'me:home'))] };
    await (interaction.deferred || interaction.replied ? interaction.editReply(reply) : interaction.reply({ ...reply, flags: EPHEMERAL })).catch(() => {});
  }
}
