// The copying half of /ledger-event move. Discord can't move a thread to another channel, so its
// messages are posted again in the new thread through a webhook, with each author's name and
// picture. Nothing here deletes or changes the old thread. EventBoard (events.js) runs the move.
import { PermissionFlagsBits as P } from 'discord.js';
import { clean } from './ui.js';

const MB = 1024 * 1024;
export const uploadLimit = guild => ({ 2: 50 * MB, 3: 100 * MB })[guild?.premiumTier] ?? 10 * MB;
const newer = (a, b) => BigInt(a) > BigInt(b);

// What the Ledger lacks in each channel. Returns ["#a: Send Messages, …"], empty when all is well.
export function moveProblems({ from, to, me, thread, picture }) {
  const lacks = (channel, need) => { const p = channel.permissionsFor(me), missing = need.filter(([, bit]) => !p?.has(bit)).map(([n]) => n); return missing.length ? [`<#${channel.id}>: ${missing.join(', ')}`] : []; };
  const view = [['View Channel', P.ViewChannel]], history = [['Read Message History', P.ReadMessageHistory]];
  return [...lacks(from, [...view, ...history]),
    ...lacks(to, [...view, ['Send Messages', P.SendMessages], ['Embed Links', P.EmbedLinks], ...(picture || thread ? [['Attach Files', P.AttachFiles]] : []),
      ...(thread ? [...history, ['Manage Webhooks', P.ManageWebhooks], ['Create Public Threads', P.CreatePublicThreads], ['Send Messages in Threads', P.SendMessagesInThreads]] : [])])];
}

export async function download(url, limit = 100 * MB) {
  const r = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`download failed (${r.status})`);
  if (Number(r.headers.get('content-length') ?? 0) > limit) throw new Error('too big');
  const data = Buffer.from(await r.arrayBuffer());
  if (data.length > limit) throw new Error('too big');
  return data;
}

// Webhook names are 1–80 characters and can't contain "discord" or "clyde": a hair space breaks those up.
export function hookName(name) {
  const t = String(name ?? '').replace(/[\r\n]+/g, ' ').trim().replace(/discord|clyde/gi, w => `${w[0]}\u200a${w.slice(1)}`);
  let out = '';
  for (const c of t) { if (out.length + c.length > 80) break; out += c; }
  return out || 'Unknown';
}
// Splits text into pieces Discord accepts, at a line or word break where there is one.
export function splitText(text, max = 2000) {
  const out = [];
  let rest = String(text ?? '');
  while (rest.length > max) {
    let at = rest.lastIndexOf('\n', max - 1) + 1;
    if (at < max / 2) at = rest.lastIndexOf(' ', max - 1) + 1;
    if (at < max / 2) at = /[\uD800-\uDBFF]/.test(rest[max - 1]) ? max - 1 : max;
    out.push(rest.slice(0, at)); rest = rest.slice(at);
  }
  return [...out, rest].filter(t => t.trim());
}

const isCdn = url => /^https:\/\/(cdn|media)\.discordapp\.(com|net)\//i.test(url ?? '');
const values = list => [...(list?.values?.() ?? list ?? [])];
// Cards posted by bots and webhooks. Link previews are left out: Discord makes those again by itself.
function cards(m, content) {
  if (!m.author?.bot && !m.webhookId) return [];
  return values(m.embeds).map(e => e.data ?? e).filter(e => (e.type ?? 'rich') === 'rich' && !(e.url && content.includes(e.url))).slice(0, 10).map(e => {
    const pick = (o, ...keys) => o ? Object.fromEntries(keys.filter(k => o[k] != null).map(k => [k, o[k]])) : undefined;
    return Object.fromEntries(Object.entries({ ...pick(e, 'title', 'description', 'url', 'timestamp', 'color'), footer: pick(e.footer, 'text', 'icon_url'), image: pick(e.image, 'url'), thumbnail: pick(e.thumbnail, 'url'),
      author: pick(e.author, 'name', 'url', 'icon_url'), fields: e.fields?.map(f => pick(f, 'name', 'value', 'inline')) }).filter(([, v]) => v !== undefined));
  });
}
function pollText(poll) {
  if (!poll) return '';
  const lines = values(poll.answers).map(a => `• ${a.text ?? ''}${a.voteCount ? ` (${a.voteCount} vote${a.voteCount === 1 ? '' : 's'})` : ''}`);
  return `📊 **${poll.question?.text ?? 'Poll'}**\n${lines.join('\n')}`;
}
const STICKER = { 1: 'png', 2: 'png', 4: 'gif' }; // 3 is an animation format that can't be uploaded

