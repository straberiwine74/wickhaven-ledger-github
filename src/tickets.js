// Support tickets. A player opens a ticket of one of the server's types (General help
// by default; admins add types like Suggestion or Harassment, each with its own ping
// role). The Ledger opens a private thread in the ticket channel, adds the player and
// pings staff. When the ticket is resolved, a transcript is saved to the staff-only
// archive channel and the thread is locked (or deleted, per the server's setting).
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, PermissionFlagsBits as P } from 'discord.js';
import { UserError, staffAllowed } from './admin.js';
import { staffRoles, settingValue } from './guild-settings.js';
import { missingReviewPermissions } from './review-posts.js';
import { card, message, clean, fitLines } from './ui.js';

export const ticketSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_ticket_types (
    guild_id text NOT NULL, type_key text NOT NULL, name text NOT NULL, emoji text, description text,
    ping_role text, created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (guild_id, type_key))`,
  `CREATE TABLE IF NOT EXISTS ledger_tickets (
    guild_id text NOT NULL, ticket_no integer NOT NULL, type_key text NOT NULL, type_name text NOT NULL,
    player_id text NOT NULL, subject text NOT NULL, details text NOT NULL, thread_id text,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolving','resolved','closed')),
    opened_at timestamptz NOT NULL DEFAULT now(), resolved_at timestamptz, resolved_by text, resolution text,
    archive_url text, PRIMARY KEY (guild_id, ticket_no))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ledger_tickets_thread ON ledger_tickets (thread_id) WHERE thread_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS ledger_tickets_player ON ledger_tickets (guild_id, player_id, status)`
];

// Used when a server hasn't added any types of its own.
export const DEFAULT_TYPE = { type_key: 'help', name: 'General help', emoji: '❓', description: 'Questions, problems or anything else for staff', ping_role: null };
export const MAX_TYPES = 25;
export const typeKey = name => String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const one = s => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
export const ticketLabel = t => `#${t.ticket_no}`;
export const threadTitle = (t, username) => `🎫 ${t.ticket_no} · ${one(t.type_name)} · ${one(username)}`.slice(0, 100);

export class TicketStore {
  constructor(pool) { this.pool = pool; }
  async init() { for (const sql of ticketSchema) await this.pool.query(sql); }

  async types(guildId) {
    const rows = (await this.pool.query('SELECT * FROM ledger_ticket_types WHERE guild_id=$1 ORDER BY created_at, name', [guildId])).rows;
    return rows.length ? rows : [DEFAULT_TYPE];
  }
  async type(guildId, key) { return (await this.types(guildId)).find(t => t.type_key === key) ?? null; }
  async addType({ guildId, name, emoji = null, description = null, pingRole = null, by }) {
    name = one(name);
    const key = typeKey(name);
    if (!key || name.length > 40) throw new UserError('Use a type name of 1–40 characters with at least one letter or number.');
    const count = (await this.pool.query('SELECT count(*)::integer AS n FROM ledger_ticket_types WHERE guild_id=$1', [guildId])).rows[0].n;
    const exists = (await this.pool.query('SELECT 1 FROM ledger_ticket_types WHERE guild_id=$1 AND type_key=$2', [guildId, key])).rows.length;
    if (!exists && count >= MAX_TYPES) throw new UserError(`A server can have at most ${MAX_TYPES} ticket types.`);
    await this.pool.query(`INSERT INTO ledger_ticket_types (guild_id,type_key,name,emoji,description,ping_role,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (guild_id,type_key) DO UPDATE SET name=EXCLUDED.name, emoji=EXCLUDED.emoji, description=EXCLUDED.description, ping_role=EXCLUDED.ping_role`,
    [guildId, key, name, one(emoji) || null, one(description).slice(0, 100) || null, pingRole, by]);
    return { key, updated: Boolean(exists) };
  }
  async removeType(guildId, key) {
    return ((await this.pool.query('DELETE FROM ledger_ticket_types WHERE guild_id=$1 AND type_key=$2', [guildId, key])).rowCount ?? 0) > 0;
  }

