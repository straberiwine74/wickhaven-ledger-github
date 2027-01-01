import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { EventStore, EventBoard, eventPayload, parseWhen, formatWhen, checkImage, eventsOn, validZone } from '../src/events.js';
import { eventCommand, handleEventPanel } from '../src/event-panel.js';
import { setupCheck } from '../src/setup.js';
import { checkMessage, checkForm, ids, labels } from './fixtures/interactions.js';

const G = '1566203164464513104', CH = '1570000000000000600', OTHER = '1570000000000000601', HOSTS = '1570000000000000700';
const HOST = '1111111111111111111', A = '2222222222222222222', B = '3333333333333333333', C = '4444444444444444444', STAFF = '5555555555555555555';
const CT = 'America/Chicago', NOW = Date.parse('2026-12-23T18:00:00Z'); // Wednesday noon in Chicago
const can = (...bits) => ({ has: b => [b].flat().every(x => bits.includes(x)) });
const ME = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ManageRoles];

// A small Discord: one server, its roles, members, channels, posts and DMs.
// One database for the whole file, emptied before each test's own store reads it.
const db = new PGlite();
test.after(() => db.close());
async function world({ canMakeRoles = true } = {}) {
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new EventStore(pool); await store.init();
  for (const t of ['ledger_event_signups', 'ledger_events', 'ledger_event_hosts']) await db.query(`DELETE FROM ${t}`);
  await store.init();
  const w = { store, roles: new Map(), held: new Map(), posts: new Map(), sent: [], dms: [], logs: [], threads: new Map(), ids: 1580000000000000000n, settings: { event_channel: CH, event_host_roles: [HOSTS] } };
  const id = () => String(++w.ids), err = code => Object.assign(new Error('Discord'), { code });
  const member = u => ({ id: u, permissions: can(...(u === STAFF ? [8n] : [])), roles: { cache: new Map(u === HOST ? [[HOSTS, {}]] : []),
    add: async r => { if (!w.roles.has(r)) throw err(10011); w.held.set(u, new Set([...(w.held.get(u) ?? []), r])); }, remove: async r => { if (!w.roles.has(r)) throw err(10011); w.held.get(u)?.delete(r); } } });
  const channel = c => ({ id: c, permissionsFor: who => who?.me ? can(...ME) : can(P.ViewChannel, ...(c === OTHER ? [] : [P.SendMessages])),
    send: async p => { if (w.sendFails) throw err(50013); const m = { id: id(), channel: c, payload: p, edit: async e => { m.payload = { ...m.payload, ...e }; } }; w.posts.set(m.id, m); w.sent.push(m); return m; },
    messages: { fetch: async m => { if (!w.posts.has(m)) throw err(10008); return w.posts.get(m); }, delete: async m => { if (!w.posts.delete(m)) throw err(10008); } } });
  const channels = new Map([[CH, channel(CH)], [OTHER, channel(OTHER)]]);
  w.guild = { id: G, channels: { cache: channels }, members: { me: { me: true }, fetch: async u => typeof u === 'string' ? member(u) : new Map(u.user.map(x => [x, { displayName: `Name ${x[0]}` }])) },
    roles: { cache: new Map(), create: async o => { if (!canMakeRoles) throw err(50013); const r = { id: id(), ...o }; w.roles.set(r.id, r); return r; }, delete: async r => { if (!w.roles.delete(r)) throw err(10011); }, edit: async (r, o) => Object.assign(w.roles.get(r), o) } };
  const client = { guilds: { fetch: async () => w.guild }, channels: { fetch: async c => channels.get(c) ?? w.threads.get(c) ?? (() => { throw err(10003); })() }, users: { fetch: async u => ({ send: async p => w.dms.push([u, p]) }) } };
  w.board = new EventBoard({ store, client, settingsFor: async () => w.settings, report: async (g, p) => w.logs.push(p) });
  const base = user => { const i = { guildId: G, guild: w.guild, user: { id: user }, member: member(user), out: [], deferred: false, replied: false, isChatInputCommand: () => false, isButton: () => false, isModalSubmit: () => false,
    reply: async p => { i.replied = true; i.out.push(p); }, editReply: async p => { i.out.push(p); }, followUp: async p => { i.out.push(p); }, deferReply: async () => { i.deferred = true; }, deferUpdate: async () => { i.deferred = true; }, showModal: async m => { i.modal = m; } }; return i; };
  // The /ledger-event panel. press(user, 'action:args', { values, files }) clicks a button or picks from a menu.
  const panel = async (i) => { await handleEventPanel(i, { board: w.board, settings: w.settings }); for (const p of i.out) checkMessage(p); if (i.modal?.components[0].type === 1) checkForm(i.modal); return i; };
  w.open = async user => { const i = base(user); i.isChatInputCommand = () => true; return panel(i); };
  w.press = async (user, id, values, o = {}) => { const i = base(user); i.customId = `evt:${id}`; i.isButton = () => !values; Object.assign(i, { values }, o); return panel(i); };
  w.upload = async (user, modal, file) => { const i = base(user); i.isModalSubmit = () => true; i.customId = modal.custom_id; i.fields = { getUploadedFiles: () => ({ first: () => file }) }; return panel(i); };
  // Starts a new event the way a host would: change what's asked for, then open the form.
  w.create = async (user, o = {}) => {
    if (o.timezone) await w.press(user, 'tzset:h', [o.timezone]);
    const start = await w.press(user, 'create'), token = ids(start.out.at(-1)).find(i => i.startsWith('evt:write:'))?.split(':')[2];
    if (!token) return start;
    if (o.channel) await w.press(user, `dch:${token}`, [o.channel]);
    if (o.ping) { w.guild.roles.cache.set(o.ping.id, o.ping); await w.press(user, `dping:${token}`, [o.ping.id]); }
    if (o.reminder !== undefined) await w.press(user, `drem:${token}`, [String(o.reminder)]);
    if (o.image) await w.upload(user, (await w.press(user, `dpic:${token}`)).modal, o.image);
    return w.press(user, `write:${token}`);
  };
  w.click = async (user, action, no = 1) => { const i = base(user); i.isButton = () => true; i.customId = `event:${action}:${no}`; await w.board.handle(i); return i; };
  w.submit = async (user, modal, values) => { const i = base(user); i.isModalSubmit = () => true; i.customId = modal.custom_id; i.fields = { fields: new Map(Object.entries(values).map(([k, value]) => [k, { customId: k, value }])), getTextInputValue: k => values[k] ?? '' }; if (i.customId.startsWith('evt:')) return panel(i); await w.board.handle(i); return i; };
  w.post = async (values = {}, o = {}, user = HOST) => { const i = await w.create(user, o); assert.ok(i.modal, JSON.stringify(i.out)); return w.submit(user, i.modal, { title: 'A Frosty Reception', description: 'Level 4-7. See #none', when: 'tomorrow 10:00 AM', max: '2', ...values }); };
  w.start = no => pool.query("UPDATE ledger_events SET starts_at=now()-interval '1 minute' WHERE event_no=$1", [no]);
  w.roster = async (no = 1) => Object.fromEntries((await store.signups(await store.get(G, no))).map(s => [s.player_id, s.response]));
  w.has = async (u, no = 1) => Boolean(w.held.get(u)?.has((await store.get(G, no)).role_id));
  w.pool = pool;
  return w;
}
const text = i => JSON.stringify(i.out);

