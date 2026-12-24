import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { EventStore, EventBoard, eventCommand, eventPayload } from '../src/events.js';
import { SceneStore } from '../src/scenes.js';
import { splitText, hookName, uploadLimit } from '../src/event-move.js';
import { checkCommand } from './fixtures/interactions.js';

const G = '1566203164464513104', FROM = '1570000000000000600', TO = '1570000000000000601', CLOSED = '1570000000000000602', BOT = '1500000000000000001', TUPPER = '1500000000000000002';
const HOST = '1111111111111111111', A = '2222222222222222222', B = '3333333333333333333', STAFF = '5555555555555555555';
const NEED = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory, P.ManageWebhooks, P.CreatePublicThreads, P.SendMessagesInThreads, P.ManageThreads];
const can = bits => ({ has: b => [b].flat().every(x => bits.includes(x)) });
const err = code => Object.assign(new Error(`Discord ${code}`), { code });
const db = new PGlite(), pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
const scenes = new SceneStore(pool); await scenes.init(); await new EventStore(pool).init();
test.after(() => db.close());

// A small Discord with channels, threads, webhooks and messages fetched in pages like the real one.
async function world({ thread = true, image = false } = {}) {
  for (const t of ['ledger_event_signups', 'ledger_events', 'ledger_scenes']) await db.query(`DELETE FROM ${t}`);
  await scenes.loadChannels();
  const store = new EventStore(pool); await store.init();
  const w = { store, ids: 1580000000000000000n, channels: new Map(), logs: [], hooks: [], calls: [], bits: { [FROM]: NEED, [TO]: NEED, [CLOSED]: NEED }, time: 0, got: [] };
  const id = () => String(++w.ids);
  const user = (u, bot = false) => ({ id: u, username: `user${u[0]}`, bot, displayAvatarURL: () => `https://cdn/${u}.png` });
  const room = (cid, type, extra = {}) => {
    const c = { id: cid, type, guildId: G, name: `room${cid.slice(-1)}`, log: new Map(), permissionsFor: who => can(who?.me ? w.bits[extra.parentId ?? cid] : cid === CLOSED ? [P.ViewChannel] : [P.ViewChannel, P.SendMessages]), ...extra,
      put(m) { const x = { id: id(), author: user(BOT, true), content: '', embeds: [], attachments: new Map(), system: false, ...m }; x.edit = async p => { w.calls.push(['edit', x.id]); if (x.locked) throw err(50013); Object.assign(x, p); return x; }; x.delete = async () => { c.log.delete(x.id); w.deleted(x.id); };
        x.startThread = async o => { if (w.noThreads) throw err(50013); w.calls.push(['thread', o.name]); return w.thread(x.id, c.id, o.name); }; c.log.set(x.id, x); return x; },
      send: async p => { if (w.sendFails?.(c, p)) throw err(50013); w.calls.push(['send', cid]); return c.put({ ...p, embeds: (p.embeds ?? []).map(e => ({ ...e, ...(e.image && p.files ? { image: { url: 'https://cdn.discordapp.com/attachments/1/2/pic.png' } } : {}) })) }); },
      createWebhook: async o => { if (w.hookFails) throw err(w.hookFails); w.calls.push(['hook']); const h = { id: id(), name: o.name, gone: false, delete: async () => { h.gone = true; }, send: async p => { if (h.gone) throw err(10015); await w.onCopy?.(p); if (w.copyFails?.(p)) throw err(w.failCode ?? 40005); const at = w.channels.get(p.threadId); return at.put({ ...p, webhookId: h.id, applicationId: BOT, author: { id: h.id, username: p.username, bot: true } }); } }; w.hooks.push(h); return h; },
      messages: { fetch: async o => { if (o.message) { const m = c.log.get(o.message); if (!m) throw err(10008); return m; } if (w.readFails) throw err(50001); w.calls.push(['page', o.after]);
        return new Map([...c.log.values()].filter(m => BigInt(m.id) > BigInt(o.after)).sort((a, b) => BigInt(a.id) > BigInt(b.id) ? 1 : -1).slice(0, o.limit).reverse().map(m => [m.id, m])); }, delete: async m => { if (!c.log.delete(m)) throw err(10008); await w.deleted(m); } } };
    w.channels.set(cid, c); return c;
  };
  w.thread = (tid, parentId, name) => { const t = room(tid, 11, { parentId, name, archived: false, autoArchiveDuration: 4320, people: new Set(),
    members: { fetch: async () => { if (w.noList) throw err(50001); return new Map([...t.people].map(p => [p, { id: p }])); }, add: async p => { t.people.add(p); } }, edit: async o => { if (w.noLock) throw err(50013); Object.assign(t, o); }, delete: async () => { w.channels.delete(tid); w.calls.push(['threadgone', tid]); await scenes.end({ guildId: G, channelId: tid, by: 'system' }); } }); return t; };
  w.deleted = m => w.board.postDeleted(m);
  room(FROM, 0); room(TO, 0); room(CLOSED, 0);
  const member = u => ({ id: u, displayName: `Name ${u[0]}`, user: user(u, u === TUPPER), displayAvatarURL: () => `https://cdn/m${u}.png`, permissions: { has: () => u === STAFF }, roles: { cache: new Map(), add: async () => {}, remove: async () => {} } });
  w.guild = { id: G, premiumTier: 0, channels: { cache: w.channels }, members: { me: { me: true }, fetch: async u => { if (u === '9') throw err(10007); return member(u); } }, roles: { delete: async () => {} } };
  w.board = new EventBoard({ store, settingsFor: async () => ({ event_channel: FROM }), report: async (g, p) => w.logs.push(p), sceneMoved: m => scenes.move(m), clock: () => w.time, get: async (url, limit) => { w.got.push(url); if (/broken/.test(url)) throw new Error('gone'); return Buffer.from(url); },
    client: { user: { id: BOT }, guilds: { fetch: async () => w.guild }, users: { fetch: async () => ({ send: async () => {} }) }, channels: { fetch: async c => { if (w.fetchFails === c) throw err(50001); if (!w.channels.has(c)) throw err(10003); return w.channels.get(c); } } } });
  const ev = await store.create({ guildId: G, hostId: HOST, title: 'Frost Fair', description: 'Come along', location: null, startsAt: new Date(Date.now() + 864e5), timezone: 'UTC', max: 1, channelId: FROM, imageName: image ? 'event-1.png' : null, reminder: 60 });
  await store.setRole(ev, '77'); ev.role_id = '77';
  const from = w.channels.get(FROM), post = from.put({ ...eventPayload(ev, []), ...(image ? { attachments: new Map([['1', { url: 'https://cdn.discordapp.com/attachments/1/2/pic.png' }]]) } : {}) });
  await store.setPost(ev, post.id);
  for (const [p, want] of [[A, 'going'], [B, 'going']]) await store.respond({ guildId: G, no: 1, playerId: p, want });
  w.old = post; if (thread) w.oldThread = w.thread(post.id, FROM, 'Frost Fair chat');
  const base = u => { const i = { guildId: G, guild: w.guild, user: { id: u }, member: member(u), createdTimestamp: 0, out: [], deferred: false, replied: false, isChatInputCommand: () => false, isButton: () => false, isModalSubmit: () => false,
    reply: async p => { i.replied = true; i.out.push(p); }, editReply: async p => { if (w.time > 15 * 60000 && i.createdTimestamp === 0) throw err(50027); i.out.push(p); }, deferReply: async () => { i.deferred = true; }, deferUpdate: async () => { i.deferred = true; } }; return i; };
  w.move = async (u = HOST, to = TO) => { const i = base(u); i.isChatInputCommand = () => true; i.options = { getSubcommand: () => 'move', getInteger: () => 1, getChannel: () => ({ id: to }) }; await w.board.handle(i); return i; };
  w.press = async (u, customId) => { const i = base(u); i.createdTimestamp = 1; i.isButton = () => true; i.customId = customId; await w.board.handle(i); return i; };
  w.say = (content, o = {}) => w.oldThread.put({ content, author: user(o.by ?? A), ...o });
  w.event = () => store.get(G, 1);
  w.newThread = async () => w.channels.get((await w.event()).message_id);
  w.copies = async () => [...(await w.newThread()).log.values()].filter(m => m.webhookId);
  return w;
}
const text = i => JSON.stringify(i.out.at(-1));
const buttons = p => (p.components ?? []).flatMap(r => r.toJSON().components.map(c => c.custom_id));

