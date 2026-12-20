// Live AP settings.
// The server's mode (off/live) comes from its settings; in live mode every in-character
// channel earns AP.
// Channels come from the server's settings (multi-server Step 2b):
//   log_channel       staff-only channel for AP award / held-message cards
//   ap_excluded       channels, forums or categories that never earn AP (OOC, setup, rules, staff)
//   hunting_channel, mining_channel   lists of gathering channels or categories (1 AP/day total)
export function liveConfig(settings={}, mode='live') {
  const one=v=>/^\d{17,20}$/.test(v??'')?v:null;
  // Accepts a list or an old single-channel value.
  const many=v=>new Set([v??[]].flat().filter(id=>one(id)));
  return {live:mode==='live',excluded:new Set(settings.ap_excluded??[]),log:one(settings.log_channel),hunting:many(settings.hunting_channel),mining:many(settings.mining_channel)};
}
// A message's channel, its parent (forum or text channel for threads, or the
// category) and the grandparent (category of a thread's forum).
export function channelChain(message) {
  const ch=message.channel;
  return [message.channelId,ch?.parentId,ch?.parent?.parentId].filter(Boolean);
}
export function earnsWritingAP(message,cfg,guildId) {
  if(message.guildId!==guildId) return false;
  const chain=channelChain(message);
  if(chain.some(id=>cfg.excluded.has(id))) return false;
  // Gathering channels earn gathering AP only; Tupper posts there still count as writing.
  return true;
}
// A hunting or mining channel, a thread in one, or any channel in a listed category.
export function gatheringKind(message,cfg) {
  const chain=channelChain(message);
  if(chain.some(id=>cfg.hunting.has(id))) return 'hunting';
  if(chain.some(id=>cfg.mining.has(id))) return 'mining';
  return null;
}
// Commands that use a daily gathering attempt (pinned rules): !mine, and
// !hunt end which concludes a hunt and claims its rewards.
export function gatheringCommand(content,kind) {
  const c=String(content??'').trim().toLowerCase().replace(/\s+/g,' ');
  if(kind==='mining') return c==='!mine'||c.startsWith('!mine ');
  if(kind==='hunting') return c==='!hunt end';
  return false;
}
// Avrae reports alias failures in plain text like "Error evaluating expression: ...".
export const avraeError=message=>/^(error|an error occurred|❌)/i.test(String(message.content??'').trim())||/error evaluating/i.test(String(message.content??''));