test('dates and times read the way people write them, in the host’s time zone', () => {
  const at = (s, zone = CT) => parseWhen(s, zone, NOW).toISOString();
  for (const s of ['12/28/2026 10:00 AM', 'Dec 28 10am', 'Monday, December 28, 2026 at 10:00 AM', '2026-12-28 10:00', '12/28/26 10 a.m.', 'Monday 10am']) assert.equal(at(s), '2026-12-28T16:00:00.000Z', s);
  assert.equal(at('tomorrow 7:30 pm'), '2026-12-25T01:30:00.000Z');
  assert.equal(at('today 12:30pm'), '2026-12-23T18:30:00.000Z');
  assert.equal(at('Wednesday 9am'), '2026-12-30T15:00:00.000Z', 'earlier today means next week');
  assert.equal(at('Jan 5 12:00 am'), '2027-01-05T06:00:00.000Z', 'no year: the next one');
  assert.equal(at('7/4/2027 8pm'), '2027-07-05T01:00:00.000Z', 'daylight saving time');
  assert.equal(at('12/28/2026 10:00 AM', 'Europe/London'), '2026-12-28T10:00:00.000Z');
  for (const [s, why] of [['12/28/2026', /couldn\u2019t find a time/], ['12/28/2026 10', /couldn\u2019t find a time/], ['10am', /Add a date/], ['Feb 30 2027 1pm', /doesn\u2019t exist/], ['13/45/2027 1pm', /doesn\u2019t exist/], ['12/1/2026 1pm', /already passed/], ['someday 1pm', /couldn\u2019t read/], ['12/28/2026 13pm', /isn\u2019t valid/], ['1/1/2030 1pm', /at most 2 years/]])
    assert.throws(() => parseWhen(s, CT, NOW), why, s);
  assert.equal(formatWhen('2026-12-28T16:00:00Z', CT), '12/28/2026 10:00 AM');
  assert.equal(formatWhen('2026-12-28T06:00:00Z', CT), '12/28/2026 12:00 AM');
  assert.equal(validZone('Nowhere/Land'), null);
});

