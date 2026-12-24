// Fake Discord interactions and limit checks shared by the panel tests.
import assert from 'node:assert/strict';

const kinds = { isChatInputCommand: 'command', isButton: 'button', isModalSubmit: 'form', isAutocomplete: 'autocomplete' };
// kind: command | button | menu | form. log records every reply in order.
export function fakeInteraction(kind, { id = '1', customId, values, fields = {}, user = 'p1', ...rest } = {}) {
  const ix = { id, customId, values, user: { id: user, username: 'Player' }, log: [], deferred: false, replied: false, ...rest };
  for (const [fn, k] of Object.entries(kinds)) ix[fn] = () => k === kind;
  ix.fields = { fields: new Map(Object.entries(fields).map(([k, value]) => [k, { customId: k, value }])), getTextInputValue: k => { if (!(k in fields)) throw new Error(`No field ${k}`); return fields[k]; } };
  const first = name => async p => { if (ix.deferred || ix.replied) throw new Error(`${name} after the first reply`); ix[name.startsWith('defer') ? 'deferred' : 'replied'] = true; ix.log.push([name, p]); };
  for (const name of ['deferReply', 'deferUpdate', 'reply', 'showModal']) ix[name] = first(name);
  ix.editReply = async p => { if (!ix.deferred && !ix.replied) throw new Error('editReply before a reply'); checkMessage(p); ix.log.push(['editReply', p]); return p; };
  ix.last = () => ix.log.at(-1)[1];
  ix.text = () => JSON.stringify(ix.last());
  return ix;
}
const plain = c => c.toJSON ? c.toJSON() : c;
export const parts = payload => (payload.components ?? []).flatMap(r => plain(r).components.map(plain));
export const ids = payload => parts(payload).map(c => c.custom_id).filter(Boolean);
export const labels = payload => parts(payload).map(c => c.label ?? c.placeholder);

// Fails if Discord would refuse this message.
export function checkMessage(p) {
  const rows = (p.components ?? []).map(plain), all = ids(p);
  assert.ok(rows.length <= 5, `${rows.length} rows`);
  assert.equal(new Set(all).size, all.length, `duplicate customIds: ${all}`);
  for (const r of rows) {
    const cs = r.components.map(plain);
    assert.ok(cs.length >= 1 && cs.length <= 5, 'row size');
    if (cs.some(c => c.type !== 2)) assert.equal(cs.length, 1, 'a menu needs its own row');
    for (const c of cs) {
      if (c.custom_id) assert.ok(c.custom_id.length <= 100, c.custom_id);
      if (c.type === 2) assert.ok((c.label || c.emoji) && (c.label ?? '').length <= 80);
      if (c.type === 3) {
        assert.ok(c.options.length >= 1 && c.options.length <= 25, `${c.custom_id}: ${c.options.length} choices`);
        assert.equal(new Set(c.options.map(o => o.value)).size, c.options.length, 'duplicate values');
        for (const o of c.options) assert.ok(o.label.length >= 1 && o.label.length <= 100 && o.value.length <= 100 && (o.description ?? '').length <= 100);
        assert.ok((c.max_values ?? 1) <= c.options.length);
      }
    }
  }
  const size = (p.embeds ?? []).reduce((n, e) => n + [e.title, e.description, e.footer?.text, ...(e.fields ?? []).flatMap(f => [f.name, f.value])].join('').length, 0);
  assert.ok(size <= 6000, `${size} characters of embeds`); assert.ok((p.embeds ?? []).length <= 10);
}
export function checkForm(m) {
  assert.ok(m.title.length <= 45 && m.custom_id.length <= 100 && m.components.length <= 5, m.title);
  for (const c of m.components.flatMap(r => r.components)) { assert.ok(c.label.length <= 45, c.label); assert.ok((c.placeholder ?? '').length <= 100); assert.ok((c.value ?? '').length <= (c.max_length ?? 4000)); }
}
// Discord's limits for one slash command.
export function checkCommand(c) {
  let size = 0;
  const walk = o => {
    assert.match(o.name, /^[a-z0-9_-]{1,32}$/); assert.ok(o.description.length >= 1 && o.description.length <= 100, `${c.name} ${o.name}`);
    assert.ok((o.options?.length ?? 0) <= 25 && (o.choices?.length ?? 0) <= 25, `${c.name} ${o.name}`);
    size += o.name.length + o.description.length;
    for (const x of o.choices ?? []) size += x.name.length + String(x.value).length;
    for (const x of o.options ?? []) walk(x);
    const req = (o.options ?? []).filter(x => x.type > 2).map(x => Boolean(x.required));
    assert.ok(!req.includes(true) || req.lastIndexOf(true) < (req.indexOf(false) + 1 || Infinity), `${c.name} ${o.name}: required options come first`);
  };
  walk(c);
  assert.ok(size < 4000, `${c.name}: ${size} characters`);
}
