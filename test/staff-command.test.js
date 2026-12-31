import test from 'node:test';
import assert from 'node:assert/strict';
import { commandsFor } from '../src/commands.js';
import { staffCommandFor, handleStaff } from '../src/staff-command.js';
import { checkCommand } from './fixtures/interactions.js';

const G = '1544310744571711558', MOD = '4444444444444444444';
const settings = { staff_roles: [MOD], weather_channel: '1553519169595646104' };
const base = () => ({ guildConfig: { get: async () => ({ settings }) } });
const call = (area, action, opts = {}, { roles = [MOD], admin = false, bot = false } = {}) => ({ id: 'req', commandName: 'ledger-staff', user: { id: 'mod' },
  options: { getSubcommandGroup: () => area, getSubcommand: () => action, getUser: () => ({ id: 'p', bot }), getString: k => opts[k] ?? null, getInteger: k => opts[k] ?? null, getNumber: k => opts[k] ?? null, getBoolean: k => opts[k] ?? null },
  guild: { members: { fetch: async () => ({ permissions: { has: () => admin }, roles: { cache: new Map(roles.map(r => [r, true])) } }) } } });
const tree = c => c.options.map(g => `${g.name}: ${g.options.map(o => o.name).join(' ')}`);

test('/ledger-staff groups every staff tool, hidden by default; weather only where it\u2019s on', () => {
  const full = staffCommandFor(settings); checkCommand(full);
  assert.equal(full.default_member_permissions, '0');
  assert.deepEqual(tree(full), ['character: review approve reject slots', 'ap: adjust history', 'xp: adjust', 'weather: set clear status']);
  assert.deepEqual(tree(staffCommandFor({})), ['character: review approve reject slots', 'ap: adjust history', 'xp: adjust']);
  const names = commandsFor({ mode: 'live', settings, quests: true }).map(c => c.name);
  for (const old of ['ledger-review', 'ledger-approve', 'ledger-reject', 'ledger-slots', 'ledger-adjust', 'ledger-audit', 'ledger-xp-adjust', 'ledger-weather', 'ledger-ap', 'ledger-character', 'ledger-xp', 'ledger-tupper', 'alerts', 'birthday', 'ledger-quests', 'ledger-journal']) assert.ok(!names.includes(old), old);
  assert.ok(!commandsFor({ mode: 'off', settings, quests: true }).some(c => c.name === 'ledger-staff'));
});
test('without a staff role, no staff action reaches any store', async () => {
  const touched = [], store = new Proxy({}, { get: (_, k) => async () => touched.push(k) });
  const ledger = { ...base(), characters: store, rpxp: store, adjust: store.adjust, adjustWords: store.adjustWords, audit: store.audit };
  for (const group of staffCommandFor(settings).options) for (const sub of group.options)
    await assert.rejects(handleStaff(call(group.name, sub.name, { change: 1, reason: 'Because', name: 'Lyra', verified: true, type: 'snow', character: 'Lyra' }, { roles: ['player'] }), ledger, G, { weather: { store } }), /Only administrators/, `${group.name} ${sub.name}`);
  assert.deepEqual(touched, []);
});
test('character: approve needs verified, and decisions keep their moderator, request and note', async () => {
  const calls = [], ledger = { ...base(), characters: { decide: async a => { calls.push(a); return { name: 'Lyra', duplicate: true }; }, grantSlots: async a => { calls.push(a); return { approved: 1, unlocked: 3, earned: 2, bonus: 1 }; } } };
  await assert.rejects(handleStaff(call('character', 'approve', { name: 'Lyra', note: 'Checked', verified: false }), ledger, G), /set verified to true/);
  await assert.rejects(handleStaff(call('character', 'approve', {}, { bot: true }), ledger, G), /not a bot/);
  await handleStaff(call('character', 'approve', { name: 'Lyra', note: 'Checked', verified: true }), ledger, G);
  await handleStaff(call('character', 'reject', { name: 'Lyra', reason: 'Fix the feat' }), ledger, G);
  assert.deepEqual(calls.map(c => [c.decision, c.note, c.moderatorId, c.requestId, c.playerId]), [['approved', 'Checked', 'mod', 'req', 'p'], ['rejected', 'Fix the feat', 'mod', 'req', 'p']]);
  const notices = []; ledger.staffNotice = async p => notices.push(p);
  assert.match((await handleStaff(call('character', 'slots', { change: 1, reason: 'Event prize' }), ledger, G)).embeds[0].title, /Granted \+1 slot$/);
  assert.match(JSON.stringify(notices), /Event prize/);
});
test('ap and xp adjustments are recorded with a reason, and history is listed', async () => {
  const seen = [], ledger = { ...base(), staffNotice: async p => seen.push(p), adjust: async a => { seen.push(a); return { before_ap: 1, after_ap: 3 }; }, registrations: async () => [{ name: 'Lyra' }], characters: { list: async () => [] }, audit: async () => [{ day: '2026-12-01', delta: 2, before_ap: 1, after_ap: 3, reason: 'Fix', moderator_id: 'mod' }],
    rpxp: { postedNames: async () => [], banks: async () => [], adjust: async a => { seen.push(a); return { before: 10, after: 5 }; } } };
  await handleStaff(call('ap', 'adjust', { change: 2, reason: 'Missed post', day: '2026-12-01' }), ledger, G);
  assert.deepEqual([seen[0].delta, seen[0].day, seen[0].reason, seen[0].moderatorId], [2, '2026-12-01', 'Missed post', 'mod']);
  assert.match(JSON.stringify(seen[1]), /AP adjusted: \+2.*<@p>.*<@mod>.*2026-12-01.*Missed post/);
  await assert.rejects(handleStaff(call('ap', 'adjust', { words: 5, day: '2026-12-01', reason: 'x' }), ledger, G), /always counts toward today/);
  assert.match(JSON.stringify(await handleStaff(call('ap', 'history'), ledger, G)), /2026-12-01 • \+2 AP/);
  await handleStaff(call('xp', 'adjust', { character: 'Lyra', change: -5, reason: 'Double claim' }), ledger, G);
  assert.deepEqual([seen[2].character, seen[2].delta, seen[2].reason], ['Lyra', -5, 'Double claim']);
  assert.match(JSON.stringify(seen[3]), /RP XP adjusted.*Double claim/);
});
test('word credit posts to the staff log once, and a log failure is reported without losing the credit', async () => {
  const log = [], r = { awarded: 0, before_ap: 4, after_ap: 4, remainder: 0, capped: true };
  const ledger = { ...base(), staffNotice: async p => log.push(p), adjustWords: async () => r }, run = () => handleStaff(call('ap', 'adjust', { words: 372, reason: 'Split post' }), ledger, G);
  await run(); assert.match(JSON.stringify(log[0]), /\+372 words.*<@p>.*<@mod>.*didn\u2019t count.*Split post/);
  r.duplicate = true; await run(); assert.equal(log.length, 1);
  r.duplicate = false; ledger.staffNotice = async () => { throw new Error('no channel'); };
  assert.match(JSON.stringify(await run()), /Word credit saved.*staff log couldn\u2019t be posted/);
});
test('weather is refused where the weather channel isn\u2019t set', async () => {
  const ledger = { guildConfig: { get: async () => ({ settings: { staff_roles: [MOD] } }) } };
  await assert.rejects(handleStaff(call('weather', 'set', { type: 'snow' }), ledger, G, { weather: {} }), /Weather is off/);
});
