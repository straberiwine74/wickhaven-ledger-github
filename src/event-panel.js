// /ledger-event: a private panel for events. Everyone sees what's coming up and what they're in; hosts
// and staff also post events from here and manage the ones they're allowed to change. The signup buttons
// on the event posts themselves are in events.js ("event:"). customIds here start with "evt:".
import { UserError } from './admin.js';
import { REMINDERS, DEFAULT_REMINDER, eventsOn, eventForm, checkImage, validZone, jump } from './events.js';
import { card, message, notice, clean, fitLines } from './ui.js';
import { EPHEMERAL, row, button, option, menu, roleMenu, userMenu, channelMenu, form, uploadForm, pageOf, pager, isPanel, typedBack, fitEmbeds } from './panel.js';

export const eventCommand = { name: 'ledger-event', description: 'Events: see what\u2019s coming up, post one or manage yours', dm_permission: false };
export const isEventPanel = interaction => isPanel(interaction, 'evt:');

const TEXT_CHANNELS = [0, 5];
const ZONES = [['America/New_York', 'Eastern'], ['America/Chicago', 'Central'], ['America/Denver', 'Mountain'], ['America/Phoenix', 'Arizona'], ['America/Los_Angeles', 'Pacific'], ['America/Anchorage', 'Alaska'], ['Pacific/Honolulu', 'Hawaii'],
  ['UTC', 'UTC'], ['Europe/London', 'UK and Ireland'], ['Europe/Paris', 'Central Europe'], ['Asia/Manila', 'Philippines'], ['Asia/Tokyo', 'Japan'], ['Australia/Sydney', 'Sydney'], ['Pacific/Auckland', 'New Zealand']];
const ANSWER = { going: '✅ in', waitlist: '⏳ waitlist', tentative: '❔ tentative', declined: '❌ declined' };
const back = (id = 'evt:home', label = '◀ Back') => button(id, label);
const when = (d, style) => `<t:${Math.floor(new Date(d).getTime() / 1000)}:${style}>`;
const reminderName = m => REMINDERS.find(([, v]) => v === (m ?? -1))?.[0] ?? `${m} minutes before`;
const reminderMenu = (id, now) => menu(id, 'Reminder…', REMINDERS.map(([name, v]) => ({ ...option(`Reminder: ${name}`, v), default: v === (now ?? -1) })));
const own = (ctx, no) => ctx.board.managed(ctx.ix, Number(no), ctx.settings);
const needHost = ctx => { if (!ctx.board.canHost(ctx.ix, ctx.settings)) throw new UserError('Only event hosts and staff can post events. Ask staff if you\u2019d like to host.'); };
const zoneOf = ctx => ctx.board.zoneFor(ctx.userId, ctx.settings);