  async openCount(guildId, playerId) {
    return (await this.pool.query("SELECT count(*)::integer AS n FROM ledger_tickets WHERE guild_id=$1 AND player_id=$2 AND status IN ('open','resolving')", [guildId, playerId])).rows[0].n;
  }
  // Numbers count up per server. Retries if two tickets are opened at the same moment.
  async create({ guildId, type, playerId, subject, details }) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return (await this.pool.query(`INSERT INTO ledger_tickets (guild_id,ticket_no,type_key,type_name,player_id,subject,details)
          VALUES ($1,(SELECT COALESCE(MAX(ticket_no),0)+1 FROM ledger_tickets WHERE guild_id=$1),$2,$3,$4,$5,$6) RETURNING *`,
        [guildId, type.type_key, type.name, playerId, one(subject).slice(0, 100), String(details ?? '').trim().slice(0, 1500)])).rows[0];
      } catch (e) { if (e.code !== '23505' || attempt === 4) throw e; }
    }
  }
  async setThread(guildId, no, threadId) { await this.pool.query('UPDATE ledger_tickets SET thread_id=$3 WHERE guild_id=$1 AND ticket_no=$2', [guildId, no, threadId]); }
  async discard(guildId, no) { await this.pool.query('DELETE FROM ledger_tickets WHERE guild_id=$1 AND ticket_no=$2 AND thread_id IS NULL', [guildId, no]); }
  async get(guildId, no) { return (await this.pool.query('SELECT * FROM ledger_tickets WHERE guild_id=$1 AND ticket_no=$2', [guildId, no])).rows[0] ?? null; }
  async byThread(guildId, threadId) { return (await this.pool.query('SELECT * FROM ledger_tickets WHERE guild_id=$1 AND thread_id=$2', [guildId, threadId])).rows[0] ?? null; }
  async forPlayer(guildId, playerId) { return (await this.pool.query('SELECT * FROM ledger_tickets WHERE guild_id=$1 AND player_id=$2 ORDER BY ticket_no DESC LIMIT 15', [guildId, playerId])).rows; }
  async open(guildId) { return (await this.pool.query("SELECT * FROM ledger_tickets WHERE guild_id=$1 AND status IN ('open','resolving') ORDER BY ticket_no", [guildId])).rows; }
  // Claims the ticket for resolving so two clicks can't archive it twice.
  async claim(guildId, no) {
    return (await this.pool.query("UPDATE ledger_tickets SET status='resolving' WHERE guild_id=$1 AND ticket_no=$2 AND status='open' RETURNING *", [guildId, no])).rows[0] ?? null;
  }
  async release(guildId, no) { await this.pool.query("UPDATE ledger_tickets SET status='open' WHERE guild_id=$1 AND ticket_no=$2 AND status='resolving'", [guildId, no]); }
  async finish({ guildId, no, by, resolution, archiveUrl, status = 'resolved', now = new Date() }) {
    return (await this.pool.query(`UPDATE ledger_tickets SET status=$3, resolved_by=$4, resolution=$5, archive_url=$6, resolved_at=$7::timestamptz
      WHERE guild_id=$1 AND ticket_no=$2 RETURNING *`, [guildId, no, status, by, resolution || null, archiveUrl || null, new Date(now).toISOString()])).rows[0];
  }
  // The thread was deleted by hand: close the ticket without an archive.
  async closeByThread(threadId) {
    return (await this.pool.query("UPDATE ledger_tickets SET status='closed', resolution=COALESCE(resolution,'Thread deleted'), resolved_at=COALESCE(resolved_at,now()) WHERE thread_id=$1 AND status IN ('open','resolving') RETURNING *", [threadId])).rows[0] ?? null;
  }
}

// Ping role for a type: its own role, else the server's review ping role.
export const pingRoleFor = (type, settings) => type?.ping_role || settings.review_ping_role || null;
export const ticketsOn = settings => Boolean(settings.ticket_channel && settings.ticket_archive_channel);

