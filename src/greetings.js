// Welcome and goodbye messages: posted when someone joins or leaves a server.
// Each server picks a channel for each one (no channel = off) and can write its own
// wording in a form (/ledger-setup welcome, /ledger-setup goodbye).
// The welcome is a card with a picture; the goodbye is a short plain message.
//
// Discord only tells a bot about joins and leaves when Server Members Intent is on in
// the Developer Portal. Asking for it while it's off stops the bot from logging in, so
// bot.js checks with memberEventsAllowed() first and runs without it if it's off.
import { escapeMarkdown } from 'discord.js';
import { UserError } from './admin.js';
import { card, message, clean } from './ui.js';
import { linkChannels, unlinkChannels, formNotes } from './approval-welcome.js';

export const GREETINGS = {
  welcome: { label: 'Welcome message', channel: 'welcome_channel', message: 'welcome_message', when: 'joins' },
  goodbye: { label: 'Goodbye message', channel: 'goodbye_channel', message: 'goodbye_message', when: 'leaves' }
};
export const GREETING_PLACEHOLDERS = ['name', 'username', 'player', 'server'];
export const INTENT_HELP = 'Joins and leaves can\u2019t be seen yet. The bot\u2019s owner needs to turn on **Server Members Intent** in the Discord Developer Portal (Bot page), then restart the Ledger.';

// ---- Server Members Intent ----
const MEMBER_FLAGS = (1n << 14n) | (1n << 15n); // the full intent, or the version for bots in under 100 servers
export const hasMemberIntent = app => (BigInt(app?.flags_new ?? app?.flags ?? 0) & MEMBER_FLAGS) !== 0n;
// getApp: () => the bot's application from Discord. Any failure reads as "not allowed", so the bot still starts.
export async function memberEventsAllowed(getApp, { tries = 3, wait = 2000 } = {}) {
  for (let i = 1; i <= tries; i++) {
    try { return hasMemberIntent(await getApp()); }
    catch (e) {
      if (i === tries) { console.error(`Could not check Server Members Intent (${e?.code ?? e?.status ?? ''} ${e?.message ?? 'unknown'}); starting without welcome and goodbye messages.`); return false; }
      await new Promise(r => setTimeout(r, wait));
    }
  }
}

// ---- Standard wording ----
export function defaultGreeting(kind, { guild, settings = {} } = {}) {
  if (kind === 'goodbye') return { body: '**{username}** has left the server.\n\nSafe travels, and may the road ahead lead somewhere good.' };
  const steps = [
    guild?.rulesChannelId ? `Read the rules in <#${guild.rulesChannelId}>` : 'Read the server rules',
    'Make your character, then send it in with `/ledger-character submit`',
    ...(settings.directory_forum ? [`Meet everyone\u2019s characters in <#${settings.directory_forum}>`] : []),
    ...(settings.lfg_channel ? [`Find people to play with in <#${settings.lfg_channel}>`] : [])
  ];
  return { title: 'Hey {name}, welcome to {server}!', image: 'member', body: [
    'We\u2019re glad you\u2019re here. Take a look around, say hello, and start your story when you\u2019re ready.',
    `## 🚨 START HERE 🚨\n${steps.map(s => `- ${s}`).join('\n')}`,
    '## ⚔️ WHAT YOU CAN DO ⚔️\n- Write scenes with other players\n- Take on quests and adventures\n- Make friends, rivals and a name for yourself',
    '## ❓ NEED HELP? ❓\nAsk away! Staff and players are happy to help you settle in.'
  ].join('\n\n') };
}