test('posting makes the event post and a mentionable party role', async () => {
  const w = await world();
  const i = await w.post({ location: 'The Square' }, { image: { contentType: 'image/png', size: 10, url: 'https://x/y.png' } });
  assert.match(text(i), /Event posted/);
  const ev = await w.store.get(G, 1), role = w.roles.get(ev.role_id), p = w.sent[0].payload;
  assert.deepEqual([role.name, role.mentionable, role.permissions], ['📅 A Frosty Reception', true, []]);
  assert.equal(p.files[0].name, ev.image_name); assert.equal(p.embeds[0].image.url, `attachment://${ev.image_name}`);
  assert.match(JSON.stringify(p.embeds), /Accepted \(0\/2\)/); assert.match(JSON.stringify(p.embeds), /The Square/);
  assert.deepEqual(p.components[0].components.map(c => c.toJSON().custom_id), ['event:going:1', 'event:declined:1', 'event:tentative:1', 'event:edit:1', 'event:delete:1']);
  assert.throws(() => checkImage({ contentType: 'application/pdf', size: 1 }), /PNG/);
});

test('accepting gives the role; a full event waitlists; leaving moves the waitlist up', async () => {
  const w = await world(); await w.post();
  await w.click(A, 'going'); await w.click(B, 'going');
  assert.match(text(await w.click(C, 'going')), /on the waitlist/);
  assert.deepEqual(await w.roster(), { [A]: 'going', [B]: 'going', [C]: 'waitlist' });
  assert.deepEqual([await w.has(A), await w.has(B), await w.has(C)], [true, true, false]);
  assert.match(JSON.stringify(w.sent[0].payload.embeds), /Waitlist \(1\)/);
  await w.click(A, 'declined');
  assert.deepEqual(await w.roster(), { [A]: 'declined', [B]: 'going', [C]: 'going' });
  assert.deepEqual([await w.has(A), await w.has(C)], [false, true]);
  assert.equal(w.dms.length, 1); assert.equal(w.dms[0][0], C);
  await w.click(B, 'going'); // clicking again takes the answer back
  assert.equal((await w.roster())[B], undefined); assert.equal(await w.has(B), false);
  await w.click(B, 'tentative'); assert.equal(await w.has(B), false);
});

test('two players clicking at once can’t both take the last spot', async () => {
  const w = await world(); await w.post({ max: '1' });
  await Promise.all([w.click(A, 'going'), w.click(B, 'going'), w.click(C, 'going')]);
  assert.deepEqual(Object.values(await w.roster()).sort(), ['going', 'waitlist', 'waitlist']);
  assert.equal([await w.has(A), await w.has(B), await w.has(C)].filter(Boolean).length, 1);
});

test('signups lock at the start, but players can leave and the host can add someone', async () => {
  const w = await world(); await w.post({ max: '1' });
  await w.click(A, 'going'); await w.click(B, 'going'); await w.start(1);
  assert.match(text(await w.click(C, 'going')), /already started/);
  await w.click(A, 'going');
  assert.deepEqual(await w.roster(), { [B]: 'waitlist' }, 'nobody is pulled in mid-quest');
  assert.match(text(await w.press(HOST, 'add:1', [C])), /Player added/);
  assert.equal(await w.has(C), true);
  assert.match(text(await w.press(HOST, 'rm:1', [C])), /Player removed/);
  assert.equal(await w.has(C), false);
});

