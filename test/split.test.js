import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { ProxyTracker, withoutBrackets } from '../src/proxy.js';
import { TestLedger } from '../src/store.js';
const NEB = { prefix: 'Neb:', suffix: '' }, MERI = { prefix: '[', suffix: ']' };
const A = 'The lantern swung low over the water while Nebamun counted boats.\n\nHe waited.', B = 'Nobody came home that night, and he knew why. The tide had turned against them before the bells were rung.';
function world(typed, posts, { rows = [NEB, MERI], deleted = true, player = 'sam', t = new ProxyTracker(), id = 'o', time = 1000 } = {}) {
  t.original({ id, playerId: player, channelId: 'c', content: typed, time }); t.addBrackets(id, typed, rows); if (deleted) t.deleted(id);
  posts.forEach((content, i) => t.proxy({ id: `${id}-p${i}`, channelId: 'c', content, time: time + 300 + i * 600, trusted: true }));
  return t;
}
test('one message with the same brackets twice credits both posts', () => {
  const t = world(`Neb:${A}\nNeb: ${B}`, [A, B]);
  const [x, y] = ['o-p0', 'o-p1'].map(id => t.resolve(id, { wait: true }));
  assert.deepEqual([x.status, y.status, x.playerId, y.playerId], ['matched', 'matched', 'sam', 'sam']);
  assert.notEqual(x.originalId, y.originalId); assert.equal(t.resolve('o-p0').status, 'duplicate');
});
test('two Tuppers in one message, and a long unbracketed message, credit every piece', () => {
  let t = world(`Neb:${A}\n[${B}]`, [A, B]);
  assert.deepEqual(['o-p0', 'o-p1'].map(id => t.resolve(id).status), ['matched', 'matched']);
  t = world(`${A} ${B}`, [A, B], { rows: [] });
  assert.deepEqual(['o-p0', 'o-p1'].map(id => t.resolve(id).status), ['matched', 'matched']);
});
test('a piece waits for the rest, then matches when it arrives', () => {
  const t = world(`Neb:${A}\nNeb:${B}`, [A]);
  assert.equal(t.resolve('o-p0', { wait: true }).status, 'waiting');
  t.proxy({ id: 'late', channelId: 'c', content: B, time: 6000, trusted: true });
  assert.equal(t.resolve('o-p0', { wait: true }).status, 'matched'); assert.equal(t.resolve('late').status, 'matched');
});
test('missing, changed, unregistered or undeleted pieces are all held', () => {
  let t = world(`Neb:${A}\nNeb:${B}`, [A]); assert.equal(t.resolve('o-p0').why, 'partial');
  t.proxy({ id: 'late', channelId: 'c', content: B, time: 9000, trusted: true }); assert.equal(t.resolve('late').status, 'original-missing');
  t = world(`Neb:${A}\nNeb:${B}`, [A, `${B} Extra`]); assert.notEqual(t.resolve('o-p0').status, 'matched'); assert.notEqual(t.resolve('o-p1').status, 'matched');
  t = world(`Neb:${A}\nSen:${B}`, [A, B]); assert.notEqual(t.resolve('o-p0').status, 'matched'); assert.notEqual(t.resolve('o-p1').status, 'matched');
  t = world(`Neb:${A}\nNeb:${B}`, [A, B], { deleted: false }); assert.equal(t.resolve('o-p0').status, 'deletion-missing');
});
test('nothing is counted twice, and another player\u2019s post in between is left alone', () => {
  const t = world(`Neb:${A}\nNeb:${B}`, [A, B]);
  t.original({ id: 'z', playerId: 'kettle', channelId: 'c', content: 'He nods.', time: 1100 }); t.deleted('z');
  t.proxy({ id: 'zp', channelId: 'c', content: 'He nods.', time: 1500, trusted: true });
  t.proxy({ id: 'again', channelId: 'c', content: A, time: 2500, trusted: true });
  assert.equal(t.resolve('zp').playerId, 'kettle');
  assert.deepEqual(['o-p0', 'o-p1'].map(id => t.resolve(id).playerId), ['sam', 'sam']);
  assert.notEqual(t.resolve('again').status, 'matched');
});
test('identical split messages from two players are ambiguous', () => {
  const t = world(`Neb:${A}\nNeb:${B}`, [A, B]); world(`Neb:${A}\nNeb:${B}`, [], { t, id: 'o2', player: 'kettle', time: 1100 });
  assert.equal(t.resolve('o-p0').status, 'ambiguous');
});
test('brackets are only removed where Tupperbox reads them', () => {
  assert.equal(withoutBrackets('Neb:one Neb:two\n[three\nfour]\nfive]', [NEB, MERI]).split(/\s+/).join(' '), 'one Neb:two three four five');
});
test('both pieces are saved, once each', async () => {
  const db = new PGlite(), pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) }, ledger = new TestLedger(pool);
  try {
    await ledger.init();
    const t = world(`Neb:${A}\nNeb:${B}`, [A, B]), time = Date.UTC(2026, 11, 31, 12);
    for (const [id, words] of [['o-p0', 209], ['o-p1', 163]]) {
      const r = t.resolve(id), args = { guildId: 'g', playerId: r.playerId, originalId: r.originalId, proxyId: r.proxyId, words, time };
      assert.equal((await ledger.record(args)).duplicate, false); assert.equal((await ledger.record(args)).duplicate, true);
    }
    const p = (await db.query('SELECT remainder FROM ledger_test_players')).rows[0], d = (await db.query('SELECT ap FROM ledger_test_days')).rows[0];
    assert.deepEqual([d.ap, p.remainder], [1, 72]);
  } finally { await db.close(); }
});