// ---- Transcript ----
const stamp = d => new Date(d).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
export function transcriptText(ticket, messages, serverName) {
  const head = [`Ticket ${ticketLabel(ticket)}: ${ticket.subject}`, `Server: ${serverName}`, `Type: ${ticket.type_name}`, `Opened by: ${ticket.player_id}`, `Opened: ${stamp(ticket.opened_at)}`, '', `Details:`, ticket.details, '', '— Conversation —', ''];
  const lines = messages.map(m => {
    const who = m.member?.displayName ?? m.author?.globalName ?? m.author?.username ?? 'Unknown';
    const parts = [m.content?.trim(), ...(m.embeds ?? []).map(e => [e.title, e.description].filter(Boolean).join(': ')).filter(Boolean).map(t => `[card] ${t}`), ...[...(m.attachments?.values?.() ?? [])].map(a => `[attachment] ${a.url}`)].filter(Boolean);
    return `[${stamp(m.createdTimestamp ?? m.createdAt)}] ${who} (${m.author?.id ?? '?'})${m.author?.bot ? ' [bot]' : ''}: ${parts.join('\n    ') || '(no text)'}`;
  });
  return [...head, ...lines, ''].join('\n');
}
// Every message in the thread, oldest first (up to 5,000).
export async function fetchAll(thread) {
  const all = [];
  let before;
  for (let page = 0; page < 50; page++) {
    const batch = await thread.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    if (!batch.size) break;
    all.push(...batch.values());
    before = batch.lastKey();
    if (batch.size < 100) break;
  }
  return all.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
}