test('only host roles and staff can post; only the host or staff can change an event', async () => {
  const w = await world();
  assert.match(text(await w.create(A)), /Only event hosts and staff/);
  assert.ok((await w.create(STAFF)).modal);
  await w.post();
  for (const i of [await w.click(A, 'edit'), await w.click(A, 'delete'), await w.click(A, 'confirm'), await w.press(A, 'ended:1')]) assert.match(text(i), /Only this event\u2019s host or staff/);
  assert.equal((await w.store.get(G, 1)).status, 'open');
  assert.match(text(await w.create(HOST, { channel: OTHER })), /You can\u2019t post in/);
  assert.match(text(await w.create(HOST, { ping: { id: G, mentionable: false } })), /permission to ping/);
  assert.match(text(await w.create(HOST, { ping: { id: HOSTS, mentionable: false } })), /permission to ping/);
  await w.post({}, { ping: { id: HOSTS, mentionable: true } });
  assert.deepEqual(w.sent.at(-1).payload.allowedMentions, { parse: [], roles: [HOSTS] });
});

test('editing: the form is filled in, a higher limit moves the waitlist up, and a bad form hands the text back', async () => {
  const w = await world(); await w.post({ max: '1' });
  await w.click(A, 'going'); await w.click(B, 'going');
  const open = await w.click(HOST, 'edit'), values = Object.fromEntries(open.modal.components.map(r => [r.components[0].custom_id, r.components[0].value]));
  assert.equal(values.title, 'A Frosty Reception'); assert.equal(values.max, '1'); assert.match(values.when, /10:00 AM$/);
  const bad = await w.submit(HOST, open.modal, { ...values, when: 'whenever' });
  assert.match(text(bad), /Event not updated/); assert.match(text(bad), /What you wrote/); assert.match(text(bad), /whenever/);
  assert.match(text(await w.submit(HOST, open.modal, { ...values, title: 'Frostier', max: '2' })), /Event updated/);
  assert.equal((await w.roster())[B], 'going'); assert.equal(await w.has(B), true);
  assert.equal(w.roles.get((await w.store.get(G, 1)).role_id).name, '📅 Frostier');
  assert.match(w.sent[0].payload.embeds[0].title, /Frostier/);
  await w.start(1); // still editable once it has started, if the time isn't touched
  const late = await w.click(HOST, 'edit'), lv = Object.fromEntries(late.modal.components.map(r => [r.components[0].custom_id, r.components[0].value]));
  assert.match(text(await w.submit(HOST, late.modal, { ...lv, title: 'Late' })), /Event updated/);
  assert.match(text(await w.submit(HOST, late.modal, lv)), /form expired/);
});

test('the reminder pings only the party role, once, in the post’s thread when there is one', async () => {
  const w = await world(); await w.post(); await w.click(A, 'going');
  const ev = await w.store.get(G, 1), t = m => new Date(new Date(ev.starts_at).getTime() - m * 60000);
  await w.board.remind(G, t(61)); assert.equal(w.sent.length, 1);
  await w.board.remind(G, t(60)); await w.board.remind(G, t(59));
  assert.equal(w.sent.length, 2); assert.equal(w.sent[1].payload.content, `<@&${ev.role_id}>`); assert.deepEqual(w.sent[1].payload.allowedMentions, { parse: [], roles: [ev.role_id] });
  await w.post({ title: 'Two' }); await w.click(B, 'going', 2);
  const threadPosts = [], two = await w.store.get(G, 2);
  w.threads.set(two.message_id, { send: async p => threadPosts.push(p) });
  await w.board.remind(G, t(10)); assert.equal(threadPosts.length, 1);
  await w.post({ title: 'Empty' }); const n = w.sent.length; await w.board.remind(G, t(10)); assert.equal(w.sent.length, n, 'nobody signed up, nobody pinged');
});

test('a reminder that can’t post is retried, then staff are told', async () => {
  const w = await world(); await w.post(); await w.click(A, 'going');
  const at = new Date(new Date((await w.store.get(G, 1)).starts_at).getTime() - 60000);
  w.sendFails = true; for (let i = 0; i < 8; i++) await w.board.remind(G, at);
  assert.equal(w.logs.length, 1); assert.match(JSON.stringify(w.logs), /reminder not posted/);
});