// Copies every message, oldest first, until none are left (so anything posted meanwhile is caught).
// Returns { copied, missing: [text], complete, lastId, authors }. It never throws: a message or file
// that can't be copied is noted in the new thread and in `missing`.
export async function copyThread({ from, to, hook, guild, get = download, onProgress = async () => {} }) {
  const limit = uploadLimit(guild), result = { copied: 0, missing: [], complete: true, lastId: '0', authors: new Set() };
  const members = new Map();
  const memberOf = async m => {
    if (m.member) return m.member;
    if (!members.has(m.author.id)) members.set(m.author.id, await guild.members.fetch(m.author.id).catch(() => null));
    return members.get(m.author.id);
  };
  const link = m => `https://discord.com/channels/${guild.id}/${from.id}/${m.id}`;
  const miss = text => { result.complete = false; result.missing.push(text); };
  const failed = e => `${e?.code ?? ''} ${e?.message ?? 'unknown'}`.trim();
  // These mean every later message would fail too.
  const over = e => [10003, 10015, 50001, 50013, 50027].includes(e?.code);

  async function copy(m) {
    const src = m.reference?.type === 1 ? values(m.messageSnapshots)[0] ?? m : m; // a forwarded message
    const member = m.webhookId ? null : await memberOf(m), look = member?.displayAvatarURL ? member : m.author;
    const as = { username: hookName(member?.displayName ?? m.author.displayName ?? m.author.globalName ?? m.author.username), avatarURL: look.displayAvatarURL?.({ extension: 'png', size: 256, forceStatic: true }), threadId: to.id, allowedMentions: { parse: [] },
      ...(m.flags?.has?.(4) ? { flags: 4 } : {}) };
    if (!m.webhookId && !m.author.bot) result.authors.add(m.author.id);
    const stickers = values(src.stickers), notes = [], text0 = src.content ?? '';
    const text = [text0, pollText(src.poll), ...stickers.filter(s => !STICKER[s.format]).map(s => `*(sticker: ${clean(s.name)})*`)].filter(Boolean).join('\n');
    const embeds = cards({ ...src, author: m.author, webhookId: m.webhookId }, text0);

    // Pictures inside cards are uploaded again, because links to uploaded files expire.
    const files = [];
    for (const [i, e] of embeds.entries()) for (const k of ['image', 'thumbnail']) if (files.length < 10 && isCdn(e[k]?.url)) {
      const name = `card-${i}-${k}.${/\.(png|jpe?g|gif|webp)(\?|$)/i.exec(e[k].url)?.[1]?.toLowerCase() ?? 'png'}`;
      try { files.push({ attachment: await get(e[k].url, limit), name }); e[k] = { url: `attachment://${name}` }; }
      catch { notes.push('a picture in a card'); delete e[k]; }
    }
    // Files go in groups that fit one upload.
    const groups = [files]; let size = files.reduce((n, f) => n + f.attachment.length, 0);
    const wanted = [...values(src.attachments).map(a => ({ url: a.url, name: a.name, size: a.size, description: a.description })), ...stickers.filter(s => STICKER[s.format]).map(s => ({ url: s.url, name: `${s.name}.${STICKER[s.format]}`, size: 0 }))];
    const send = async p => { await hook.send({ ...as, ...p }); };
    const big = f => `${f.name} (${(f.size / MB).toFixed(1)} MB, too big for this server)`;
    const pending = [];
    for (const f of wanted) {
      if (f.size > limit) { notes.push(big(f)); continue; }
      if (size + f.size > limit || (groups.at(-1).length >= 10)) { groups.push([]); size = 0; }
      groups.at(-1).push(f); size += f.size; pending.push(f);
    }
    const chunks = splitText(text), more = [];
    let sent = false;
    for (const t of chunks.slice(0, -1)) { await send({ content: t }); sent = true; }
    for (const [i, group] of groups.entries()) {
      const ready = [];
      for (const f of group) {
        if (Buffer.isBuffer(f.attachment)) { ready.push(f); continue; }
        try { ready.push({ attachment: await get(f.url, limit), name: f.name, ...(f.description ? { description: f.description } : {}) }); } catch { notes.push(f.name); }
      }
      const base = i ? {} : { ...(chunks.length ? { content: chunks.at(-1) } : {}), ...(embeds.length ? { embeds } : {}) };
      if (!ready.length && !base.content && !base.embeds) continue;
      try { await send({ ...base, ...(ready.length ? { files: ready } : {}) }); sent = true; }
      catch (e) {
        if (over(e) || (!ready.length && !base.embeds)) throw e;
        // Too much at once, or one bad part: send the text, then each file by itself.
        if (base.content) { await send({ content: base.content }); sent = true; }
        const own = base.embeds ? ready.filter(f => f.name.startsWith('card-')) : [];
        if (base.embeds) try { await send({ embeds: base.embeds, ...(own.length ? { files: own } : {}) }); sent = true; } catch (again) { if (over(again)) throw again; notes.push('a card'); }
        for (const f of ready.filter(x => !own.includes(x))) try { await send({ files: [f] }); sent = true; } catch (again) { if (over(again)) throw again; notes.push(f.name); }
      }
    }
    if (!sent && !notes.length) notes.push('a message in a format that can\u2019t be copied');
    if (notes.length) {
      miss(`${notes.map(n => clean(n)).join(', ')} • [message](${link(m)})`);
      for (const t of splitText(`-# ⚠️ Not copied: ${notes.map(n => clean(n)).join(', ')} • [original](${link(m)})`)) await send({ content: t });
    }
    if (sent) result.copied++;
  }

  let failures = 0;
  try {
    for (;;) {
      const page = values(await from.messages.fetch({ limit: 100, after: result.lastId, cache: false })).sort((a, b) => newer(a.id, b.id) ? 1 : -1);
      if (!page.length) break;
      for (const m of page) {
        if (!m.system) try { await copy(m); failures = 0; } catch (e) {
          console.error(`An event thread message could not be copied: ${failed(e)}`);
          miss(`[a message](${link(m)}) from ${clean(m.author?.username ?? 'someone')}`);
          if (over(e) || ++failures >= 5) { miss('everything after that message'); return result; }
        }
        result.lastId = m.id;
      }
      await onProgress(result.copied).catch(() => {});
    }
  } catch (e) { console.error(`An event thread could not be read to the end: ${failed(e)}`); miss('the rest of the thread (the Ledger couldn\u2019t keep reading it)'); }
  return result;
}

// Adds the old thread's people to the new one, quietly. Falls back to the people who wrote in it
// and signed up, when Discord won't list the thread's members. Returns how many couldn't be added.
export async function addMembers({ from, to, guild, known }) {
  let ids;
  try { ids = values(await from.members.fetch()).map(m => m.id); } catch { ids = []; }
  let left = 0;
  for (const id of new Set([...ids, ...known])) {
    try {
      const member = await guild.members.fetch(id);
      if (member.user?.bot) continue;
      await to.members.add(id);
    } catch (e) { if (e?.code !== 10007) left++; }
  }
  return left;
}