// ---- Cards and components ----
export function ticketCard(t, roleId) {
  const embed = card({ title: `🎫 Ticket ${ticketLabel(t)}: ${t.subject}`, description: `**${clean(t.type_name)}** • opened by <@${t.player_id}>`, tone: 'pending', fields: [
    { name: 'Details', value: t.details || '—' },
    { name: 'How this works', value: 'Only you and staff can see this thread, so talk here. When it\u2019s sorted, click **Resolve** (you or staff). A copy is saved for staff and the thread closes.' }], footer: `Ticket ${t.ticket_no}` });
  const row = new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`ticket:resolve:${t.ticket_no}`).setLabel('Resolve').setEmoji('✅').setStyle(ButtonStyle.Success));
  return { content: `<@${t.player_id}>${roleId ? ` <@&${roleId}>` : ''} — new ticket.`, embeds: [embed], components: [row], allowedMentions: { parse: [], users: [t.player_id], roles: roleId ? [roleId] : [] } };
}
export function openModal(type) {
  const subject = new TextInputBuilder().setCustomId('subject').setLabel('Subject').setStyle(TextInputStyle.Short).setMinLength(3).setMaxLength(100).setRequired(true);
  const details = new TextInputBuilder().setCustomId('details').setLabel('What do you need help with?').setStyle(TextInputStyle.Paragraph).setMinLength(5).setMaxLength(1500).setRequired(true);
  return new ModalBuilder().setCustomId(`ticket:open:${type.type_key}`).setTitle(`${type.name} ticket`.slice(0, 45)).addComponents(new ActionRowBuilder().addComponents(subject), new ActionRowBuilder().addComponents(details));
}
export function resolveModal(no) {
  const note = new TextInputBuilder().setCustomId('note').setLabel('Resolution note (optional)').setStyle(TextInputStyle.Paragraph).setMaxLength(500).setRequired(false);
  return new ModalBuilder().setCustomId(`ticket:resolved:${no}`).setTitle(`Resolve ticket #${no}`).addComponents(new ActionRowBuilder().addComponents(note));
}
// The panel players click to open a ticket: one button per type.
export function panelPayload(types, text) {
  const buttons = types.slice(0, MAX_TYPES).map(t => { const b = new ButtonBuilder().setCustomId(`ticket:new:${t.type_key}`).setLabel(t.name.slice(0, 80)).setStyle(ButtonStyle.Primary); if (t.emoji) b.setEmoji(t.emoji); return b; });
  const rows = [];
  for (let i = 0; i < buttons.length; i += 5) rows.push(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
  return { embeds: [card({ title: '🎫 Need staff?', description: text || 'Pick the kind of ticket below. The Ledger opens a private thread that only you and staff can see.', tone: 'info',
    fields: types.some(t => t.description) ? [{ name: 'Ticket types', value: fitLines(types.map(t => `${t.emoji ? `${t.emoji} ` : ''}**${clean(t.name)}**${t.description ? `: ${clean(t.description)}` : ''}`)) }] : [] })], components: rows, allowedMentions: { parse: [] } };
}

// ---- Commands ----
export const ticketCommand = {
  name: 'ticket', description: 'Open or manage a support ticket with staff', dm_permission: false,
  options: [
    { type: 1, name: 'open', description: 'Open a private ticket with staff', options: [{ type: 3, name: 'type', description: 'Kind of ticket', required: false, autocomplete: true, max_length: 40 }] },
    { type: 1, name: 'resolve', description: 'Resolve the ticket in this thread (the player who opened it, or staff)', options: [{ type: 3, name: 'note', description: 'Resolution note', required: false, max_length: 500 }] },
    { type: 1, name: 'add', description: 'Staff: add someone to the ticket in this thread', options: [{ type: 6, name: 'member', description: 'Member to add', required: true }] },
    { type: 1, name: 'list', description: 'Your tickets (staff: every open ticket)' }
  ]
};
export const ticketAdminCommand = {
  name: 'ledger-tickets', description: 'Admins: ticket types and the ticket panel', default_member_permissions: String(P.ManageGuild), dm_permission: false,
  options: [
    { type: 1, name: 'type-add', description: 'Add or update a ticket type', options: [
      { type: 3, name: 'name', description: 'e.g. Suggestion, Harassment report', required: true, max_length: 40 },
      { type: 8, name: 'ping_role', description: 'Role pinged for this type (default: the Review ping role)', required: false },
      { type: 3, name: 'emoji', description: 'One emoji for the panel button', required: false, max_length: 60 },
      { type: 3, name: 'description', description: 'Short description shown on the panel', required: false, max_length: 100 }] },
    { type: 1, name: 'type-remove', description: 'Remove a ticket type', options: [{ type: 3, name: 'name', description: 'Ticket type', required: true, autocomplete: true, max_length: 40 }] },
    { type: 1, name: 'types', description: 'List this server\u2019s ticket types' },
    { type: 1, name: 'panel', description: 'Post a ticket panel with a button for each type', options: [
      { type: 7, name: 'channel', description: 'Channel to post in', required: true, channel_types: [0, 5] },
      { type: 3, name: 'text', description: 'Panel text. Use \\n for a new line.', required: false, max_length: 1000 }] }
  ]
};

export async function ticketAutocomplete(interaction, store) {
  const typed = typeKey(interaction.options.getFocused() ?? '');
  return (await store.types(interaction.guildId)).filter(t => !typed || t.type_key.includes(typed)).slice(0, 25).map(t => ({ name: `${t.emoji ? `${t.emoji} ` : ''}${t.name}`.slice(0, 100), value: t.type_key }));
}
const canSetup = i => Boolean(i.memberPermissions?.has(P.Administrator) || i.memberPermissions?.has(P.ManageGuild));
async function isStaff(interaction, ledger, guildId) {
  const member = interaction.member?.roles?.cache ? interaction.member : await interaction.guild.members.fetch(interaction.user.id);
  return staffAllowed(member, await staffRoles(ledger, guildId));
}

// /ledger-tickets (admins). Returns a reply payload.
export async function handleTicketAdmin(interaction, store, guildId) {
  if (!canSetup(interaction)) throw new UserError('Only administrators or members with Manage Server can set up tickets.');
  const sub = interaction.options.getSubcommand();
  if (sub === 'types') {
    const custom = (await store.pool.query('SELECT 1 FROM ledger_ticket_types WHERE guild_id=$1 LIMIT 1', [guildId])).rows.length;
    const types = await store.types(guildId);
    return message(card({ title: '🎫 Ticket types', description: custom ? `${types.length} type${types.length === 1 ? '' : 's'}.` : 'No custom types yet, so players get **General help**. Add types with `/ledger-tickets type-add`.', tone: 'info',
      fields: [{ name: 'Types', value: fitLines(types.map(t => `${t.emoji ? `${t.emoji} ` : ''}**${clean(t.name)}** • pings ${t.ping_role ? `<@&${t.ping_role}>` : 'the Review ping role'}${t.description ? `\n${clean(t.description)}` : ''}`)) }] }));
  }
  if (sub === 'type-add') {
    const role = interaction.options.getRole('ping_role');
    if (role && (role.id === guildId || role.managed)) throw new UserError('Choose a normal role, not @everyone or a bot\u2019s role.');
    const emoji = interaction.options.getString('emoji');
    if (emoji && (one(emoji).length > 60 || !/\p{Extended_Pictographic}|<a?:\w{2,32}:\d{17,20}>/u.test(emoji))) throw new UserError('Use one emoji from Discord\u2019s emoji picker.');
    const r = await store.addType({ guildId, name: interaction.options.getString('name', true), emoji, description: interaction.options.getString('description'), pingRole: role?.id ?? null, by: interaction.user.id });
    return message(card({ title: r.updated ? '✅ Ticket type updated' : '✅ Ticket type added', description: `**${clean(interaction.options.getString('name', true))}** pings ${role ? `<@&${role.id}>` : 'the Review ping role'}.`, tone: 'success',
      fields: [{ name: 'Next', value: 'Players see it in `/ticket open`. If you have a ticket panel, post it again with `/ledger-tickets panel` so the new button shows.' }] }));
  }
  if (sub === 'type-remove') {
    const ok = await store.removeType(guildId, interaction.options.getString('name', true));
    return message(card({ title: ok ? '✅ Ticket type removed' : 'Type not found', description: ok ? 'Open tickets of that type stay open. Post your ticket panel again so the button goes away.' : 'Pick a type from the list.', tone: ok ? 'success' : 'neutral' }));
  }
  if (sub === 'panel') {
    const ch = await interaction.client.channels.fetch(interaction.options.getChannel('channel', true).id);
    const text = interaction.options.getString('text')?.replace(/\\n/g, '\n');
    const msg = await ch.send(panelPayload(await store.types(guildId), text)).catch(() => { throw new UserError(`The Ledger couldn\u2019t post in <#${ch.id}>. It needs View Channel, Send Messages and Embed Links there.`); });
    return message(card({ title: '✅ Ticket panel posted', description: `[Jump to the panel](https://discord.com/channels/${guildId}/${ch.id}/${msg.id}). Players click a button to open a ticket.`, tone: 'success' }));
  }
  throw new UserError('Unknown ticket setup command.');
}

// Opens the ticket after the player fills in the form. ctx: { store, settings, report }.
export async function openTicket(interaction, typeKeyValue, { store, settings, report }) {
  const guildId = interaction.guildId, playerId = interaction.user.id;
  if (!ticketsOn(settings)) throw new UserError('Tickets aren\u2019t set up in this server yet. Ask an administrator.');
  const type = await store.type(guildId, typeKeyValue);
  if (!type) throw new UserError('That ticket type no longer exists. Run `/ticket open` again.');
  const max = settingValue(settings, 'ticket_max_open');
  if (max && await store.openCount(guildId, playerId) >= max) throw new UserError(`You already have ${max} open ticket${max === 1 ? '' : 's'}. Check \`/ticket list\`, or resolve one first.`);
  let channel;
  try { channel = await interaction.client.channels.fetch(settings.ticket_channel); } catch { channel = null; }
  if (channel?.type !== ChannelType.GuildText) throw new UserError('The ticket channel isn\u2019t set up correctly. Ask an administrator to run `/ledger-setup check`.');
  const missing = missingReviewPermissions(channel, interaction.client.user);
  if (missing.length) throw new UserError(`The Ledger is missing ${missing.join(', ')} in the ticket channel. Ask an administrator to run \`/ledger-setup check\`.`);
  const ticket = await store.create({ guildId, type, playerId, subject: interaction.fields.getTextInputValue('subject'), details: interaction.fields.getTextInputValue('details') });
  let thread;
  try {
    thread = await channel.threads.create({ name: threadTitle(ticket, interaction.user.username), type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 10080, reason: `Ticket #${ticket.ticket_no}` });
    await store.setThread(guildId, ticket.ticket_no, thread.id);
  } catch (e) { await store.discard(guildId, ticket.ticket_no).catch(() => {}); throw e; }
  await thread.members.add(playerId).catch(() => console.error('A ticket opener could not be added to their ticket thread.'));
  const roleId = pingRoleFor(type, settings);
  await thread.send(ticketCard(ticket, roleId));
  const url = `https://discord.com/channels/${guildId}/${thread.id}`;
  await report?.(message(card({ title: `🎫 Ticket ${ticketLabel(ticket)} opened`, description: `<@${playerId}> • **${clean(type.name)}** • [open thread](${url})\n${clean(ticket.subject)}`, tone: 'pending' }))).catch(() => {});
  return message(card({ title: `🎫 Ticket ${ticketLabel(ticket)} opened`, description: `Staff have been notified. [Go to your ticket](${url}). Only you and staff can see it.`, tone: 'success' }));
}

// Who may resolve: the player who opened it, or staff.
export async function canResolve(interaction, ticket, ledger, guildId) {
  return ticket.player_id === interaction.user.id || await isStaff(interaction, ledger, guildId);
}

// Saves the transcript to the archive channel, then locks (or deletes) the thread.
export async function resolveTicket(interaction, ticket, note, { store, settings, report, serverName }) {
  const guildId = interaction.guildId, by = interaction.user.id;
  const claimed = await store.claim(guildId, ticket.ticket_no);
  if (!claimed) throw new UserError('This ticket is already resolved (or being resolved).');
  let thread = null, archiveUrl;
  try {
    thread = ticket.thread_id ? await interaction.client.channels.fetch(ticket.thread_id).catch(() => null) : null;
    const msgs = thread ? await fetchAll(thread) : [];
    const text = transcriptText(ticket, msgs, serverName) + `\n— Resolved ${stamp(new Date())} by ${by}${note ? `: ${note}` : ''} —\n`;
    const people = [...new Set(msgs.filter(m => !m.author?.bot).map(m => m.author.id))];
    const embed = card({ title: `🗄️ Ticket ${ticketLabel(ticket)}: ${ticket.subject}`, description: `**${clean(ticket.type_name)}** • opened by <@${ticket.player_id}> • resolved by <@${by}>`, tone: 'neutral', fields: [
      { name: 'Details', value: ticket.details || '—' }, ...(note ? [{ name: 'Resolution', value: note }] : []),
      { name: 'Opened', value: `<t:${Math.floor(new Date(ticket.opened_at).getTime() / 1000)}:f>`, inline: true }, { name: 'Messages', value: String(msgs.length), inline: true },
      { name: 'People', value: people.map(id => `<@${id}>`).join(', ') || '—', inline: true }], footer: `Ticket ${ticket.ticket_no}` });
    const files = [{ attachment: Buffer.from(text, 'utf8'), name: `ticket-${ticket.ticket_no}.txt` }];
    const archive = await interaction.client.channels.fetch(settings.ticket_archive_channel).catch(() => null);
    if (!archive) throw new UserError('The ticket archive channel isn\u2019t set up correctly, so nothing was archived. Ask an administrator to run `/ledger-setup check`.');
    if (archive.type === ChannelType.GuildForum) {
      const post = await archive.threads.create({ name: `#${ticket.ticket_no} · ${one(ticket.type_name)} · ${one(ticket.subject)}`.slice(0, 100), message: { embeds: [embed], files, allowedMentions: { parse: [] } } });
      archiveUrl = `https://discord.com/channels/${guildId}/${post.id}`;
    } else {
      const m = await archive.send({ embeds: [embed], files, allowedMentions: { parse: [] } });
      archiveUrl = `https://discord.com/channels/${guildId}/${archive.id}/${m.id}`;
    }
    await store.finish({ guildId, no: ticket.ticket_no, by, resolution: note, archiveUrl });
  } catch (e) { await store.release(guildId, ticket.ticket_no).catch(() => {}); if (e instanceof UserError) throw e; throw new UserError('The transcript couldn\u2019t be saved to the archive channel, so the ticket is still open. Ask an administrator to run `/ledger-setup check`.'); }
  const closing = message(card({ title: `✅ Ticket ${ticketLabel(ticket)} resolved`, description: `Resolved by <@${by}>.${note ? `\n**Note:** ${clean(note)}` : ''}\nThis thread is now closed. Staff keep a copy.`, tone: 'success' }));
  if (thread) {
    if (settingValue(settings, 'ticket_cleanup') === 'delete') await thread.delete(`Ticket #${ticket.ticket_no} resolved and archived`).catch(() => console.error('A resolved ticket thread could not be deleted.'));
    else { await thread.send(closing).catch(() => {}); await thread.setLocked(true).catch(() => {}); await thread.setArchived(true).catch(() => {}); }
  }
  if (by !== ticket.player_id) await interaction.client.users.fetch(ticket.player_id).then(u => u.send(message(card({ title: `✅ Your ticket ${ticketLabel(ticket)} was resolved`, description: `**${clean(ticket.subject)}** in **${clean(serverName)}**${note ? `\n**Note from staff:** ${clean(note)}` : ''}\nNeed more help? Open a new ticket with \`/ticket open\`.`, tone: 'success' })))).catch(() => {});
  await report?.(message(card({ title: `🗄️ Ticket ${ticketLabel(ticket)} resolved`, description: `<@${ticket.player_id}> • resolved by <@${by}> • [archived copy](${archiveUrl})`, tone: 'neutral' }))).catch(() => {});
  return message(card({ title: `✅ Ticket ${ticketLabel(ticket)} resolved`, description: `The transcript is saved for staff${settingValue(settings, 'ticket_cleanup') === 'delete' ? ' and the thread was deleted' : ' and the thread is locked'}.`, tone: 'success' }));
}

// Everything except opening (which shows a form) and the Resolve button.
// ctx: { store, settings, report, serverName }.
export async function handleTicket(interaction, ledger, guildId, ctx) {
  const { store } = ctx, sub = interaction.options.getSubcommand();
  if (sub === 'list') {
    const staff = await isStaff(interaction, ledger, guildId);
    const rows = staff ? await store.open(guildId) : await store.forPlayer(guildId, interaction.user.id);
    const link = t => t.status === 'open' || t.status === 'resolving' ? (t.thread_id ? `[open thread](https://discord.com/channels/${guildId}/${t.thread_id})` : 'no thread') : t.status === 'resolved' ? 'resolved' : 'closed';
    return message(card({ title: staff ? '🎫 Open tickets' : '🎫 Your tickets', description: rows.length ? `${rows.length} ticket${rows.length === 1 ? '' : 's'}.` : staff ? 'No open tickets. 🎉' : 'You haven\u2019t opened any tickets. Use `/ticket open`.', tone: 'info',
      fields: rows.slice(0, 20).map(t => ({ name: `${ticketLabel(t)} • ${clean(t.type_name)}`.slice(0, 200), value: `${clean(t.subject)}${staff ? ` • <@${t.player_id}>` : ''}\n${link(t)} • opened <t:${Math.floor(new Date(t.opened_at).getTime() / 1000)}:R>` })) }));
  }
  const ticket = await store.byThread(guildId, interaction.channelId);
  if (!ticket) throw new UserError('Run this inside a ticket thread.');
  if (sub === 'add') {
    if (!await isStaff(interaction, ledger, guildId)) throw new UserError('Only staff can add people to a ticket.');
    const user = interaction.options.getUser('member', true);
    if (user.bot) throw new UserError('Choose a person, not a bot.');
    await interaction.channel.members.add(user.id);
    return message(card({ title: '✅ Added to the ticket', description: `<@${user.id}> can now see this ticket.`, tone: 'success' }));
  }
  if (sub === 'resolve') {
    if (!await canResolve(interaction, ticket, ledger, guildId)) throw new UserError('Only the player who opened this ticket or staff can resolve it.');
    return resolveTicket(interaction, ticket, interaction.options.getString('note')?.trim() ?? '', ctx);
  }
  throw new UserError('Unknown ticket command.');
}
