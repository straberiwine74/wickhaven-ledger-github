import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { commandsFor } from '../src/commands.js';
import { TestLedger } from '../src/store.js';
import { RpxpStore } from '../src/rpxp.js';
import { WeatherStore } from '../src/weather.js';
import { keyOf } from '../src/panel.js';
import { staffCommand, handleStaffPanel } from '../src/staff-panel.js';
import { adjustAP, creditWords } from '../src/staff-command.js';
import { fakeInteraction, checkForm, checkCommand, ids, labels, parts } from './fixtures/interactions.js';

const G = '1566203164464513104', MOD = '4444444444444444444', P1 = '1111111111111111111', P2 = '2222222222222222222', BOT = '3333333333333333333';
const db = new PGlite(), pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
const ledger = new TestLedger(pool, { requireApproval: true }); await ledger.init();
ledger.rpxp = new RpxpStore(pool); await ledger.rpxp.init();
const weatherStore = new WeatherStore(pool); await weatherStore.init();
const log = []; ledger.staffNotice = async p => log.push(p);
test.after(() => db.close());

const settings = { staff_roles: [MOD], weather_channel: '1553519169595646104' };
const guild = { id: G, members: { cache: new Map([[P1, { displayName: 'Robin' }]]) } };
const weather = { store: weatherStore, name: 'Kemsira', report: async p => log.push(p), refreshPost: async () => {} };
let n = 0;
async function run(kind, customId, { roles = [MOD], ...o } = {}, ctx = {}) {
  const ix = fakeInteraction(kind, { id: `r${++n}`, customId, user: 'mod', guild, client: {}, memberPermissions: { has: () => false }, member: { roles: { cache: new Map(roles.map(r => [r, true])) } }, ...o });
  await handleStaffPanel(ix, { ledger, guildId: G, settings, weather, ...ctx });
  return ix;
}
const click = (id, o, ctx) => run('button', id, o, ctx), pick = (id, value, o, ctx) => run('menu', id, { values: [value], ...o }, ctx), submit = (id, fields, o, ctx) => run('form', id, { fields, ...o }, ctx);
const link = `https://discord.com/channels/${G}/1566206538563981483/1566255808382238942`;
const send = (player, name, id) => ledger.characters.submit(G, player, { name, sheet: `https://www.dndbeyond.com/characters/${id}`, stats: link, set: 2, resources: 'equipment' });
const status = async (player, name) => (await ledger.characters.review(G, player, name)).status;
// Opens a form from a button or menu and sends it back filled in.
async function fill(open, fields) { assert.equal(open.log.length, 1); assert.equal(open.log[0][0], 'showModal'); checkForm(open.last()); return submit(open.last().custom_id, fields); }