test('moving an event sends a new reminder; choosing No reminder sends none', async () => {
  const w = await world(); await w.post(); await w.click(A, 'going');
  await w.board.remind(G, new Date(new Date((await w.store.get(G, 1)).starts_at).getTime() - 60000)); assert.equal(w.sent.length, 2);
  const e = await w.click(HOST, 'edit'); const y = new Date().getUTCFullYear() + 1;
  await w.submit(HOST, e.modal, { title: 'Moved', description: 'x', when: `6/1/${y} 7pm`, max: '' });
  assert.equal((await w.store.get(G, 1)).reminded_at, null);
  await w.board.remind(G, new Date(new Date((await w.store.get(G, 1)).starts_at).getTime() - 60000)); assert.equal(w.sent.length, 3);
  await w.post({}, { reminder: -1 }); await w.click(A, 'going', 2);
  assert.equal((await w.store.get(G, 2)).reminder_minutes, null);
  assert.equal((await w.store.due(G, new Date(Date.now() + 1e10))).length, 0);
});

test('ending keeps the post and logs the roster; deleting removes the post; both remove the role', async () => {
  const w = await world(); await w.post(); await w.click(A, 'going');
  assert.match(text(await w.press(HOST, 'ended:1')), /Event ended/);
  assert.equal(w.roles.size, 0); assert.deepEqual(w.sent[0].payload.components, []); assert.match(JSON.stringify(w.logs), new RegExp(A));
  assert.match(text(await w.click(B, 'going')), /closed/);
  await w.post(); const ask = await w.click(HOST, 'delete', 2); assert.equal((await w.store.get(G, 2)).status, 'open');
  assert.equal(ask.out[0].components[0].components[0].toJSON().custom_id, 'event:confirm:2');
  await w.click(HOST, 'confirm', 2);
  assert.equal((await w.store.get(G, 2)).status, 'cancelled'); assert.equal(w.posts.has(w.sent[1].id), false); assert.equal(w.roles.size, 0);
  await w.post(); await w.board.postDeleted(w.sent[2].id); assert.equal((await w.store.get(G, 3)).status, 'cancelled'); assert.equal(w.roles.size, 0);
});

test('it copes without Manage Roles, with a deleted role, a failed post and members leaving', async () => {
  const w = await world({ canMakeRoles: false });
  assert.match(text(await w.post()), /couldn\u2019t be made/); await w.click(A, 'going');
  await w.board.remind(G, new Date(new Date((await w.store.get(G, 1)).starts_at).getTime() - 60000));
  assert.deepEqual(w.sent[1].payload.allowedMentions, { parse: [], users: [A] });
  const x = await world(); await x.post({ max: '2' }); await x.click(A, 'going');
  x.roles.clear(); await x.click(B, 'going');
  assert.deepEqual([x.roles.size, await x.has(A), await x.has(B)], [1, true, true]);
  await x.click(C, 'going'); await x.board.memberLeft(G, A); assert.equal((await x.roster())[C], 'going'); assert.equal((await x.roster())[A], undefined);
  x.sendFails = true; assert.match(text(await x.post()), /couldn\u2019t post/); assert.equal(await x.store.get(G, 2), null); assert.equal(x.roles.size, 1);
});

test('the list shows your events, and the host’s time zone is remembered', async () => {
  const w = await world(); await w.post({}, { timezone: 'Europe/London' }); await w.click(A, 'going');
  assert.match(text(await w.open(A)), /you\u2019re in/);
  const next = await w.create(HOST); assert.match(JSON.stringify(next.modal), /Europe\/London/);
  assert.equal(eventCommand.options, undefined);
  const big = eventPayload({ ...(await w.store.get(G, 1)), description: 'x'.repeat(4000) }, Array.from({ length: 100 }, (_, n) => ({ player_id: String(1e17 + n), response: 'going' })));
  assert.ok(big.embeds[0].fields.every(f => f.value.length <= 1024));
});

test('the permission check covers party roles once events are on', async () => {
  const w = await world();
  assert.match(JSON.stringify(setupCheck({ mode: 'live', settings: { event_channel: CH } }, { ...w.guild, roles: { cache: new Map() } }, { permissions: can() })), /party role/);
});

