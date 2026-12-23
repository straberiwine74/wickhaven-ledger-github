import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { AlertStore, AlertWatcher, keywordPattern, checkKeyword, excerpt, alertCard, handleAlerts, alertsAutocomplete, alertsOn } from '../src/alerts.js';

const G = '1566203164464513104', G2 = '1566203164464513999', CH = '1570000000000000100';
const SHERI = '1111111111111111111', SAM = '2222222222222222222', PAT = '3333333333333333333';
async function setup({ sees = () => true, gapMs = 0, fail = null, waits = null } = {}) {
  const db = new PGlite(), store = new AlertStore({ query: db.query.bind(db) });
  await store.init();
  const sent = [];
  const w = new AlertWatcher({ store, send: async (id, p) => { if (fail) throw Object.assign(new Error('no'), { code: fail }); sent.push([id, p]); }, serverName: () => 'Kemsira', batchMs: 5, gapMs, wait: waits ?? (async () => {}) });
  const guild = { id: G, members: { fetch: async ({ user, force }) => { assert.ok(force); if (user === 'gone') throw new Error('left'); return { id: user }; } } };
  let n = 0;
  const channel = (over = {}) => ({ id: CH, name: 'tavern', type: 0, permissionsFor: m => ({ has: b => b === P.ViewChannel ? sees(m.id) : false }), ...over });
  const msg = (content, by, over = {}) => ({ id: String(++n), guildId: G, guild, channelId: CH, channel: channel(over.channel), content, createdTimestamp: Date.now(), webhookId: null, system: false, author: { id: by, username: by, bot: false }, member: { displayName: 'Sam' }, ...over, ...(over.channel ? { channel: channel(over.channel) } : {}) });
  const tupper = (content, name, over = {}) => msg(content, 'hook', { webhookId: 'hook', author: { id: 'hook', username: name, bot: true }, ...over });
  const settle = () => new Promise(r => setTimeout(r, 30));
  return { store, w, sent, msg, tupper, settle };
}