// ---- Pages: each returns { embeds, components } ----
async function home(ctx, page = 0) {
  const { board, guildId, userId } = ctx, events = await board.store.open(guildId), host = board.canHost(ctx.ix, ctx.settings), staff = board.isStaff(ctx.ix, ctx.settings);
  const mine = events.filter(e => staff || e.host_id === userId), p = pageOf(mine, page), lines = [];
  for (const e of events) {
    const s = await board.store.signups(e), n = s.filter(x => x.response === 'going').length, me = s.find(x => x.player_id === userId)?.response;
    lines.push(`**${e.event_no}. [${clean(e.title).slice(0, 80)}](${jump(e)})** • ${when(e.starts_at, 'f')} • ${n}${e.max_players ? `/${e.max_players}` : ''} in${me === 'going' ? ' • ✅ you\u2019re in' : me === 'waitlist' ? ' • ⏳ waitlisted' : ''}`);
  }
  return { embeds: [card({ title: '📅 Events', description: lines.length ? `${fitLines(lines, 3800)}\n\nTo join one, open its post and click ✅.` : 'No open events right now.', tone: 'info', fields: host ? [{ name: 'Your time zone', value: await zoneOf(ctx), inline: true }] : [] })], components: [
    p.items.length ? menu('evt:ev', 'Manage an event…', p.items.map(e => option(`${e.event_no}. ${e.title}`, e.event_no))) : null, pager(p, n => `evt:home:${n}`),
    row(host && button('evt:create', 'New event', 'success', { emoji: { name: '📅' } }), host && button('evt:tz:h', 'Time zone'), button('evt:home', 'Refresh'))].filter(Boolean) };
}
// A new event: pick where and how, then write it in the form.
async function create(ctx) {
  needHost(ctx);
  return draft(ctx, ctx.board.keepDraft({ userId: ctx.userId, channelId: ctx.settings.event_channel, pingId: null, reminder: DEFAULT_REMINDER, image: null }));
}
async function draft(ctx, token) {
  const d = ctx.board.draft(token, ctx.userId);
  return { embeds: [card({ title: '📅 New event', description: 'Change anything you like here, then click **Write the event** for the title, details and time.', tone: 'info', fields: [
    { name: 'Posts in', value: `<#${d.channelId}>`, inline: true }, { name: 'Pings', value: d.pingId ? `<@&${d.pingId}>` : 'Nobody', inline: true }, { name: 'Reminder', value: reminderName(d.reminder), inline: true },
    { name: 'Picture', value: d.image ? '✅ Added' : 'None', inline: true }, { name: 'Your time zone', value: await zoneOf(ctx), inline: true }] })], components: [
    channelMenu(`evt:dch:${token}`, 'Channel…', TEXT_CHANNELS, { default_values: [{ id: d.channelId, type: 'channel' }] }),
    roleMenu(`evt:dping:${token}`, 'Role to ping when it\u2019s posted (optional)…', { min_values: 0, max_values: 1, ...(d.pingId ? { default_values: [{ id: d.pingId, type: 'role' }] } : {}) }),
    reminderMenu(`evt:drem:${token}`, d.reminder),
    row(button(`evt:write:${token}`, 'Write the event', 'success'), button(`evt:dpic:${token}`, d.image ? 'Change picture' : 'Add a picture'), button(`evt:tz:d${token}`, 'Time zone'), back('evt:home', 'Cancel'))] };
}
async function event(ctx, no) {
  const ev = await own(ctx, no), s = await ctx.board.store.signups(ev), count = r => s.filter(x => x.response === r).length, id = ev.event_no;
  return { embeds: [card({ title: `📅 ${clean(ev.title)}`, description: `[Open the post](${jump(ev)}) in <#${ev.channel_id}>`, tone: 'info', footer: `Event ${id}`, fields: [
    { name: 'Starts', value: `${when(ev.starts_at, 'F')} (${when(ev.starts_at, 'R')})` }, { name: 'In', value: `${count('going')}${ev.max_players ? ` / ${ev.max_players}` : ''}${count('waitlist') ? ` (+${count('waitlist')} waiting)` : ''}`, inline: true },
    { name: 'Party role', value: ev.role_id ? `<@&${ev.role_id}>` : 'None', inline: true }, { name: 'Host', value: `<@${ev.host_id}>`, inline: true }] })], components: [
    reminderMenu(`evt:rem:${id}`, ev.reminder_minutes),
    row(button(`evt:edit:${id}`, 'Edit details', 'primary'), button(`evt:party:${id}:0`, 'Party', 'primary'), button(`evt:pic:${id}`, ev.image_name ? 'Change picture' : 'Add a picture'), button(`evt:move:${id}`, 'Move'), button(`evt:tz:e${id}`, 'Time zone')),
    row(button(`evt:end:${id}`, 'End', 'success'), button(`evt:del:${id}`, 'Delete', 'danger'), back())] };
}
async function party(ctx, no, page = 0) {
  const ev = await own(ctx, no), id = ev.event_no, s = await ctx.board.store.signups(ev), p = pageOf(s, page);
  const members = p.items.length ? await ctx.guild.members.fetch({ user: p.items.map(x => x.player_id) }).catch(() => null) : null;
  return { embeds: [card({ title: `👥 Party: ${clean(ev.title)}`, description: p.items.length ? fitLines(p.items.map(x => `${ANSWER[x.response]} • <@${x.player_id}>`), 3800) : 'Nobody has answered yet.', tone: 'info',
    fields: [{ name: 'Good to know', value: 'Adding someone here works even if the event is full or has started.' }] })], components: [
    userMenu(`evt:add:${id}`, 'Add a player…'), p.items.length ? menu(`evt:rm:${id}`, 'Take a player off…', p.items.map(x => option(members?.get?.(x.player_id)?.displayName ?? `Player ${x.player_id}`, x.player_id, ANSWER[x.response]))) : null,
    pager(p, n => `evt:party:${id}:${n}`), row(back(`evt:ev:${id}`))].filter(Boolean) };
}
async function move(ctx, no) {
  const ev = await own(ctx, no);
  return { embeds: [card({ title: `📦 Move ${clean(ev.title)}?`, description: 'This moves the event **and its whole thread**. Signups, the party role and the reminder stay as they are. Pick where it should go; you\u2019ll confirm next.', tone: 'info' })], components: [channelMenu(`evt:moveto:${ev.event_no}`, 'Move it to…', TEXT_CHANNELS), row(back(`evt:ev:${ev.event_no}`))] };
}
async function moveTo(ctx, no) {
  const ev = await own(ctx, no), to = ctx.ix.values?.[0];
  return { embeds: [card({ title: '📦 Ready to move', description: `**${clean(ev.title)}** goes from <#${ev.channel_id}> to <#${to}>. Long threads can take a while to copy.`, tone: 'warning' })], components: [row(button(`evt:moved:${ev.event_no}:${to}`, 'Move it', 'primary'), back(`evt:ev:${ev.event_no}`, 'Cancel'))] };
}
async function end(ctx, no) {
  const ev = await own(ctx, no);
  return { embeds: [card({ title: `🏁 End ${clean(ev.title)}?`, description: 'Do this when it\u2019s over. The post and roster stay, and the party role is removed.', tone: 'warning' })], components: [row(button(`evt:ended:${ev.event_no}`, 'End event', 'success'), back(`evt:ev:${ev.event_no}`, 'Cancel'))] };
}
async function del(ctx, no) {
  const ev = await own(ctx, no);
  return { embeds: [card({ title: `🚫 Delete ${clean(ev.title)}?`, description: 'This removes the post, the signups and the party role. Players aren\u2019t told. If the event has finished, use **End** instead to keep the post.', tone: 'warning' })], components: [row(button(`evt:deleted:${ev.event_no}`, 'Delete event', 'danger'), back(`evt:ev:${ev.event_no}`, 'Cancel'))] };
}
// from: where to go back to. h = the list, d<draft> = a new event, e<number> = an event.
const origin = (from = 'h') => from[0] === 'd' ? `evt:draft:${from.slice(1)}` : from[0] === 'e' ? `evt:ev:${from.slice(1)}` : 'evt:home';
async function tz(ctx, from) {
  needHost(ctx);
  const now = await zoneOf(ctx);
  return { embeds: [card({ title: '🕙 Your time zone', description: `The Ledger reads the times you write as **${now}**. Players always see times in their own zone.`, tone: 'info' })], components: [
    menu(`evt:tzset:${from}`, 'Pick your time zone…', ZONES.map(([id, label]) => ({ ...option(label, id, id === label ? '' : id), default: id === now }))), row(button(`evt:tztype:${from}`, 'Type another one'), back(origin(from)))] };
}
const PAGES = { home, create, draft, ev: event, party, move, moveto: moveTo, end, del, tz };

