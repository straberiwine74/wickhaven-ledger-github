// After staff approve a new character, the player gets a DM with their next
// steps: post in the character directory (using the pinned template), import
// into Avrae, register Tupper brackets, and go adventure. If their DMs are
// closed, the same steps are posted in their private review thread instead.
// Every channel, role and name comes from the server's settings, so each server
// gets its own text. Steps for settings that aren't set are left out or kept generic.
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
    lfgId: settings.lfg_channel,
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
  const payload = approvalWelcome(name, guildId, threadId, await welcomeOptions(client, guildId, settings));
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
