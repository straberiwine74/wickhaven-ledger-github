// Building blocks shared by the private button panels (/ledger, /ledger-staff, /ledger-event and /ledger-admin).
// Components are plain Discord JSON, so they're easy to read and to test.
import { createHash } from 'node:crypto';
import { card } from './ui.js';

export const EPHEMERAL = 64;
export const PAGE_SIZE = 25; // most choices Discord allows in one menu
const STYLE = { primary: 1, secondary: 2, success: 3, danger: 4 };
const cut = (t, n) => { t = String(t ?? ''); return t.length <= n ? t : `${t.slice(0, n - 1)}…`; };

export const row = (...components) => ({ type: 1, components: components.filter(Boolean) });
export const button = (custom_id, label, style = 'secondary', extra = {}) => ({ type: 2, style: STYLE[style], custom_id, label: cut(label, 80), ...extra });
export const linkButton = (url, label) => ({ type: 2, style: 5, url, label: cut(label, 80) });
export const option = (label, value, description) => ({ label: cut(label, 100), value: String(value), ...(description ? { description: cut(description, 100) } : {}) });
// options: at most 25 (use pageOf first). Extra: min_values, max_values.
export const menu = (custom_id, placeholder, options, extra = {}) => row({ type: 3, custom_id, placeholder: cut(placeholder, 150), options, ...extra });
export const roleMenu = (custom_id, placeholder, extra = {}) => row({ type: 6, custom_id, placeholder: cut(placeholder, 150), ...extra });
export const userMenu = (custom_id, placeholder, extra = {}) => row({ type: 5, custom_id, placeholder: cut(placeholder, 150), ...extra });
export const channelMenu = (custom_id, placeholder, channel_types, extra = {}) => row({ type: 8, custom_id, placeholder: cut(placeholder, 150), channel_types, ...extra });

export function form(custom_id, title, inputs) {
  return { custom_id, title: cut(title, 45), components: inputs.map(({ long, label, ...o }) => row({ type: 4, style: long ? 2 : 1, required: true, label: cut(label, 45), ...o })) };
}

// A form that takes one file. Read it with fields.getUploadedFiles('file').
export const uploadForm = (custom_id, title, label, description) => ({ custom_id, title: cut(title, 45), components: [{ type: 18, label: cut(label, 45), description: cut(description, 100), component: { type: 19, custom_id: 'file', min_values: 1, max_values: 1, required: true } }] });

export function pageOf(list, page = 0, size = PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(list.length / size));
  const at = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  return { items: list.slice(at * size, (at + 1) * size), page: at, pages };
}
// Previous/next buttons, or null when everything fits on one page. idFor(page) gives the customId.
export const pager = ({ page, pages }, idFor) => pages < 2 ? null : row(
  button(idFor(page - 1), '◀ Previous', 'secondary', { disabled: page === 0 }),
  button(`${idFor(page)}:at`, `Page ${page + 1} of ${pages}`, 'secondary', { disabled: true }),
  button(idFor(page + 1), 'Next ▶', 'secondary', { disabled: page >= pages - 1 }));

// A short stand-in for a saved name: names can be longer than a customId allows. It's only ever
// looked up in the player's own list, so a made-up one finds nothing.
export const keyOf = text => createHash('sha256').update(String(text)).digest('hex').slice(0, 16);

// Discord allows 6,000 characters across all of a message's embeds together: trims the longest
// text first until they fit.
export function fitEmbeds(embeds) {
  const parts = embeds.flatMap(e => [...(e.description ? [[e, 'description']] : []), ...(e.fields ?? []).map(f => [f, 'value'])]);
  const size = () => embeds.reduce((n, e) => n + [e.title, e.description, e.footer?.text, ...(e.fields ?? []).flatMap(f => [f.name, f.value])].join('').length, 0);
  for (let over = size() - 6000; over > 0 && parts.length; over = size() - 6000) {
    const [o, k] = parts.sort(([a, x], [b, y]) => b[y].length - a[x].length)[0];
    if (o[k].length <= 40) break;
    o[k] = cut(o[k], Math.max(40, o[k].length - over));
  }
  return embeds;
}

export const isPanel = (interaction, prefix) => Boolean(interaction.customId?.startsWith(prefix));

// What someone typed in a form that couldn't be saved, so nothing is lost.
export function typedBack(interaction) {
  const inputs = [...(interaction.fields?.fields?.values?.() ?? [])].filter(f => f.value);
  return inputs.length ? card({ title: 'What you wrote (copy it before trying again)', tone: 'neutral', description: inputs.map(f => f.value).join('\n\n') }) : null;
}