test('the panel shows each person only what they can use', async () => {
  const w = await world(); await w.post();
  const host = await w.open(HOST), player = await w.open(A), staff = await w.open(STAFF);
  assert.deepEqual(labels(host.out[0]), ['Manage an event…', 'New event', 'Time zone', 'Refresh']); assert.deepEqual(labels(player.out[0]), ['Refresh']); assert.ok(labels(staff.out[0]).includes('Manage an event…'));
  assert.deepEqual(labels((await w.press(HOST, 'ev', ['1'])).out[0]), ['Reminder…', 'Edit details', 'Party', 'Add a picture', 'Move', 'Time zone', 'End', 'Delete', '◀ Back']);
  const before = JSON.stringify(await w.store.get(G, 1));
  for (const [id, v] of [['ev:1'], ['edit:1'], ['party:1:0'], ['pic:1'], ['move:1'], ['moveto:1', [OTHER]], [`moved:1:${OTHER}`], ['end:1'], ['ended:1'], ['del:1'], ['deleted:1'], ['rem:1', ['-1']], ['add:1', [B]], ['rm:1', [B]]]) { const i = await w.press(A, id, v); assert.match(text(i), /Only this event\u2019s host or staff/, id); assert.ok(!i.modal); }
  for (const [id, v] of [['create'], ['tz:h'], ['tzset:h', ['UTC']]]) assert.match(text(await w.press(A, id, v)), /Only event hosts and staff/, id);
  assert.equal(JSON.stringify(await w.store.get(G, 1)), before); assert.deepEqual(await w.roster(), {});
  w.settings.event_channel = null; assert.match(text(await w.open(HOST)), /Events are off/);
});

test('a draft keeps its choices, belongs to its host, and survives a form that needs fixing', async () => {
  const w = await world(), form = await w.create(HOST, { reminder: 180 }), token = form.modal.custom_id.split(':')[2], good = { title: 'Fair', description: 'x', when: 'tomorrow 7pm', max: '' };
  assert.match(text(await w.press(STAFF, `draft:${token}`)), /form expired/); assert.match(text(await w.submit(STAFF, form.modal, good)), /form expired/); assert.equal(w.sent.length, 0);
  const bad = await w.submit(HOST, form.modal, { ...good, when: 'whenever' }); assert.match(text(bad), /What you wrote.*whenever/s); assert.deepEqual(ids(bad.out.at(-1)), [`evt:draft:${token}`]);
  assert.match(text(await w.press(HOST, `draft:${token}`)), /3 hours before/);
  assert.match(text(await w.submit(HOST, form.modal, good)), /Event posted/); assert.match(text(await w.submit(HOST, form.modal, good)), /form expired/); assert.equal(w.sent.length, 1);
  assert.match(text(await w.upload(HOST, (await w.press(HOST, 'pic:1')).modal, { contentType: 'application/pdf', size: 1 })), /must be a PNG/);
});

test('the picture and reminder change on their own, without touching anything else', async () => {
  const w = await world(); await w.post({ location: 'The Square' }, { timezone: 'Europe/London' }); await w.press(HOST, 'tzset:h', ['UTC']); const was = await w.store.get(G, 1);
  assert.match(text(await w.press(HOST, 'rem:1', ['-1'])), /No reminder/);
  assert.match(text(await w.upload(HOST, (await w.press(HOST, 'pic:1')).modal, { contentType: 'image/png', size: 10, url: 'https://x/y.png' })), /Event updated/);
  const now = await w.store.get(G, 1); assert.equal(now.reminder_minutes, null); assert.match(now.image_name, /png$/); assert.equal(w.sent[0].payload.files[0].name, now.image_name);
  for (const k of ['title', 'description', 'location', 'timezone', 'max_players', 'role_id']) assert.equal(now[k], was[k], k); assert.equal(+now.starts_at, +was.starts_at);
  assert.equal(await w.store.zone(HOST), 'UTC', 'the host\u2019s own time zone is left alone');
  assert.match(text(await w.submit(HOST, (await w.press(HOST, 'tztype:e1')).modal, { zone: 'Nowhere/Land' })), /isn\u2019t a time zone/);
  assert.match(text(await w.submit(HOST, (await w.press(HOST, 'tztype:e1')).modal, { zone: 'america/halifax' })), /A Frosty Reception/); assert.equal(await w.store.zone(HOST), 'America/Halifax');
});

test('ending, deleting and changing the party ask or confirm, then show the result', async () => {
  const w = await world(); await w.post(); await w.click(A, 'going');
  const people = await w.press(HOST, 'party:1:0'); assert.match(text(people), /Name 2/);
  assert.match(text(await w.press(HOST, 'add:1', [B], { users: new Map([[B, { bot: true }]]) })), /not a bot/);
  for (const id of ['end:1', 'del:1']) { await w.press(HOST, id); assert.equal((await w.store.get(G, 1)).status, 'open', id); }
  assert.match(text(await w.press(HOST, 'deleted:1')), /Event deleted/); assert.equal((await w.store.get(G, 1)).status, 'cancelled'); assert.equal(w.posts.size, 0);
});
