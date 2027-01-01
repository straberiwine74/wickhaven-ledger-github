import test from 'node:test';
import assert from 'node:assert/strict';
import { ProxyTracker } from '../src/proxy.js';
import { heldNotice } from '../src/held.js';
const story = 'The lantern swung low over the water while Waeren counted the boats coming home';
function run({ typed, posted = story, rows = [], gap = 500, seed = true, load = true }) {
  const t = new ProxyTracker();
  if (seed) { t.original({ id: 'o', playerId: 'p1', channelId: 'c', content: typed, time: 1000 }); if (load) t.addBrackets('o', typed, rows); t.deleted('o'); }
  t.proxy({ id: 'x', channelId: 'c', content: posted, time: 1000 + gap, trusted: true });
  return t.resolve('x');
}
const show = (r, extra = {}) => heldNotice(r, { words: 14, speaker: 'Waeren', url: 'https://discord.com/x', xp: 8.5, ...extra }).embeds[0];
test('each cause of a missing original gets its own reason', () => {
  const cases = [
    ['bracket-unregistered', { typed: `WF:${story}` }],
    ['bracket-unregistered', { typed: `wf:${story}`, rows: [{ prefix: 'WF:', suffix: '' }] }],
    ['bracket-unregistered', { typed: 'WF:He nods.', posted: 'He nods.' }],
    ['partial', { typed: `WF:${story} ${'and then more happened '.repeat(20)}`, rows: [{ prefix: 'WF:', suffix: '' }] }],
    ['text-changed', { typed: `WF:${story} tonight`, rows: [{ prefix: 'WF:', suffix: '' }] }],
    ['too-slow', { typed: story, gap: 20000 }],
    ['lookup-failed', { typed: `WF:${story}`, load: false }],
    ['no-similar', { typed: 'Completely different words from somebody else entirely, nothing shared here' }],
    ['nothing-seen', { seed: false }]
  ];
  for (const [why, input] of cases) { const r = run(input); assert.equal(r.status, 'original-missing'); assert.equal(r.why, why); assert.equal(r.playerId, undefined); }
});
test('a correctly registered bracket still matches', () => assert.equal(run({ typed: `WF:${story}`, rows: [{ prefix: 'WF:', suffix: '' }] }).status, 'matched'));
test('the card names the lead, registered brackets and how to credit it', () => {
  const e = show(run({ typed: `wf:${story}`, rows: [{ prefix: 'WF:', suffix: '' }] })), all = JSON.stringify(e);
  assert.match(e.title, /Brackets not registered/);
  for (const part of ['<@p1>', 'not confirmed', 'WF:text', 'won\u2019t retry', 'Credit words**: **14**', '8.5']) assert.ok(all.includes(part), part);
  assert.ok(!all.includes('lantern'));
});
test('a recent restart is called out, and nothing suggests crediting twice', () => {
  assert.match(show(run({ seed: false }), { upSeconds: 30 }).description, /restarting/);
  assert.doesNotMatch(show(run({ seed: false })).description, /restarting/);
  assert.ok(!JSON.stringify(show({ status: 'already-matched', suspects: ['p1'] })).includes('To credit it'));
});
test('tracker keeps no roleplay text', () => {
  const t = new ProxyTracker(); t.original({ id: 'o', playerId: 'p1', channelId: 'c', content: story, time: 1 });
  assert.ok(!JSON.stringify([...t.originals.values()].map(o => ({ ...o, hashes: [...o.hashes] }))).includes('lantern'));
});
