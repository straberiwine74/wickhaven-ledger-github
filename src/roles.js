// Applicant → Adventurer promotion when staff approve a character.
// Role IDs come from the server's settings (applicant_role / adventurer_role);
// either can be blank, and the swap is skipped when both are. The Ledger needs
// Manage Roles, and its own role must sit above both roles in Server Settings → Roles.

// Runs after an approval is saved. Never throws: the approval stays saved even
// if the role swap or the thread message fails.
export async function promoteApplicant({ client, pool, guildId, playerId, nameKey, roles = {} }) {
  const ok = id => /^\d{17,20}$/.test(id ?? '');
  const applicant = ok(roles.applicant) ? roles.applicant : null, adventurer = ok(roles.adventurer) ? roles.adventurer : null;
  if (!applicant && !adventurer) return 'skipped';
  let thread = null;
  try {
    const post = (await pool.query('SELECT thread_id FROM ledger_test_review_posts WHERE guild_id=$1 AND player_id=$2 AND name_key=$3', [guildId, playerId, nameKey])).rows[0];
    if (post) thread = await client.channels.fetch(post.thread_id).catch(() => null);
  } catch {}
  // Role names come from Discord, so messages match each server's own roles.
  const names = async () => {
    const name = async id => id ? (await guild?.roles?.fetch(id).catch(() => null))?.name ?? 'the approval role' : null;
    return { adventurer: await name(adventurer), applicant: await name(applicant) };
  };
  const todo = n => [n.adventurer && `add **${n.adventurer}**`, n.applicant && `remove **${n.applicant}**`].filter(Boolean).join(' and ');
  const say = content => thread?.send({ content, allowedMentions: { parse: [], users: [playerId] } }).catch(() => console.error('Promotion note could not be posted in the review thread.'));
  let member, guild;
  try {
    guild = await client.guilds.fetch(guildId);
    member = await guild.members.fetch(playerId);
  } catch (e) {
    if (e?.code === 10007 || e?.code === 10013) { console.log(`Promotion skipped: player ${playerId} is no longer in the server.`); return 'left'; }
    console.error(`Promotion failed: could not fetch player ${playerId} (Discord ${e?.code ?? 'unknown'} ${e?.message ?? ''}).`);
    await say(`⚠️ Approved, but the Ledger couldn't look up <@${playerId}> to change roles. Staff: please ${todo(await names())} by hand.`);
    return 'failed';
  }
  try {
    if (adventurer && !member.roles.cache.has(adventurer)) await member.roles.add(adventurer, 'Character approved');
    if (applicant && member.roles.cache.has(applicant)) await member.roles.remove(applicant, 'Character approved');
  } catch (e) {
    const n = await names();
    console.error(`Promotion failed for ${playerId}: Discord ${e?.code ?? 'unknown'} ${e?.message ?? ''}. Check Manage Roles and that the Ledger's role is above the approval roles.`);
    await say(`⚠️ Approved, but the Ledger couldn't change <@${playerId}>'s roles (${e?.code === 50013 ? `missing Manage Roles, or the Ledger’s role is below ${[n.adventurer, n.applicant].filter(Boolean).join('/')}` : `Discord ${e?.code ?? 'error'}`}). Staff: please ${todo(n)} by hand.`);
    return 'failed';
  }
  const n = await names();
  await say(n.adventurer ? `✅ Approved! <@${playerId}> now has the ${n.adventurer} role. The realm is open to you.` : `✅ Approved! Welcome, <@${playerId}>. The realm is open to you.`);
  return 'promoted';
}