test('whole words only, and capitals must match', () => {
  const hit = (k, t) => keywordPattern(k).test(t);
  for (const t of ['Aura walks in', '**Aura**', 'Aura\'s cloak', '_Aura_', 'Hey,Aura!', '"Aura"']) assert.ok(hit('Aura', t), t);
  for (const t of ['aura', 'AURA', 'an aura of dread', 'restAurant', 'Aurafall', 'Auras']) assert.ok(!hit('Aura', t), t);
  assert.ok(hit('aura', 'an aura of dread')); assert.ok(!hit('aura', 'Aura'));
  assert.ok(hit('Lira Moonclaw', 'Lira\nMoonclaw')); assert.ok(!hit('A.B', 'AxB'));
  assert.ok(hit('Sabine Valère', 'Sabine Valère nods'));
});
test('unusable and too-common words are refused', () => {
  for (const w of ['a', '!!', 'The', 'you', '<@123>', 'x'.repeat(51)]) assert.throws(() => checkKeyword(w), undefined, w);
  assert.equal(checkKeyword('  Lira   Moonclaw ').word, 'Lira Moonclaw');
});
test('words are kept per server and per player, and survive a restart', async () => {
  const { store } = await setup();
  assert.deepEqual(await store.add(G, SHERI, 'Aura'), { word: 'Aura', added: true, first: true });
  assert.equal((await store.add(G, SHERI, 'Aura')).added, false);
  assert.equal((await store.add(G, SHERI, 'aura')).added, true, 'a different word when capitals differ');
  await store.add(G, SAM, 'Aura');
  await store.load();
  assert.deepEqual([...store.matches(G, 'Aura is here').keys()].sort(), [SHERI, SAM]);
  assert.equal(store.matches(G2, 'Aura is here').size, 0);
  assert.equal(await store.remove(G, SHERI, 'AURA'), null, 'unclear which one is meant');
  assert.equal(await store.remove(G, SHERI, 'Aura'), 'Aura');
  assert.deepEqual([...store.matches(G, 'Aura is here').keys()], [SAM]);
  await store.add(G, PAT, 'Lira'); assert.equal(await store.remove(G, PAT, 'lira'), 'Lira');
  for (let i = 0; i < 25; i++) await store.add(G, PAT, `Name${i}`);
  await assert.rejects(store.add(G, PAT, 'Onemore'), /up to 25/);
});
test('links and custom emoji don\u2019t count as saying a word', async () => {
  const { store } = await setup(); await store.add(G, SHERI, 'Lira');
  assert.equal(store.matches(G, 'https://x.com/Lira <:Lira:1553523287412449310>').size, 0);
});
test('a normal message alerts everyone watching except its author', async () => {
  const { store, w, sent, msg, settle } = await setup();
  await store.add(G, SHERI, 'Lira'); await store.add(G, SAM, 'Lira');
  await w.handle(msg('Has anyone seen Lira?', SAM)); await settle();
  assert.deepEqual(sent.map(s => s[0]), [SHERI]);
  const t = JSON.stringify(sent[0][1]);
  for (const s of ['Lira mentioned', 'Kemsira', 'Sam in #tavern', 'Has anyone seen Lira?', `/channels/${G}/${CH}/1`]) assert.ok(t.includes(s), s);
  await w.handle(msg('lira?', SAM)); await settle();
  assert.equal(sent.length, 1);
});
test('a Tupper post alerts once, and never the player who wrote it', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const { store, w, sent, msg, tupper, settle } = await setup({ waits: () => gate });
  await store.add(G, SHERI, 'Lira'); await store.add(G, SAM, 'Lira');
  const original = msg('L: Lira bows to Waeren.', SHERI);
  const jobs = [w.handle(original), w.handle(tupper('> **Waeren** hello\nLira bows to Waeren.', 'Lira Moonclaw'))];
  w.deleted(original.id);
  release(); await Promise.all(jobs); await settle();
  assert.deepEqual(sent.map(s => s[0]), [SAM], 'one alert, not to the writer');
  assert.ok(JSON.stringify(sent[0][1]).includes('Lira Moonclaw in #tavern'));
});
test('the quoted part of a Tupper reply doesn\u2019t alert again', async () => {
  const { store, w, sent, tupper, settle } = await setup(); await store.add(G, SHERI, 'Lira');
  await w.handle(tupper('> Lira waves\nHe nods.', 'Waeren')); await settle();
  assert.equal(sent.length, 0);
});
test('bots and slash-command replies are ignored', async () => {
  const { store, w, sent, msg, tupper, settle } = await setup(); await store.add(G, SHERI, 'Lira');
  await w.handle(msg('Lira rolls', 'avrae', { author: { id: 'avrae', username: 'Avrae', bot: true } }));
  await w.handle(tupper('Lira', 'App', { applicationId: 'hook' })); await settle();
  assert.equal(sent.length, 0);
});
test('no alert for channels the player can\u2019t see, private threads they aren\u2019t in, or after they leave', async () => {
  const { store, w, sent, msg, settle } = await setup({ sees: id => id !== PAT });
  await store.add(G, SHERI, 'Lira'); await store.add(G, PAT, 'Lira'); await store.add(G, 'gone', 'Lira');
  await w.handle(msg('Lira', SAM)); await settle();
  assert.deepEqual(sent.map(s => s[0]), [SHERI]);
  const thread = member => ({ type: 12, members: { fetch: async () => { if (!member) throw new Error('10007'); return {}; } } });
  await w.handle(msg('Lira', SAM, { channel: thread(false) })); await settle(); assert.equal(sent.length, 1);
  await w.handle(msg('Lira', SAM, { channel: thread(true) })); await settle(); assert.equal(sent.length, 2);
});
test('age-restricted channels send the link without the text', async () => {
  const { store, w, sent, msg, settle } = await setup(); await store.add(G, SHERI, 'Lira');
  await w.handle(msg('Lira secretwords', SAM, { channel: { type: 11, parent: { nsfw: true } } })); await settle();
  const t = JSON.stringify(sent[0][1]); assert.ok(!t.includes('secretwords')); assert.ok(t.includes('Jump to message'));
});
test('mentions close together share one DM, and closed DMs pause sending', async () => {
  const a = await setup({ gapMs: 80 }); await a.store.add(G, SHERI, 'Lira'); await a.store.add(G, SHERI, 'Aura');
  await a.w.handle(a.msg('Lira', SAM)); await a.w.handle(a.msg('Aura and Lira', SAM)); await a.settle();
  assert.equal(a.sent.length, 1); assert.match(a.sent[0][1].embeds[0].title, /2 mentions: Lira, Aura/);
  await a.w.handle(a.msg('Lira', SAM)); await a.settle(); assert.equal(a.sent.length, 1, 'waits out the gap');
  await new Promise(r => setTimeout(r, 90)); assert.equal(a.sent.length, 2);
  const b = await setup({ fail: 50007 }); await b.store.add(G, SHERI, 'Lira');
  await b.w.handle(b.msg('Lira', SAM)); await b.settle(); assert.ok(b.w.blocked.has(SHERI));
});
test('excerpts hide spoilers and center on the word', () => {
  const long = `${'x '.repeat(400)}Lira ${'y '.repeat(400)}`, e = excerpt(long, keywordPattern('Lira'));
  assert.ok(e.includes('Lira') && e.length < 250 && e.startsWith('…') && e.endsWith('…'));
  assert.equal(excerpt('Lira ||dies||', keywordPattern('Lira')), 'Lira [spoiler]');
  assert.equal(alertCard(Array.from({ length: 12 }, () => ({ keywords: ['Lira'], speaker: 'S', channelName: 'c', channelId: CH, messageId: '1', text: 'z'.repeat(240) })), G, 'K').embeds[0].fields.length, 8);
});
test('/alerts add, list, remove; test DM; server switch', async () => {
  const { store, w, sent } = await setup();
  const ix = (sub, word) => ({ guildId: G, user: { id: SHERI }, options: { getSubcommand: () => sub, getString: () => word, getFocused: () => 'LI' } });
  let r = await handleAlerts(ix('add', 'Lira'), w, G); assert.match(r.embeds[0].title, /Alert added/); assert.equal(sent.length, 1);
  await handleAlerts(ix('add', 'Aren'), w, G); assert.equal(sent.length, 1, 'only the first word sends a test DM');
  r = await handleAlerts(ix('list'), w, G); assert.match(r.embeds[0].fields[0].value, /• Aren\n• Lira/);
  assert.deepEqual(alertsAutocomplete(ix(), store), [{ name: 'Lira', value: 'Lira' }]);
  await handleAlerts(ix('remove', 'Lira'), w, G); assert.deepEqual(store.list(G, SHERI), ['Aren']);
  await assert.rejects(handleAlerts(ix('remove', 'Nope'), w, G), /isn’t on your list/);
  await assert.rejects(handleAlerts(ix('list'), w, G, { keyword_alerts: 'off' }), /turned off/);
  assert.ok(alertsOn({})); assert.ok(!alertsOn({ keyword_alerts: 'off' }));
  const closed = await setup({ fail: 50007 });
  r = await handleAlerts(ix('add', 'Lira'), closed.w, G); assert.match(r.embeds[0].title, /can’t DM you/);
});
