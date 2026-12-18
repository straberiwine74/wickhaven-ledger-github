import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { ChannelType } from 'discord.js';
import { TicketStore, DEFAULT_TYPE, typeKey, pingRoleFor, ticketsOn, transcriptText, panelPayload, ticketCard, openTicket, resolveTicket, handleTicket } from '../src/tickets.js';

const G = '1566203164464513104', TCH = '1570000000000000500', ARCH = '1570000000000000501', MOD = '1553523287412449310', HARASS = '1570000000000000502';
const P1 = '1111111111111111111', STAFF = '2222222222222222222';
async function setup() {
  const db = new PGlite();
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new TicketStore(pool); await store.init();
  return store;
}

test('types default to General help, and custom types replace it', async () => {
  const store = await setup();
  assert.deepEqual((await store.types(G)).map(t => t.type_key), ['help']);
  assert.equal(typeKey('Harassment report!'), 'harassment-report');
  await store.addType({ guildId: G, name: 'Help', by: P1 });
  await store.addType({ guildId: G, name: 'Harassment report', pingRole: HARASS, emoji: '🛡️', by: P1 });
  let r = await store.addType({ guildId: G, name: 'harassment REPORT', pingRole: HARASS, by: P1 });
  assert.ok(r.updated);
  assert.deepEqual((await store.types(G)).map(t => t.type_key), ['help', 'harassment-report']);
  await assert.rejects(store.addType({ guildId: G, name: '!!!', by: P1 }), /type name/);
  assert.equal(pingRoleFor(await store.type(G, 'harassment-report'), { review_ping_role: MOD }), HARASS);
  assert.equal(pingRoleFor(DEFAULT_TYPE, { review_ping_role: MOD }), MOD);
  assert.ok(await store.removeType(G, 'help'));
  assert.equal(panelPayload(await store.types(G)).components[0].components.length, 1);
  assert.ok(ticketsOn({ ticket_channel: TCH, ticket_archive_channel: ARCH }));
  assert.ok(!ticketsOn({ ticket_channel: TCH }));
});

test('tickets number per server, claim once, and close when the thread is deleted', async () => {
  const store = await setup();
  const a = await store.create({ guildId: G, type: DEFAULT_TYPE, playerId: P1, subject: 'Help\nme', details: 'Stuck' });
  const b = await store.create({ guildId: G, type: DEFAULT_TYPE, playerId: P1, subject: 'Again', details: 'x' });
  const other = await store.create({ guildId: '1999999999999999999', type: DEFAULT_TYPE, playerId: P1, subject: 'Other', details: 'x' });
  assert.deepEqual([a.ticket_no, b.ticket_no, other.ticket_no], [1, 2, 1]);
  assert.equal(a.subject, 'Help me');
  assert.equal(await store.openCount(G, P1), 2);
  await store.setThread(G, 1, '1570000000000000600');
  assert.ok(await store.claim(G, 1));
  assert.equal(await store.claim(G, 1), null);
  await store.release(G, 1);
  assert.ok(await store.claim(G, 1));
  await store.finish({ guildId: G, no: 1, by: STAFF, resolution: 'Done', archiveUrl: 'https://discord.com/channels/x' });
  assert.equal(await store.openCount(G, P1), 1);
  await store.setThread(G, 2, '1570000000000000601');
  assert.equal((await store.closeByThread('1570000000000000601')).status, 'closed');
  assert.equal(await store.closeByThread('1570000000000000601'), null);
});

