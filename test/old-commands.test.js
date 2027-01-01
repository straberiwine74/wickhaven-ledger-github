import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';

// Players are sent to commands by cards, errors, DMs, aliases, the README and the wiki. None of them
// may name a command that no longer exists.
const OLD = /(?<![\w.])\/(?:ledger-(?:ap|character|xp|tupper|quests|journal|review|approve|reject|slots|adjust|audit|xp-adjust|weather|setup|tickets|optin)(?![\w-]|\.html)|alerts\b(?!\.js)|birthday\b(?!s?\.js)|quest stars|ledger-(?:staff|event) (?:character|ap|xp|weather|create|edit|list|add|remove|move|end|delete)\b)/g;
const root = new URL('../', import.meta.url);
const files = dir => readdirSync(new URL(dir, root)).flatMap(n => { const p = `${dir}${n}`; return statSync(new URL(p, root)).isDirectory() ? files(`${p}/`) : /\.(js|mjs|cjs|html|md|txt|py|json)$/.test(n) ? [p] : []; });
const all = [...['src/', 'avrae/', 'wiki-src/', 'docs/'].flatMap(files), ...readdirSync(root).filter(n => /\.(md|txt|cjs|mjs|js)$/.test(n))];

test('nothing mentions a removed command', () => {
  assert.ok(all.length > 100 && '`/ledger-xp claim`, /alerts add, /ledger-setup, /ledger-staff ap adjust, /ledger-event move'.match(OLD).length === 5);
  assert.deepEqual(all.flatMap(f => (readFileSync(new URL(f, root), 'utf8').match(OLD) ?? []).map(m => `${f}: ${m}`)), []);
});
test('the wiki names no other bots, and its Ledger pages cover each new command', () => {
  const pages = files('wiki-src/').concat(files('docs/')).filter(f => /\.(html|js)$/.test(f));
  assert.deepEqual(pages.filter(f => /avrae|tupperbox|apollo|carl-?bot|mee6|dyno/i.test(readFileSync(new URL(f, root), 'utf8'))), []);
  for (const [page, names] of [['the-ledger', ['/ledger', '/quest board', '/ledger-event', '/mentor']], ['ledger-moderators', ['/ledger-staff', '/ledger-event']], ['ledger-setup', ['/ledger-admin', '/ledger-staff']]]) {
    const html = readFileSync(new URL(`docs/${page}.html`, root), 'utf8'); for (const n of names) assert.ok(html.includes(`<code>${n}`), `${page}: ${n}`);
  }
});