// ---- Forms (a form has to be the first reply, so these never defer) ----
const PICTURE = 'PNG, JPG, GIF or WebP, up to 8 MB';
const FORMS = {
  write: async (ctx, token) => {
    needHost(ctx);
    const d = ctx.board.draft(token, ctx.userId);
    ctx.board.checkDraft(ctx.ix, ctx.settings, d);
    d.zone = await zoneOf(ctx); // the form says which zone it's in, so keep that one until it's sent
    return eventForm(`evt:posted:${token}`, { zone: d.zone, guild: ctx.guild });
  },
  edit: async (ctx, no) => { const ev = await own(ctx, no), zone = await zoneOf(ctx); return eventForm(`evt:saved:${ev.event_no}:${ctx.board.keepDraft({ userId: ctx.userId, zone })}`, { ev, zone, guild: ctx.guild }); },
  dpic: async (ctx, token) => { ctx.board.draft(token, ctx.userId); return uploadForm(`evt:dpicked:${token}`, 'Event picture', 'Picture', PICTURE); },
  pic: async (ctx, no) => uploadForm(`evt:picked:${(await own(ctx, no)).event_no}`, 'Event picture', 'Picture', PICTURE),
  tztype: async (ctx, from) => form(`evt:tzsaved:${from}`, 'Your time zone', [{ custom_id: 'zone', label: 'Time zone name', max_length: 60, placeholder: 'e.g. America/Halifax or Europe/Berlin' }])
};