test('transcript and ticket card', () => {
  const t = { ticket_no: 7, subject: 'Lost my sheet', type_name: 'General help', player_id: P1, opened_at: new Date('2026-12-18T10:00:00Z'), details: 'Help!' };
  const msgs = [{ createdTimestamp: Date.parse('2026-12-18T10:05:00Z'), author: { id: P1, username: 'kettle' }, content: 'hi', embeds: [], attachments: new Map([['1', { url: 'https://cdn/x.png' }]]) },
    { createdTimestamp: Date.parse('2026-12-18T10:06:00Z'), author: { id: STAFF, username: 'pot', bot: true }, member: { displayName: 'Pot' }, content: '', embeds: [{ title: 'Card', description: 'Body' }] }];
  const text = transcriptText(t, msgs, 'Wickhaven');
  assert.match(text, /Ticket #7: Lost my sheet/);
  assert.match(text, /\[2026-12-18 10:05 UTC\] kettle \(1111111111111111111\): hi\n {4}\[attachment\] https:\/\/cdn\/x.png/);
  assert.match(text, /Pot \(2222222222222222222\) \[bot\]: \[card\] Card: Body/);
  const card = ticketCard(t, MOD);
  assert.deepEqual(card.allowedMentions, { parse: [], users: [P1], roles: [MOD] });
  assert.equal(card.components[0].components[0].data.custom_id, 'ticket:resolve:7');
});

// A fake Discord with a ticket channel and an archive (text or forum).
function discord({ archiveType = ChannelType.GuildText } = {}) {
  const sent = { thread: [], archive: [], dms: [], added: [] };
  const channels = {};
  let n = 700;
  const makeThread = () => {
    const thread = { id: `1570000000000000${n++}`, locked: false, archived: false, deleted: false,
      members: { add: async id => sent.added.push(id) }, send: async p => { sent.thread.push(p); return { id: 'm' }; },
      setLocked: async v => { thread.locked = v; }, setArchived: async v => { thread.archived = v; }, delete: async () => { thread.deleted = true; },
      messages: { fetch: async () => new Map() } };
    channels[thread.id] = thread; d.thread = thread;
    return thread;
  };
  const perms = { has: () => true };
  channels[TCH] = { id: TCH, type: ChannelType.GuildText, permissionsFor: () => perms, threads: { create: async () => makeThread() } };
  channels[ARCH] = { id: ARCH, type: archiveType, send: async p => { sent.archive.push(p); return { id: '1570000000000000800' }; }, threads: { create: async o => { sent.archive.push(o.message); return { id: '1570000000000000801' }; } } };
  const client = { user: { id: '1570000000000000999' }, channels: { fetch: async id => channels[id] ?? null }, users: { fetch: async id => ({ send: async p => sent.dms.push([id, p]) }) } };
  const d = { client, sent, thread: null };
  return d;
}
const fields = v => ({ getTextInputValue: k => v[k] });
test('open and resolve a ticket end to end', async () => {
  const store = await setup();
  const settings = { ticket_channel: TCH, ticket_archive_channel: ARCH, review_ping_role: MOD, ticket_max_open: 1 };
  const d = discord();
  const reports = [];
  const ctx = { store, settings, report: async p => reports.push(p), serverName: 'Wickhaven' };
  const open = { guildId: G, user: { id: P1, username: 'kettle' }, client: d.client, fields: fields({ subject: 'Need a respec', details: 'Wrong feat' }) };
  const r = await openTicket(open, 'help', ctx);
  assert.match(r.embeds[0].title, /Ticket #1 opened/);
  assert.deepEqual(d.sent.added, [P1]);
  assert.match(d.sent.thread[0].content, /<@&1553523287412449310>/);
  await assert.rejects(openTicket(open, 'help', ctx), /already have 1 open ticket/);
  await assert.rejects(openTicket(open, 'nope', { ...ctx, settings: { ...settings, ticket_max_open: 0 } }), /no longer exists/);

  const ledger = { guildConfig: { get: async () => ({ settings: { staff_roles: ['1570000000000000900'] } }) } };
  const inThread = (user, roles = []) => ({ guildId: G, channelId: d.thread.id, client: d.client, user: { id: user }, member: { permissions: { has: () => false }, roles: { cache: new Map(roles.map(x => [x, {}])) } },
    options: { getSubcommand: () => 'resolve', getString: () => 'Fixed it' } });
  await assert.rejects(handleTicket(inThread('3333333333333333333'), ledger, G, ctx), /Only the player/);
  const done = await handleTicket(inThread(STAFF, ['1570000000000000900']), ledger, G, ctx);
  assert.match(done.embeds[0].title, /resolved/);
  assert.equal(d.sent.archive.length, 1);
  assert.equal(d.sent.archive[0].files[0].name, 'ticket-1.txt');
  assert.match(d.sent.archive[0].files[0].attachment.toString(), /Resolved .* Fixed it/);
  assert.ok(d.thread.locked && d.thread.archived && !d.thread.deleted);
  assert.equal(d.sent.dms[0][0], P1);
  assert.equal((await store.get(G, 1)).status, 'resolved');
  await assert.rejects(resolveTicket(inThread(STAFF), await store.get(G, 1), '', ctx), /already resolved/);
});

test('forum archive and delete cleanup; a failed archive keeps the ticket open', async () => {
  const store = await setup();
  const d = discord({ archiveType: ChannelType.GuildForum });
  const settings = { ticket_channel: TCH, ticket_archive_channel: ARCH, review_ping_role: MOD, ticket_cleanup: 'delete' };
  const ctx = { store, settings, serverName: 'Wickhaven' };
  await openTicket({ guildId: G, user: { id: P1, username: 'kettle' }, client: d.client, fields: fields({ subject: 'Idea', details: 'More taverns' }) }, 'help', ctx);
  const me = { guildId: G, client: d.client, user: { id: P1 } };
  await resolveTicket(me, await store.get(G, 1), '', ctx);
  assert.ok(d.thread.deleted);
  assert.equal(d.sent.dms.length, 0); // the player resolved it themselves

  await openTicket({ guildId: G, user: { id: P1, username: 'kettle' }, client: d.client, fields: fields({ subject: 'Again', details: 'x' }) }, 'help', ctx);
  const broken = { ...d.client, channels: { fetch: async id => id === ARCH ? null : d.client.channels.fetch(id) } };
  await assert.rejects(resolveTicket({ ...me, client: broken }, await store.get(G, 2), '', ctx), /archive channel/);
  assert.equal((await store.get(G, 2)).status, 'open');
});
