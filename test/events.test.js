import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { EventStore, EventBoard, eventCommand, eventPayload, parseWhen, formatWhen, checkImage, eventsOn, validZone } from '../src/events.js';
import { GuildConfigStore } from '../src/guild-settings.js';
import { setupCommand, handleSetup, setupCheck } from '../src/setup-command.js';

const G = '1566203164464513104', CH = '1570000000000000600', OTHER = '1570000000000000601', HOSTS = '1570000000000000700';
const HOST = '1111111111111111111', A = '2222222222222222222', B = '3333333333333333333', C = '4444444444444444444', STAFF = '5555555555555555555';
const CT = 'America/Chicago', NOW = Date.parse('2026-12-23T18:00:00Z'); // Wednesday noon in Chicago
const can = (...bits) => ({ has: b => [b].flat().every(x => bits.includes(x)) });
const ME = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ManageRoles];

// A small Discord: one server, its roles, members, channels, posts and DMs.
async function world({ canMakeRoles = true } = {}) {
  const db = new PGlite();
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new EventStore(pool); await store.init();
  const w = { store, roles: new Map(), held: new Map(), posts: new Map(), sent: [], dms: [], logs: [], threads: new Map(), ids: 1580000000000000000n, settings: { event_channel: CH, event_host_roles: [HOSTS] } };
  const id = () => String(++w.ids), err = code => Object.assign(new Error('Discord'), { code });
  const member = u => ({ id: u, permissions: can(...(u === STAFF ? [8n] : [])), roles: { cache: new Map(u === HOST ? [[HOSTS, {}]] : []),
    add: async r => { if (!w.roles.has(r)) throw err(10011); w.held.set(u, new Set([...(w.held.get(u) ?? []), r])); }, remove: async r => { if (!w.roles.has(r)) throw err(10011); w.held.get(u)?.delete(r); } } });
  const channel = c => ({ id: c, permissionsFor: who => who?.me ? can(...ME) : can(P.ViewChannel, ...(c === OTHER ? [] : [P.SendMessages])),
    send: async p => { if (w.sendFails) throw err(50013); const m = { id: id(), channel: c, payload: p, edit: async e => { m.payload = { ...m.payload, ...e }; } }; w.posts.set(m.id, m); w.sent.push(m); return m; },
    messages: { fetch: async m => { if (!w.posts.has(m)) throw err(10008); return w.posts.get(m); }, delete: async m => { if (!w.posts.delete(m)) throw err(10008); } } });
  const channels = new Map([[CH, channel(CH)], [OTHER, channel(OTHER)]]);
  w.guild = { id: G, channels: { cache: channels }, members: { me: { me: true }, fetch: async u => member(u) },
    roles: { create: async o => { if (!canMakeRoles) throw err(50013); const r = { id: id(), ...o }; w.roles.set(r.id, r); return r; }, delete: async r => { if (!w.roles.delete(r)) throw err(10011); }, edit: async (r, o) => Object.assign(w.roles.get(r), o) } };
  const client = { guilds: { fetch: async () => w.guild }, channels: { fetch: async c => channels.get(c) ?? w.threads.get(c) ?? (() => { throw err(10003); })() }, users: { fetch: async u => ({ send: async p => w.dms.push([u, p]) }) } };
  w.board = new EventBoard({ store, client, settingsFor: async () => w.settings, report: async (g, p) => w.logs.push(p) });
  const base = user => { const i = { guildId: G, guild: w.guild, user: { id: user }, member: member(user), out: [], deferred: false, replied: false, isChatInputCommand: () => false, isButton: () => false, isModalSubmit: () => false,
    reply: async p => { i.replied = true; i.out.push(p); }, editReply: async p => { i.out.push(p); }, followUp: async p => { i.out.push(p); }, deferReply: async () => { i.deferred = true; }, deferUpdate: async () => { i.deferred = true; }, showModal: async m => { i.modal = m; } }; return i; };
  w.command = async (user, sub, o = {}) => { const i = base(user); i.isChatInputCommand = () => true; const get = k => o[k] ?? null; i.options = { getSubcommand: () => sub, getString: get, getInteger: get, getAttachment: get, getChannel: get, getRole: get, getUser: get }; await w.board.handle(i); return i; };
  w.click = async (user, action, no = 1) => { const i = base(user); i.isButton = () => true; i.customId = `event:${action}:${no}`; await w.board.handle(i); return i; };
  w.submit = async (user, modal, values) => { const i = base(user); i.isModalSubmit = () => true; i.customId = modal.custom_id; i.fields = { getTextInputValue: k => values[k] ?? '' }; await w.board.handle(i); return i; };
  w.post = async (values = {}, o = {}, user = HOST) => { const i = await w.command(user, 'create', o); assert.ok(i.modal, JSON.stringify(i.out)); return w.submit(user, i.modal, { title: 'A Frosty Reception', description: 'Level 4-7. See #none', when: 'tomorrow 10:00 AM', max: '2', ...values }); };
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
  assert.match(text(await w.command(HOST, 'add', { event: 1, player: { id: C } })), /Player added/);
  assert.equal(await w.has(C), true);
  assert.match(text(await w.command(HOST, 'remove', { event: 1, player: { id: C } })), /Player removed/);
  assert.equal(await w.has(C), false);
});

