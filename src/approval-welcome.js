// After staff approve a new character, the player gets a DM with their next
// steps: post in the character directory (using the pinned template), import
// into Avrae, register Tupper brackets, and go adventure. If their DMs are
// closed, the same steps are posted in their private review thread instead.
// Every channel, role and name comes from the server's settings, so each server
// gets its own text. Steps for settings that aren't set are left out or kept generic.
// Admins can replace the whole message with their own (/ledger-setup approval-dm), which
// opens a form filled in with the current text and is saved as the approval_dm setting.
import { UserError } from './admin.js';
import { card, message, clean } from './ui.js';

const ok = id => /^\d{17,20}$/.test(id ?? '');
// opts: directoryId, templateUrl, botSpamId, lfgId
export function approvalSteps(name, { directoryId, templateUrl, botSpamId, lfgId } = {}) {
  const template = /^https:\/\/(www\.)?discord\.com\/channels\/\d+\/\d+(\/\d+)?$/.test(templateUrl ?? '') ? ` using [the template](${templateUrl})` : ' using the template in the forum’s post guidelines';
  const steps = [];
  if (ok(directoryId)) steps.push({ title: 'Add them to the directory', value: `Open <#${directoryId}>, click **New Post**, and share ${clean(name)}${template}: sheet link, portrait, appearance, personality and backstory. Tag the post **Active**.` });
  steps.push({ title: 'Bring them into Avrae', value: `${ok(botSpamId) ? `In <#${botSpamId}>: ` : ''}\`!import <sheet link>\`, then \`!classinfo\`, then \`!welcome\` for your starting goodies.` });
  steps.push({ title: 'Register your Tupper', value: 'Run `/ledger-tupper register` with the same brackets you use in Tupperbox, so your in-character writing earns AP.' });
  steps.push({ title: 'Go adventure', value: ok(lfgId) ? `Jump into a scene or find a group in <#${lfgId}>.` : 'Jump into a scene or find a group.' });
  const numbers = ['1️⃣', '2️⃣', '3️⃣', '4️⃣'];
  return steps.map((s, i) => ({ name: `${numbers[i]} ${s.title}`, value: s.value }));
}

// opts also takes: serverName (display name or Discord server name), adventurerName (role name)
export function approvalWelcome(name, guildId, threadId, opts = {}) {
  const fields = approvalSteps(name, opts);
  if (threadId) fields.push({ name: 'Your review thread', value: `https://discord.com/channels/${guildId}/${threadId}` });
  const server = clean(opts.serverName || 'the server');
  if (opts.custom) {
    const fill = t => fillPlaceholders(t, { character: clean(name), player: opts.playerId ? `<@${opts.playerId}>` : 'adventurer', server });
    // Titles can't show a mention, so {player} is dropped there.
    const title = fillPlaceholders(opts.custom.title, { character: clean(name), player: '', server }).replace(/ {2,}/g, ' ').trim();
    return message(card({ title, description: fill(opts.custom.body), tone: 'success', fields: threadId ? fields.slice(-1) : [] }));
  }
  const role = opts.adventurerName ? `You now have the **${clean(opts.adventurerName)}** role and the rest of ${server} is open to you. ` : '';
  return message(card({ title: `🎉 ${clean(name)} is approved!`, description: `Welcome to ${server}. ${role}Here’s what to do next:`, tone: 'success', fields }));
}

// Builds the welcome options from the server's settings and Discord names.
export async function welcomeOptions(client, guildId, settings = {}) {
  let guild = null;
  try { guild = await client.guilds.fetch(guildId); } catch {}
  let adventurerName = null;
  if (ok(settings.adventurer_role)) adventurerName = (await guild?.roles?.fetch(settings.adventurer_role).catch(() => null))?.name ?? null;
  return {
    directoryId: settings.directory_forum, templateUrl: settings.directory_template_url, botSpamId: settings.bot_commands_channel,
    lfgId: settings.lfg_channel, custom: settings.approval_dm ?? null,
    serverName: settings.display_name || guild?.name || null, adventurerName
  };
}

// Never throws: the approval is already saved.
export async function sendApprovalWelcome({ client, pool, guildId, playerId, nameKey, name, settings = {} }) {
  let threadId = null, thread = null;
  try {
    threadId = (await pool.query('SELECT thread_id FROM ledger_test_review_posts WHERE guild_id=$1 AND player_id=$2 AND name_key=$3', [guildId, playerId, nameKey])).rows[0]?.thread_id ?? null;
    if (threadId) thread = await client.channels.fetch(threadId).catch(() => null);
  } catch {}
  const payload = approvalWelcome(name, guildId, threadId, { ...await welcomeOptions(client, guildId, settings), playerId });
  try {
    const user = await client.users.fetch(playerId);
    await user.send(payload);
    return 'dm';
  } catch (e) {
    console.error(`Approval DM could not be sent to ${playerId} (Discord ${e?.code ?? 'error'}); posting next steps in the review thread.`);
    const sent = await thread?.send({ content: `<@${playerId}>, your DMs are closed, so here are your next steps:`, embeds: payload.embeds, allowedMentions: { parse: [], users: [playerId] } }).catch(() => null);
    return sent ? 'thread' : 'failed';
  }
}

// ---- Editing the message (/ledger-setup approval-dm) ----
export const PLACEHOLDERS = ['character', 'player', 'server'];
const fillPlaceholders = (text, values) => text.replace(/\{(character|player|server)\}/gi, (_, k) => values[k.toLowerCase()]);

// Channels an admin can write as #name. Names used by more than one channel are left out.
function namedChannels(guild) {
  const byName = new Map();
  for (const ch of guild?.channels?.cache?.values?.() ?? []) {
    if (!ch.name || [4, 10, 11, 12].includes(ch.type)) continue; // categories and threads
    const k = ch.name.toLowerCase();
    byName.set(k, byName.has(k) ? null : ch);
  }
  return [...byName].filter(([, ch]) => ch).sort((a, b) => b[0].length - a[0].length);
}
// "#general" becomes a clickable channel link; anything that isn't a channel stays as typed.
export function linkChannels(text, guild) {
  const channels = namedChannels(guild);
  // "#rules" also finds "#📜》rules", as long as only one channel fits.
  const plain = new Map();
  for (const [name, ch] of channels) {
    const short = name.replace(/^[^\p{L}\p{N}]+/u, '');
    if (short && short !== name) plain.set(short, plain.has(short) ? null : ch);
  }
  const taken = new Set([...guild?.channels?.cache?.values?.() ?? []].filter(ch => ch.type !== 4).map(ch => ch.name?.toLowerCase()));
  for (const [short, ch] of plain) if (ch && !taken.has(short)) channels.push([short, ch]);
  channels.sort((a, b) => b[0].length - a[0].length);
  return text.replace(/(?<![\p{L}\p{N}<#&/])#[^\s#<>]+/gu, word => {
    const lower = word.slice(1).toLowerCase();
    const hit = channels.find(([name]) => lower.startsWith(name) && !/^[\p{L}\p{N}_-]/u.test(lower.slice(name.length)));
    return hit ? `<#${hit[1].id}>${word.slice(1 + hit[0].length)}` : word;
  });
}
// The reverse, so the form shows #general and not <#123…>.
export function unlinkChannels(text, guild) {
  const names = new Map(namedChannels(guild).map(([, ch]) => [ch.id, ch.name]));
  return text.replace(/<#(\d{17,20})>/g, (m, id) => names.has(id) ? `#${names.get(id)}` : m);
}
// The built-in message written out as editable text.
export function defaultTemplate(opts = {}) {
  const role = opts.adventurerName ? ` You now have the **${clean(opts.adventurerName)}** role and the rest of {server} is open to you.` : '';
  return { title: '🎉 {character} is approved!', body: [`Welcome to {server}.${role} Here’s what to do next:`, ...approvalSteps('{character}', opts).map(f => `**${f.name}**\n${f.value}`)].join('\n\n') };
}
export const APPROVAL_FORM = 'setup:approval-dm';
export async function approvalForm(client, guild, settings = {}) {
  const current = settings.approval_dm ?? defaultTemplate(await welcomeOptions(client, guild.id, settings));
  const body = unlinkChannels(current.body, guild).slice(0, 4000);
  const input = o => ({ type: 1, components: [{ type: 4, required: true, ...o }] });
  return { custom_id: APPROVAL_FORM, title: 'Approval DM', components: [
    input({ custom_id: 'title', label: 'Title', style: 1, max_length: 200, value: current.title }),
    input({ custom_id: 'body', label: 'Message', style: 2, max_length: Math.max(3500, body.length), value: body, placeholder: '{character}, {player} and {server} fill in. #channel-name becomes a link.' })
  ] };
}
// What a player would see, with the server's current settings.
export async function approvalPreview(client, guildId, settings, playerId) {
  return approvalWelcome('Lira Moonclaw', guildId, null, { ...await welcomeOptions(client, guildId, settings), playerId }).embeds[0];
}
// Reads the submitted form. Returns the value to save and anything worth pointing out.
export function readApprovalForm(fields, guild) {
  const title = fields.getTextInputValue('title'), body = linkChannels(fields.getTextInputValue('body'), guild);
  if (!title.trim() || !body.trim()) throw new UserError('The approval DM needs both a title and a message.');
  return { value: { title, body }, notes: formNotes(title, body, PLACEHOLDERS) };
}
// What to point out about saved text: placeholders that don't exist and #names that didn't link.
export function formNotes(title, body, allowed) {
  const unknown = [...new Set(`${title} ${body}`.match(/\{[a-z_ ]+\}/gi) ?? [])].filter(p => !allowed.includes(p.slice(1, -1).toLowerCase()));
  const channels = [...new Set(body.match(/(?<![\p{L}\p{N}<#&/])#\p{L}[\p{L}\p{N}_-]*/gu) ?? [])];
  const notes = [];
  if (unknown.length) notes.push(`These don’t fill in and will show as typed: ${unknown.join(', ')}. You can use ${allowed.slice(0, -1).map(p => `{${p}}`).join(', ')} and {${allowed.at(-1)}}.`);
  if (channels.length) notes.push(`No single channel matches ${channels.join(', ')}, so ${channels.length === 1 ? 'it' : 'they'} won’t be clickable. Check the spelling, or paste the channel as \`<#channel ID>\`.`);
  return notes;
}