test('typing /ledger shows one entry per command, and nothing has subcommands', () => {
  const all = commandsFor({ mode: 'live', settings: { ...settings, event_channel: '1' }, quests: true }), mine = all.filter(c => c.name.startsWith('ledger'));
  assert.deepEqual(mine.map(c => c.name).sort(), ['ledger', 'ledger-admin', 'ledger-event', 'ledger-staff']);
  assert.ok(mine.every(c => !c.options)); mine.forEach(checkCommand);
  assert.equal(staffCommand.default_member_permissions, '0');
  assert.ok(!commandsFor({ mode: 'off', settings, quests: true }).some(c => c.name === 'ledger-staff'));
});
test('without a staff role, nothing opens and nothing is changed', async () => {
  await send(P2, 'Guarded', 900); const key = keyOf('guarded'), no = { roles: ['player'] }, before = log.length;
  const tries = [run('command', undefined, no), pick('stf:player', P2, no), pick('stf:char', `${P2}|${key}`, no), pick('stf:wform', 'snow', no), pick(`stf:xpform:${P2}`, key, no),
    ...['home', `player:${P2}`, `words:${P2}`, `ap:${P2}`, `xp:${P2}:0`, `xpother:${P2}`, `slots:${P2}`, `history:${P2}`, `decide:${P2}:${key}:approved:1`, 'weather', 'wclear'].map(x => click(`stf:${x}`, no)),
    submit(`stf:worded:${P2}`, { words: '5', reason: 'Because' }, no), submit(`stf:apped:${P2}`, { change: '1', day: '', reason: 'Because' }, no), submit(`stf:slotted:${P2}`, { change: '1', reason: 'Because' }, no),
    submit(`stf:xped:${P2}`, { name: 'Guarded', change: '5', reason: 'Because', confirm: 'NEW' }, no), submit(`stf:decided:${P2}:${key}:approved:1`, { note: 'Checked', confirm: 'APPROVE' }, no), submit('stf:wset:snow', { hours: '6', reason: '' }, no)];
  for (const ix of await Promise.all(tries)) { assert.match(ix.text(), /Only administrators/); assert.ok(!ix.log.some(([k]) => k === 'showModal')); }
  assert.deepEqual([await status(P2, 'Guarded'), (await ledger.status(G, P2)).total, (await ledger.rpxp.banks(G, P2)).length, await weatherStore.override(G), log.length], ['pending', 0, 0, null, before]);
  assert.match((await run('command', undefined, { roles: [], memberPermissions: { has: b => b === 8n } })).text(), /staff tools/, 'administrators always get in');
  await ledger.characters.decide({ guildId: G, playerId: P2, name: 'Guarded', moderatorId: 'm', requestId: 'g', decision: 'rejected', note: 'Clear the queue' });
});
test('reviews: the list, the card, approving and asking for changes', async () => {
  await send(P1, 'Lyra', 101); await send(P1, 'Bram', 102);
  const home = await run('command');
  assert.deepEqual(home.log[0], ['deferReply', { flags: 64 }]); assert.match(home.text(), /Waiting for review \(2\)/);
  assert.deepEqual(labels(home.last()), ['Review a character…', 'Look up a player…', 'Weather', 'Refresh']);
  const choice = parts(home.last())[0].options[0]; assert.deepEqual([choice.label, choice.description], ['Lyra', 'Robin']);
  const page = await pick('stf:char', choice.value);
  assert.match(page.text(), /Review: Lyra/); assert.match(page.text(), /Check before approving/);
  const [yes] = ids(page.last());
  assert.match((await fill(await click(yes), { note: 'Checked it all', confirm: 'yes' })).text(), /type APPROVE.*What you wrote.*Checked it all/s);
  assert.equal(await status(P1, 'Lyra'), 'pending');
  const done = await fill(await click(yes), { note: 'Checked it all', confirm: 'approve' });
  assert.match(done.text(), /Approved: Lyra/); assert.match(done.text(), /Waiting for review \(1\)/); assert.equal(await status(P1, 'Lyra'), 'approved');
  const bram = `${P1}|${keyOf('bram')}`, old = ids((await pick('stf:char', bram)).last()).find(i => i.includes('approved'));
  await fill(await click(ids((await pick('stf:char', bram)).last())[1]), { note: 'Fix the feat' });
  assert.equal(await status(P1, 'Bram'), 'rejected');
  assert.deepEqual(labels((await pick('stf:char', bram)).last()), ['Player\u2019s page', '◀ Review list']);
  await ledger.characters.resubmit(G, P1, 'Bram');
  assert.match((await fill(await click(old), { note: 'Looks fine', confirm: 'APPROVE' })).text(), /changed after the review was opened/, 'a resubmission is never approved unseen');
  assert.equal(await status(P1, 'Bram'), 'pending');
});
test('a player\u2019s page: words, AP, slots and history, each with who and why in the staff log', async () => {
  const page = await pick('stf:player', P1, { users: new Map([[P1, { bot: false }]]) });
  assert.match(page.text(), /Robin/); assert.deepEqual(labels(page.last()), ['Open a character…', 'Credit words', 'Adjust AP', 'Adjust RP XP', 'Character slots', 'AP history', '◀ Back']);
  assert.match((await pick('stf:player', BOT, { users: new Map([[BOT, { bot: true }]]) })).text(), /not a bot/);
  log.length = 0;
  assert.match((await fill(await click(`stf:words:${P1}`), { words: '1,372', reason: 'Split post' })).text(), /Word credit saved.*\+4/);
  assert.match(JSON.stringify(log.at(-1)), /\+1372 words.*by <@mod>.*Split post/);
  const day = '2026-12-01';
  assert.match((await fill(await click(`stf:ap:${P1}`), { change: '+2', day, reason: 'Missed post' })).text(), /AP adjustment saved/);
  assert.match(JSON.stringify(log.at(-1)), /AP adjusted: \+2.*2026-12-01.*Missed post/);
  for (const [change, why] of [['two', /whole number/], ['1.5', /whole number/], ['1,5', /whole number/], ['9', /-4 to \+4/], ['0', /excluding zero/]]) assert.match((await submit(`stf:apped:${P1}`, { change, day, reason: 'Missed post' })).text(), why);
  assert.match((await submit(`stf:apped:${P1}`, { change: '1', day: 'yesterday', reason: 'Missed post' })).text(), /valid date/);
  assert.match((await fill(await click(`stf:slots:${P1}`), { change: '1', reason: 'Event prize' })).text(), /Granted \+1 slot.*from staff/s);
  assert.match((await fill(await click(`stf:slots:${P1}`), { change: '−1', reason: 'Event prize over' })).text(), /Removed 1 slot/);
  const history = await click(`stf:history:${P1}`); assert.match(history.text(), /\+1372 words/); assert.match(history.text(), /2026-12-01 • \+2 AP/);
  assert.equal(log.length, 4);
});
test('RP XP: choose a known name, or type one and have it checked for typos', async () => {
  const names = await click(`stf:xp:${P1}:0`), lyra = parts(names.last())[0].options.find(o => o.label === 'Lyra').value;
  await fill(await pick(`stf:xpform:${P1}`, lyra), { change: '250.5', reason: 'Held post' });
  const bank = async () => Object.fromEntries((await ledger.rpxp.banks(G, P1)).map(b => [b.name, b.banked]));
  assert.deepEqual(await bank(), { Lyra: 250.5 }); assert.match(JSON.stringify(log.at(-1)), /RP XP adjusted.*Lyra.*Held post/);
  const typed = async (name, change, confirm = '') => (await fill(await click(`stf:xpother:${P1}`), { name, change, reason: 'Held post', confirm })).text();
  assert.match(await typed('Lyraa', '5'), /Did you mean \*\*Lyra\*\*.*type NEW/s); assert.deepEqual(await bank(), { Lyra: 250.5 });
  assert.match(await typed('Old Tom', '5', 'new'), /adjustment saved/);
  const tom = parts((await click(`stf:xp:${P1}:0`)).last())[0].options.find(o => o.label === 'Old Tom'); assert.match(tom.description, /remove only/);
  assert.match((await fill(await pick(`stf:xpform:${P1}`, tom.value), { change: '5', reason: 'Held post' })).text(), /doesn\u2019t match any name/);
  await fill(await pick(`stf:xpform:${P1}`, tom.value), { change: '-5', reason: 'Was a typo' }); assert.equal((await bank())['Old Tom'], 0);
  for (const change of ['lots', '1,5', '200000']) assert.match((await submit(`stf:xped:${P1}:${lyra}`, { change, reason: 'Held post' })).text(), /Not done/);
  assert.match((await submit(`stf:xped:${P2}:${lyra}`, { change: '5', reason: 'Held post' })).text(), /isn\u2019t on this player\u2019s account/);
});
test('weather: force it, end it, and refuse it where weather is off', async () => {
  assert.deepEqual(labels((await click('stf:weather')).last()), ['Force the weather…', '◀ Back']);
  const set = await fill(await pick('stf:wform', 'snow'), { hours: '13', reason: 'Freak storm' });
  assert.match(set.text(), /Weather set/); assert.ok(labels(set.last()).includes('End the forced weather')); assert.equal((await weatherStore.override(G)).type, 'snow'); assert.match(JSON.stringify(log.at(-1)), /Weather forced.*Freak storm/);
  for (const hours of ['0', '169', 'six']) assert.match((await submit('stf:wset:snow', { hours, reason: '' })).text(), /whole number/);
  assert.match((await click('stf:wclear')).text(), /Forced weather cleared/); assert.equal(await weatherStore.override(G), null);
  const off = { settings: { staff_roles: [MOD] } };
  assert.ok(!labels((await click('stf:home', {}, off)).last()).includes('Weather'));
  for (const ix of [await click('stf:weather', {}, off), await pick('stf:wform', 'snow', {}, off), await submit('stf:wset:snow', { hours: '6', reason: '' }, {}, off), await click('stf:wclear', {}, off)]) assert.match(ix.text(), /Weather is off/);
});
test('long lists page, and an old button or a failure leaves a way back', async () => {
  for (let i = 0; i < 30; i++) await send(P2, `Hero ${i}`, 5000 + i);
  assert.match((await click('stf:home:1')).text(), /Page 2 of 2/); assert.match((await click(`stf:player:${P2}:1`)).text(), /Page 2 of 2/);
  assert.match((await click('stf:nonsense')).text(), /out of date/);
  const errors = console.error; console.error = () => {};
  try { const ix = await click(`stf:player:${P1}`, {}, { ledger: { ...ledger, characters: ledger.characters, rpxp: ledger.rpxp, status: async () => { throw new Error('secret detail'); } } }); assert.doesNotMatch(ix.text(), /secret/); assert.deepEqual(ids(ix.last()), ['stf:home']); }
  finally { console.error = errors; }
});
test('AP corrections log once, and a log failure is reported without losing the credit', async () => {
  const seen = [], r = { awarded: 0, before_ap: 4, after_ap: 4, remainder: 0, capped: true }, base = { playerId: 'p', moderatorId: 'mod', requestId: 'q', reason: 'Split post' };
  const fake = { staffNotice: async p => seen.push(p), adjustWords: async () => r, adjust: async () => ({ before_ap: 1, after_ap: 3 }) };
  await creditWords(fake, G, { ...base, words: 372 }); assert.match(JSON.stringify(seen[0]), /\+372 words.*<@p>.*<@mod>.*didn\u2019t count.*Split post/);
  r.duplicate = true; await creditWords(fake, G, { ...base, words: 372 }); assert.equal(seen.length, 1);
  fake.staffNotice = async () => { throw new Error('no channel'); };
  assert.match(JSON.stringify(await adjustAP(fake, G, { ...base, change: 2 })), /adjustment saved.*staff log couldn\u2019t be posted/);
});