test('only host roles and staff can post; only the host or staff can change an event', async () => {
  const w = await world();
  assert.match(text(await w.command(A, 'create')), /Only event hosts and staff/);
  assert.ok((await w.command(STAFF, 'create')).modal);
  await w.post();
  for (const i of [await w.click(A, 'edit'), await w.click(A, 'delete'), await w.click(A, 'confirm'), await w.command(A, 'end', { event: 1 })]) assert.match(text(i), /Only this event\u2019s host or staff/);
  assert.equal((await w.store.get(G, 1)).status, 'open');
  assert.match(text(await w.command(HOST, 'create', { channel: { id: OTHER } })), /You can\u2019t post in/);
  assert.match(text(await w.command(HOST, 'create', { ping: { id: G, mentionable: false } })), /permission to ping/);
  assert.match(text(await w.command(HOST, 'create', { ping: { id: HOSTS, mentionable: false } })), /permission to ping/);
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
  assert.match(text(await w.command(HOST, 'end', { event: 1 })), /Event ended/);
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
  assert.match(text(await w.command(A, 'list')), /you\u2019re in/);
  const next = await w.command(HOST, 'create'); assert.match(JSON.stringify(next.modal), /Europe\/London/);
  assert.ok(eventCommand.options.every(o => o.description.length <= 100 && (o.options ?? []).every(x => x.description.length <= 100)));
  const big = eventPayload({ ...(await w.store.get(G, 1)), description: 'x'.repeat(4000) }, Array.from({ length: 100 }, (_, n) => ({ player_id: String(1e17 + n), response: 'going' })));
  assert.ok(big.embeds[0].fields.every(f => f.value.length <= 1024));
});

test('/ledger-setup events turns events on, manages hosts and checks permissions', async () => {
  const w = await world(), store = new GuildConfigStore(w.pool); await store.init();
  const run = o => handleSetup({ guildId: G, guild: w.guild, user: { id: STAFF }, memberPermissions: can(P.ManageGuild), options: { getSubcommand: () => 'events', getString: k => o[k] ?? null, getChannel: k => o[k] ?? null, getRole: k => o[k] ?? null, getBoolean: k => o[k] ?? null } }, { store });
  assert.match(JSON.stringify(await run({})), /Events are \*\*off/);
  await run({ channel: { id: CH, type: 0 }, add_host: { id: HOSTS }, timezone: 'america/new_york' });
  assert.deepEqual((await store.get(G)).settings, { event_channel: CH, event_host_roles: [HOSTS], event_timezone: 'America/New_York' });
  await assert.rejects(run({ timezone: 'Mars' }), /must be a time zone/); await assert.rejects(run({ add_host: { id: G } }), /not @everyone/);
  await run({ remove_host: { id: HOSTS } }); assert.equal((await store.get(G)).settings.event_host_roles, undefined);
  assert.match(JSON.stringify(setupCheck(await store.get(G), { ...w.guild, roles: { cache: new Map() } }, { permissions: can() })), /party role/);
  await run({ turn_off: true }); assert.equal(eventsOn((await store.get(G)).settings), false);
  for (const quests of [true, false]) for (const sub of setupCommand({ quests }).options) for (const o of sub.options ?? []) { assert.ok((o.choices?.length ?? 0) <= 25); assert.ok(o.description.length <= 100); assert.ok(!o.choices?.some(c => c.value?.startsWith?.('event_'))); }
});