test('names, long text and upload limits', () => {
  assert.doesNotMatch(hookName('Discord Clyde fan'), /discord|clyde/i); assert.ok(hookName('🐉'.repeat(100)).length <= 80); assert.equal(hookName('  '), 'Unknown');
  for (const t of ['word '.repeat(1000), 'x'.repeat(4500), `${'a'.repeat(1500)}\n${'b'.repeat(1500)}`, '🐉'.repeat(1500)]) { const parts = splitText(t); assert.equal(parts.join(''), t); assert.ok(parts.every(p => p.length <= 2000 && p.isWellFormed())); }
  assert.deepEqual([0, 1, 2, 3].map(t => uploadLimit({ premiumTier: t }) / 1048576), [10, 10, 50, 100]);
  checkCommand(eventCommand); assert.deepEqual(eventCommand.options.find(o => o.name === 'move').options.map(o => [o.name, o.required]), [['event', true], ['channel', true]]);
});
test('moves the post, picture and thread; signups, role and reminder stay; originals can be deleted without cancelling', async () => {
  const w = await world({ image: true }), before = await w.event(), roster = await w.store.signups(before);
  w.oldThread.people.add(A).add('9').add(TUPPER); w.say('Hello all');
  const i = await w.move(), after = await w.event(), post = w.channels.get(TO).log.get(after.message_id);
  assert.deepEqual({ ...after, channel_id: 0, message_id: 0 }, { ...before, channel_id: 0, message_id: 0 }); assert.equal(after.channel_id, TO); assert.notEqual(after.message_id, before.message_id);
  assert.deepEqual(await w.store.signups(after), roster); assert.deepEqual(roster.map(s => s.response).sort(), ['going', 'waitlist']);
  assert.ok(buttons(post).includes('event:going:1')); assert.equal(post.files[0].name, 'event-1.png'); assert.equal(post.content, '');
  assert.equal((await w.newThread()).name, 'Frost Fair chat'); assert.equal((await w.newThread()).id, after.message_id, 'reminders find the thread by the post ID');
  assert.deepEqual(w.old.components, []); assert.match(w.old.content, new RegExp(after.message_id)); assert.equal(w.oldThread.locked, true);
  assert.deepEqual([...(await w.newThread()).people].sort(), [HOST, A, B].sort()); assert.ok(w.hooks[0].gone); assert.match(JSON.stringify(w.logs), /Event moved: Frost Fair/);
  assert.ok(w.store.posts.has(after.message_id) && !w.store.posts.has(before.message_id));
  // Nothing is deleted until someone chooses to.
  assert.ok(w.channels.get(FROM).log.has(before.message_id) && w.channels.has(before.message_id));
  const [del] = buttons(i.out.at(-1)); assert.ok(del.length <= 100);
  assert.match(text(await w.press(A, del)), /Only this event\u2019s host or staff/); assert.ok(w.channels.has(before.message_id));
  assert.match(text(await w.press(HOST, del)), /Originals deleted/);
  assert.ok(!w.channels.get(FROM).log.has(before.message_id) && !w.channels.has(before.message_id)); assert.equal((await w.event()).status, 'open');
  await w.board.postDeleted(after.message_id); assert.equal((await w.event()).status, 'cancelled', 'deleting the new post still cancels');
});
test('copies every message in order past 100, with name, picture, embeds and files, and pings no one', async () => {
  const w = await world();
  w.say('', { system: true, author: { id: A, username: 'x' } });
  for (let n = 0; n < 230; n++) w.say(`line ${n}`, { by: n % 2 ? A : B });
  w.say('@everyone <@2222222222222222222> hi', { webhookId: '88', author: { id: '88', username: 'Lira Moonclaw', bot: true, displayAvatarURL: () => 'https://cdn/lira.png' } });
  w.say('y'.repeat(3900)); w.say('see https://x.y', { embeds: [{ type: 'link', url: 'https://x.y', title: 'Preview' }] });
  w.say('', { author: { id: '89', username: 'Dice', bot: true }, embeds: [{ data: { type: 'rich', title: 'Roll', description: '1d20', proxy: 1, image: { url: 'https://cdn.discordapp.com/attachments/1/2/dice.png?ex=1', proxy_url: 'p' } } }] });
  w.say('map', { attachments: new Map([['1', { name: 'map.png', url: 'https://cdn.discordapp.com/a/map.png', size: 100, description: 'The map' }]]) });
  await w.move(); const c = await w.copies();
  assert.deepEqual(c.slice(0, 230).map(m => m.content), Array.from({ length: 230 }, (_, n) => `line ${n}`));
  assert.ok(w.calls.filter(x => x[0] === 'page').length >= 4);
  assert.deepEqual([c[1].username, c[1].avatarURL], ['Name 2', `https://cdn/m${A}.png`]); assert.deepEqual([c[230].username, c[230].avatarURL], ['Lira Moonclaw', 'https://cdn/lira.png']);
  assert.ok(c.every(m => assert.deepEqual(m.allowedMentions, { parse: [] }) === undefined));
  assert.equal(c[231].content + c[232].content, 'y'.repeat(3900)); assert.equal(c[233].embeds.length, 0, 'link previews come back by themselves');
  assert.deepEqual(c[234].embeds, [{ title: 'Roll', description: '1d20', image: { url: 'attachment://card-0-image.png' } }]); assert.equal(c[234].files[0].name, 'card-0-image.png');
  assert.deepEqual([c[235].content, c[235].files[0].name, c[235].files[0].description], ['map', 'map.png', 'The map']); assert.equal(c.length, 236);
});
test('copies never earn AP or XP, move scenes or set off alerts, and a tracked scene follows the thread', async () => {
  const w = await world(); await scenes.join({ guildId: G, channelId: w.oldThread.id, title: 'Fair', playerId: A, characterName: 'Lira' }); await scenes.join({ guildId: G, channelId: w.oldThread.id, playerId: B, characterName: 'Bram' });
  await scenes.recordPost({ guildId: G, channelId: w.oldThread.id, playerId: A, messageId: '5', time: Date.now() });
  w.say('Lira waves.', { webhookId: '88', author: { id: '88', username: 'Lira', bot: true } });
  const i = await w.move(), [copy] = await w.copies(), tid = (await w.newThread()).id;
  assert.ok(w.board.isCopy(copy)); w.board.copyHooks.clear(); assert.ok(w.board.isCopy(copy), 'still known after a restart');
  assert.ok(!w.board.isCopy({ webhookId: '88', applicationId: TUPPER }) && !w.board.isCopy({ webhookId: '88', applicationId: null }) && !w.board.isCopy({ webhookId: null, applicationId: BOT }));
  await w.press(HOST, buttons(i.out.at(-1))[0]);
  const s = await scenes.inChannel(G, tid); assert.equal(s?.last_post_player, A, 'same scene, same turn, not ended by the old thread going away');
  // bot.js starts the bot when it's loaded, so its order is checked from the text: copies are skipped before anything counts them.
  const src = readFileSync(new URL('../src/bot.js', import.meta.url), 'utf8'), at = src.indexOf('Events.MessageCreate'), skip = src.indexOf('if (ledger.events.isCopy(message)) return;', at);
  for (const later of ['gathering(message, rt)', 'ledger.alerts.handle(message)', 'ledger.scenes.recordByName', 'ledger.record(', 'ledger.rpxp.bank(', 'handleAliasReply(message']) assert.ok(skip > at && skip < src.indexOf(later, at), later);
  // Deleting originals: neither delete handler touches saved AP or XP.
  for (const e of ['Events.ThreadDelete', 'Events.MessageDelete']) assert.doesNotMatch(src.slice(src.indexOf(`client.on(${e}`), src.indexOf('\n});', src.indexOf(`client.on(${e}`))), /ledger\.(record|adjust|award|rpxp)/);
});
test('nothing changes when a permission is missing, in either channel', async () => {
  for (const [ch, bit, name] of [[TO, P.ManageWebhooks, 'Manage Webhooks'], [TO, P.CreatePublicThreads, 'Create Public Threads'], [TO, P.SendMessagesInThreads, 'Send Messages in Threads'], [TO, P.EmbedLinks, 'Embed Links'], [FROM, P.ReadMessageHistory, 'Read Message History']]) {
    const w = await world(); w.bits[ch] = NEED.filter(b => b !== bit); const before = await w.event();
    assert.match(text(await w.move()), new RegExp(`Nothing was changed.*<#${ch}>: ${name}`)); assert.deepEqual(await w.event(), before); assert.deepEqual(w.calls, []);
  }
  const w = await world(); w.fetchFails = w.old.id; assert.match(text(await w.move()), /couldn\u2019t open the event\u2019s thread/); assert.deepEqual(w.calls, []);
});
test('only the host or staff, only into channels they can use, and not to the same channel', async () => {
  const w = await world();
  assert.match(text(await w.move(A)), /Only this event\u2019s host or staff/); assert.match(text(await w.move(HOST, CLOSED)), /You can\u2019t post in/); assert.match(text(await w.move(HOST, FROM)), /already in that channel/); assert.deepEqual(w.calls, []);
  assert.match(text(await w.move(STAFF)), /Event moved/);
});
test('a move that can\u2019t start is undone and the event stays put', async () => {
  for (const breakIt of [w => { w.noThreads = true; }, w => { w.hookFails = 30007; }, w => { w.sendFails = c => c.id === TO; }, w => { w.store.movePost = async () => { throw new Error('db'); }; }]) {
    const w = await world(); breakIt(w); const before = await w.event();
    assert.match(text(await w.move()), /wasn\u2019t moved/); assert.deepEqual(await w.event(), before); assert.ok(w.store.posts.has(before.message_id));
    assert.equal(w.channels.get(TO).log.size, 0); assert.ok(w.hooks.every(h => h.gone)); assert.notEqual(w.oldThread.locked, true); assert.equal((await w.event()).status, 'open');
  }
});
test('with no thread, only the post moves', async () => {
  const w = await world({ thread: false }); w.bits[TO] = [P.ViewChannel, P.SendMessages, P.EmbedLinks]; const i = await w.move();
  assert.match(text(i), /Event moved/); assert.equal(w.hooks.length, 0); assert.equal((await w.event()).channel_id, TO); assert.ok(!w.channels.has((await w.event()).message_id));
  await w.press(HOST, buttons(i.out.at(-1))[0]); assert.ok(!w.channels.get(FROM).log.has(w.old.id)); assert.equal((await w.event()).status, 'open');
});
test('anything not copied is named and the originals are kept, with no delete button', async () => {
  const w = await world(); w.guild.premiumTier = 0;
  w.say('big one', { attachments: new Map([['1', { name: 'film.mp4', url: 'https://cdn/film', size: 30 * 1048576 }], ['2', { name: 'ok.txt', url: 'https://cdn/ok', size: 5 }]]) }); w.say('lost', { attachments: new Map([['1', { name: 'lost.png', url: 'https://broken', size: 5 }]]) });
  w.say('', { stickers: new Map([['1', { name: 'Wave', format: 3 }]]) }); w.say('after');
  const i = await w.move(), c = await w.copies();
  assert.match(text(i), /some things weren\u2019t copied.*film\.mp4 \(30\.0 MB, too big.*lost\.png/s); assert.deepEqual(buttons(i.out.at(-1)), []);
  assert.ok(c.some(m => m.files?.[0].name === 'ok.txt')); assert.ok(c.some(m => /Not copied: lost\.png/.test(m.content))); assert.ok(c.some(m => /sticker: Wave/.test(m.content))); assert.equal(c.at(-1).content, 'after');
  // A webhook that stops working ends the copy without losing anything.
  const x = await world(); for (let n = 0; n < 5; n++) x.say(`m${n}`); let n = 0; x.failCode = 10015; x.copyFails = () => ++n > 2;
  assert.match(text(await x.move()), /everything after that message/); assert.ok(x.channels.has(x.old.id)); assert.equal((await x.event()).channel_id, TO);
  const y = await world(); y.say('hi'); y.readFails = true; const r = await y.move(); assert.match(text(r), /rest of the thread/); assert.deepEqual(buttons(r.out.at(-1)), []);
});
test('one bad file doesn\u2019t lose the message or the other files', async () => {
  const w = await world(); w.copyFails = p => p.files?.some(f => f.name === 'bad.exe');
  w.say('two files', { attachments: new Map([['1', { name: 'bad.exe', url: 'https://cdn/bad', size: 5 }], ['2', { name: 'good.png', url: 'https://cdn/good', size: 5 }]]) });
  const i = await w.move(), c = await w.copies(); assert.deepEqual(c.map(m => m.content || m.files[0].name).slice(0, 2), ['two files', 'good.png']); assert.match(text(i), /bad\.exe/);
});
test('two moves of one event can\u2019t run at once, and messages posted during the copy are caught', async () => {
  const w = await world(); w.say('first'); let second;
  w.onCopy = async () => { if (second) return; second = await w.move(STAFF, TO); w.say('late one'); };
  await w.move(); assert.match(text(second), /already being moved/); assert.deepEqual((await w.copies()).map(m => m.content), ['first', 'late one']);
});
test('a long move reports in the new thread, or the staff log, once the command has expired', async () => {
  const w = await world(); w.say('slow'); w.onCopy = async () => { w.time = 40 * 60000; }; await w.move();
  const last = [...(await w.newThread()).log.values()].at(-1); assert.equal(last.content, `<@${HOST}>`); assert.deepEqual(last.allowedMentions, { parse: [], users: [HOST] }); assert.equal(buttons(last).length, 2);
  const x = await world(); x.say('slow'); x.onCopy = async () => { x.time = 40 * 60000; x.sendFails = c => c.parentId === TO; }; await x.move(); assert.equal(buttons(x.logs.at(-1)).length, 2);
});
test('keep leaves everything; late posts, a missing permission or the wrong post stop a delete', async () => {
  const w = await world(); w.say('hi'); const i = await w.move(), [del, keep] = buttons(i.out.at(-1));
  assert.match(text(await w.press(HOST, keep)), /Originals kept/); assert.ok(w.channels.has(w.old.id));
  w.bits[FROM] = NEED.filter(b => b !== P.ManageThreads); assert.match(text(await w.press(HOST, del)), /Manage Threads.*Nothing was deleted/); w.bits[FROM] = NEED;
  const stray = w.channels.get(FROM).put({ embeds: [{ footer: { text: 'Event 12' } }] }); assert.match(text(await w.press(HOST, `event:mvdel:1:${FROM}:${stray.id}:0`)), /nothing was deleted/);
  assert.match(text(await w.press(HOST, `event:mvdel:1:${TO}:${(await w.event()).message_id}:0`)), /current post, so nothing was deleted/);
  w.say('wait, one more'); assert.match(text(await w.press(HOST, del)), /after it was copied, so nothing was deleted/); assert.ok(w.channels.has(w.old.id) && w.channels.get(FROM).log.has(w.old.id));
});
test('members are still added when Discord won\u2019t list them, and a failed lock is only a note', async () => {
  const w = await world(); w.noList = true; w.noLock = true; w.say('hi', { by: STAFF }); const i = await w.move();
  assert.deepEqual([...(await w.newThread()).people].sort(), [HOST, A, B, STAFF].sort()); assert.match(text(i), /couldn\u2019t be locked/); assert.equal(buttons(i.out.at(-1)).length, 2);
});