// ---- Building the message ----
// Names are typed by strangers, so formatting, mentions and links in them are switched off.
const safeName = n => escapeMarkdown(String(n ?? ''), { maskedLink: true, heading: true }).replace(/</g, '\\<').replace(/:\/\//g, ':\u200b//');
const fill = (text, values) => text.replace(/\{(name|username|player|server)\}/gi, (_, k) => values[k.toLowerCase()]);

export function greeting(kind, { member, guild, settings = {} }) {
  const saved = settings[GREETINGS[kind].message] ?? defaultGreeting(kind, { guild, settings });
  const user = member.user ?? member;
  const name = safeName(member.displayName ?? user.globalName ?? user.username);
  const values = { name, username: safeName(user.username), player: `<@${user.id}>`, server: clean(settings.display_name || guild?.name || 'the server') };
  if (kind === 'goodbye') return { content: fill(saved.body, values).slice(0, 2000), allowedMentions: { parse: [] } };
  // A title can't show a mention, so {player} is the name there.
  const embed = card({ title: fill(saved.title, { ...values, player: name }), description: fill(saved.body, values), tone: 'success' });
  const picture = saved.image === 'member' ? (member.displayAvatarURL ?? user.displayAvatarURL)?.call(member.displayAvatarURL ? member : user, { size: 256 })
    : saved.image === 'server' ? guild?.iconURL?.({ size: 256 }) : saved.image === 'none' ? null : saved.image;
  if (picture) embed.thumbnail = { url: picture };
  return message(embed);
}
// Posts one if this server has it on. Returns true if something was posted.
export async function sendGreeting(kind, { member, guild, settings, send }) {
  const channelId = settings[GREETINGS[kind].channel];
  if (!channelId || member.user?.bot) return false;
  await send(channelId, greeting(kind, { member, guild, settings }));
  return true;
}
// The admin sees their own name and picture in the preview.
export function greetingPreview(kind, { member, guild, settings }) {
  const p = greeting(kind, { member, guild, settings });
  return p.embeds?.[0] ?? card({ description: p.content, tone: 'neutral' });
}

// ---- The form ----
// The form's id carries the message and, if one was picked with Edit, the channel to post in.
const FORM = 'setup:greeting:';
export const greetingFormId = (kind, channelId) => `${FORM}${kind}${channelId ? `:${channelId}` : ''}`;
export function parseGreetingForm(customId) {
  const [, , kind, channelId = null] = customId?.startsWith(FORM) ? customId.split(':') : [];
  return Object.hasOwn(GREETINGS, kind ?? '') ? { kind, channelId } : null;
}
export function greetingForm(kind, guild, settings = {}, channelId = null) {
  const current = settings[GREETINGS[kind].message] ?? defaultGreeting(kind, { guild, settings });
  const limit = kind === 'welcome' ? 4000 : 1800;
  const body = unlinkChannels(current.body, guild).slice(0, limit);
  const input = o => ({ type: 1, components: [{ type: 4, required: true, ...o }] });
  const text = input({ custom_id: 'body', label: 'Message', style: 2, max_length: Math.max(kind === 'welcome' ? 3500 : 1500, body.length), value: body, placeholder: '{name}, {username}, {player} and {server} fill in. #channel-name becomes a link.' });
  return { custom_id: greetingFormId(kind, channelId), title: GREETINGS[kind].label, components: kind === 'goodbye' ? [text] : [
    input({ custom_id: 'title', label: 'Title', style: 1, max_length: 200, value: current.title }),
    text,
    input({ custom_id: 'image', label: 'Picture: member, server, none or a link', style: 1, required: false, max_length: 500, value: current.image, placeholder: 'member = their profile picture, server = your server icon' })
  ] };
}
export function readGreetingForm(kind, fields, guild) {
  const body = linkChannels(fields.getTextInputValue('body'), guild);
  const title = kind === 'welcome' ? fields.getTextInputValue('title') : null;
  if (!body.trim() || (title !== null && !title.trim())) throw new UserError(kind === 'welcome' ? 'The welcome message needs both a title and a message.' : 'The goodbye message can\u2019t be blank.');
  const notes = formNotes(title ?? '', body, GREETING_PLACEHOLDERS);
  if (kind === 'goodbye') return { value: { body }, notes };
  const image = fields.getTextInputValue('image') || 'none';
  if (/^https:\/\/(cdn|media)\.discordapp\.(com|net)\/(ephemeral-)?attachments\//i.test(image.trim())) notes.push('Links to pictures uploaded to Discord can expire. If the picture disappears later, use one hosted somewhere else.');
  return { value: { title, body, image }, notes };
}