// ---- Actions: do something, then show the result (if any) above the page it belongs to ----
const picture = ctx => { const file = ctx.ix.fields.getUploadedFiles('file')?.first(); if (!file) throw new UserError('No picture came through. Try again.'); return checkImage(file); };
const setDraft = change => [(ctx, token) => { Object.assign(ctx.board.draft(token, ctx.userId), change(ctx)); }, draft];
const saveZone = (ctx, zone) => { needHost(ctx); const ok = validZone(zone); if (!ok) throw new UserError('That isn\u2019t a time zone name. Write it like America/Chicago or Europe/London.'); return ctx.board.store.saveZone(ctx.userId, ok); };
const afterZone = (ctx, from = 'h') => from[0] === 'd' ? draft(ctx, from.slice(1)) : from[0] === 'e' ? event(ctx, from.slice(1)) : home(ctx);
const close = (status, options, done) => [async (ctx, no) => { const ev = await own(ctx, no); await ctx.board.close(ctx.guildId, ev.event_no, status, ctx.userId, options); return done(ev); }, ctx => home(ctx)];
const ACTIONS = {
  dch: setDraft(ctx => ({ channelId: ctx.ix.values[0] })), dping: setDraft(ctx => ({ pingId: ctx.ix.values?.[0] ?? null })),
  drem: setDraft(ctx => { const m = Number(ctx.ix.values[0]); return { reminder: m < 0 ? null : m }; }), dpicked: setDraft(ctx => ({ image: picture(ctx) })),
  posted: [(ctx, token) => ctx.board.postForm(ctx.ix, ctx.settings, token), ctx => home(ctx)],
  saved: [(ctx, no, token) => ctx.board.saveForm(ctx.ix, ctx.settings, Number(no), token), event],
  rem: [async (ctx, no) => { const m = Number(ctx.ix.values[0]); return ctx.board.tweak(ctx.ix, await own(ctx, no), { reminder: m < 0 ? null : m }); }, event],
  picked: [async (ctx, no) => ctx.board.tweak(ctx.ix, await own(ctx, no), { image: picture(ctx) }), event],
  add: [async (ctx, no) => { const id = ctx.ix.values[0]; if (ctx.ix.users?.get?.(id)?.bot) throw new UserError('Choose a player, not a bot.'); return ctx.board.setPlayer(ctx.ix, await own(ctx, no), id, true); }, party],
  rm: [async (ctx, no) => ctx.board.setPlayer(ctx.ix, await own(ctx, no), ctx.ix.values[0], false), party],
  ended: close('ended', {}, ev => notice('🏁 Event ended', `**${clean(ev.title)}** is closed and its party role is gone. The roster stays on the post and in the staff log.`, 'success')),
  deleted: close('cancelled', { removePost: true }, ev => notice('🚫 Event deleted', `**${clean(ev.title)}**: its post and party role are gone. The staff log has who had accepted.`, 'neutral')),
  tzset: [(ctx, from) => saveZone(ctx, ctx.ix.values[0]), afterZone], tzsaved: [(ctx, from) => saveZone(ctx, ctx.ix.fields.getTextInputValue('zone')), afterZone]
};
// Where "Back" goes when something fails.
function homeOf(action, a) {
  if (['dch', 'dping', 'drem', 'dpic', 'dpicked', 'write', 'posted'].includes(action)) return `evt:draft:${a}`;
  if (/^tz/.test(action)) return origin(a);
  if (action === 'add' || action === 'rm') return `evt:party:${a}:0`;
  return ['saved', 'rem', 'picked', 'pic', 'moveto', 'moved', 'party'].includes(action) ? `evt:ev:${a}` : 'evt:home';
}

// context: { board: the EventBoard, settings }
export async function handleEventPanel(interaction, { board, settings }) {
  const ctx = { board, settings, ix: interaction, guild: interaction.guild, guildId: interaction.guildId, userId: interaction.user.id }, command = interaction.isChatInputCommand();
  const [, action, ...args] = command ? ['evt', 'home'] : interaction.customId.split(':');
  const show = p => interaction.editReply({ ...message(fitEmbeds(p.embeds)), components: p.components });
  let saved = false;
  try {
    if (!eventsOn(settings)) throw new UserError('Events are off. Ask an administrator to set the event channel in `/ledger-admin` → **Events**.');
    if (!interaction.isModalSubmit() && Object.hasOwn(FORMS, action)) return void await interaction.showModal(await FORMS[action](ctx, ...args));
    if (command) await interaction.deferReply({ flags: EPHEMERAL }); else await interaction.deferUpdate();
    // Moving reports its own progress, and ends by asking what to do with the originals.
    if (action === 'moved') return void await board.move(interaction, settings, p => interaction.editReply({ components: [], ...p }), { no: Number(args[0]), channelId: args[1] });
    if (action === 'ev' && interaction.values?.length) return void await show(await event(ctx, interaction.values[0]));
    if (Object.hasOwn(PAGES, action)) return void await show(await PAGES[action](ctx, ...args));
    if (!Object.hasOwn(ACTIONS, action)) throw new UserError('That button is out of date. Run `/ledger-event` again.');
    const [run, then] = ACTIONS[action], done = await run(ctx, ...args);
    saved = true;
    const next = await then(ctx, args[0]);
    await show({ embeds: [...(done?.embeds ?? []), ...next.embeds], components: next.components });
  } catch (error) {
    if (!(error instanceof UserError)) console.error(`Event panel action did not complete (${action}): ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`);
    const p = notice(saved ? 'Saved, but the page couldn\u2019t be shown' : 'Event not updated', error instanceof UserError ? error.message : saved ? 'Go back to see the change.' : 'Something went wrong. Go back to see what was saved, then try again.');
    const typed = saved ? null : typedBack(interaction);
    if (typed) p.embeds.push(typed);
    const reply = { ...p, embeds: fitEmbeds(p.embeds), components: [row(back(homeOf(action, args[0])))] };
    await (interaction.deferred || interaction.replied ? interaction.editReply(reply) : interaction.reply({ ...reply, flags: EPHEMERAL })).catch(() => {});
  }
}
