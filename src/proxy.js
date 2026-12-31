import { createHash } from 'node:crypto';
// One short fingerprint per word, so a failed match can be compared with nearby messages.
const wordPrints = text => text.split(/\s+/).filter(Boolean).map(w => digest(w).slice(0, 12));
const digest = text => createHash('sha256').update(text.trim()).digest('hex');
// The words of a typed message with the player's registered brackets taken out, so a message that
// Tupperbox splits (several brackets, or too long for one post) can be compared with its pieces.
// A prefix counts at the start of a line. A suffix counts at the end of a line that its prefix opened.
export function withoutBrackets(text, brackets = []) {
  let open = brackets.filter(b => !b.prefix && b.suffix);
  return text.split('\n').map(line => {
    const longest = Math.max(0, ...brackets.filter(b => b.prefix && line.startsWith(b.prefix)).map(b => b.prefix.length));
    if (longest) { open = brackets.filter(b => b.prefix.length === longest && line.startsWith(b.prefix)); line = line.slice(longest); }
    const end = line.trimEnd();
    const suffix = open.map(b => b.suffix).filter(s => s && end.endsWith(s.trimEnd())).sort((a, b) => b.length - a.length)[0];
    return suffix ? end.slice(0, -suffix.trimEnd().length || undefined) : line;
  }).join('\n');
}
// Tupperbox shows replies as a quote block above the post; the original has none.
export const stripReplyQuote = text => text.replace(/^(?:[ \t]*>[^\n]*(?:\n|$))+/, '');
// Correlation evidence, not a Tupperbox-signed ownership attestation.
// Store hashes, lengths and IDs only, never roleplay text. Everything expires after 2 minutes.
export class ProxyTracker {
  constructor(brackets = [], windowMs = 15000) {
    this.brackets = brackets;
    this.windowMs = windowMs;
    this.originals = new Map();
    this.proxies = new Map();
  }
  original({ id, playerId, channelId, content, time }) {
    if (this.originals.has(id)) return;
    const hashes = new Set([digest(content)]); // Autoproxy leaves content unchanged.
    for (const b of this.brackets.filter(b => b.playerId === playerId)) {
      if (content.startsWith(b.prefix) && (!b.suffix || content.endsWith(b.suffix))) {
        hashes.add(digest(content.slice(b.prefix.length, b.suffix ? -b.suffix.length : undefined)));
      }
    }
    this.originals.set(id, { id, playerId, channelId, time, hashes, deleted: false, claimed: false, length: content.trim().length, prints: wordPrints(content), pieces: wordPrints(withoutBrackets(content, this.brackets.filter(b => b.playerId === playerId))), registered: null, bracketFits: false });
  }
  deleted(id) { const original = this.originals.get(id); if (original) original.deleted = true; }
  addBrackets(id, content, brackets) {
    const original = this.originals.get(id);
    if (!original) return;
    original.registered = brackets.map(b => ({ prefix: b.prefix, suffix: b.suffix }));
    original.pieces = wordPrints(withoutBrackets(content, brackets));
    for (const b of brackets) {
      if (content.startsWith(b.prefix) && (!b.suffix || content.endsWith(b.suffix))) {
        original.bracketFits = true;
        original.hashes.add(digest(content.slice(b.prefix.length, b.suffix ? -b.suffix.length : undefined)));
      }
    }
  }
  proxy({ id, channelId, content, time, trusted }) {
    if (!this.proxies.has(id)) this.proxies.set(id, { id, channelId, hashes: [digest(content), digest(stripReplyQuote(content))], time, trusted, resolved: false, length: stripReplyQuote(content).trim().length, prints: wordPrints(stripReplyQuote(content)), rawPrints: wordPrints(content), piece: null, held: false });
  }
  whole(p) { return [...this.originals.values()].filter(o => o.channelId === p.channelId && o.time <= p.time && p.time - o.time <= this.windowMs && p.hashes.some(h => o.hashes.has(h))); }
  // The Tupper posts that make up `o`, in posting order: every word of the typed message (minus
  // brackets) used once, with nothing missing. done: false means more posts would be needed.
  split(o) {
    const posts = [...this.proxies.values()].filter(p => p.trusted && !p.held && !p.piece && p.channelId === o.channelId && p.time >= o.time && p.time - o.time <= this.windowMs && !this.whole(p).length)
      .sort((a, b) => a.time - b.time || (a.id.length - b.id.length) || (a.id < b.id ? -1 : 1));
    const parts = [];
    let at = 0;
    for (const p of posts) {
      const run = [p.prints, p.rawPrints].find(r => r.length && at + r.length <= o.pieces.length && r.every((w, i) => w === o.pieces[at + i]));
      if (run) { parts.push(p); at += run.length; }
    }
    return { parts, done: parts.length > 1 && at === o.pieces.length };
  }
  // One typed message can become several posts. All of them are matched together or not at all.
  matchSplit(p) {
    const found = [...this.originals.values()].filter(o => !o.claimed && o.channelId === p.channelId && o.time <= p.time && p.time - o.time <= this.windowMs)
      .map(o => ({ o, ...this.split(o) })).filter(x => x.parts.includes(p));
    const done = found.filter(x => x.done);
    if (!done.length) return found.length ? { status: 'waiting' } : null;
    if (done.length > 1) return { status: 'ambiguous', suspects: [...new Set(done.map(x => x.o.playerId))] };
    const [{ o, parts }] = done;
    if (!o.deleted) return { status: 'waiting', suspects: [o.playerId], undeleted: true };
    o.claimed = true;
    // Each piece gets its own ID, so each is saved (and credited) exactly once.
    parts.forEach((part, i) => { part.piece = { status: 'matched', playerId: o.playerId, originalId: i ? `${o.id}#${i + 1}` : o.id, proxyId: part.id }; });
    return p.piece;
  }
  // wait: true returns 'waiting' (and can be asked again) while more pieces of a split message may still arrive.
  resolve(id, { wait = false } = {}) {
    const p = this.proxies.get(id);
    if (!p || p.resolved) return { status: 'duplicate' };
    const split = p.trusted ? p.piece ?? (this.whole(p).length ? null : this.matchSplit(p)) : null;
    if (split?.status === 'waiting' && wait) return { status: 'waiting' };
    p.resolved = true;
    if (split?.status === 'matched') return split;
    p.held = true; // From here on it's matched whole or held for staff, never used as a piece.
    if (split?.status === 'ambiguous') return split;
    if (split?.undeleted) return { status: 'deletion-missing', suspects: split.suspects };
    if (!p.trusted) return { status: 'untrusted-webhook' };
    const candidates = this.whole(p);
    if (candidates.length !== 1) return candidates.length ? { status: 'ambiguous', suspects: [...new Set(candidates.map(o => o.playerId))] } : { status: 'original-missing', ...this.explain(p) };
    const o = candidates[0];
    if (!o.deleted) return { status: 'deletion-missing', suspects: [o.playerId] };
    if (o.claimed) return { status: 'already-matched', suspects: [o.playerId] };
    o.claimed = true;
    return { status: 'matched', playerId: o.playerId, originalId: o.id, proxyId: p.id };
  }
  // Why no typed message matched. This is a lead for staff only: a suspect is never credited.
  explain(p) {
    const nearby = [...this.originals.values()].filter(o => o.channelId === p.channelId && o.time <= p.time);
    if (!nearby.length) return { why: 'nothing-seen', seen: 0 };
    const about = (why, o) => ({ why, seen: nearby.length, suspects: [o.playerId], original: { id: o.id, seconds: (p.time - o.time) / 1000, deleted: o.deleted, length: o.length, registered: o.registered }, postLength: p.length });
    const exact = nearby.filter(o => p.hashes.some(h => o.hashes.has(h))).sort((a, b) => b.time - a.time)[0];
    if (exact) return about('too-slow', exact);
    const overlap = o => {
      const left = new Map();
      for (const w of o.prints) left.set(w, (left.get(w) ?? 0) + 1);
      let shared = 0;
      for (const w of p.prints) if (left.get(w) > 0) { shared++; left.set(w, left.get(w) - 1); }
      return p.prints.length ? shared / p.prints.length : 0;
    };
    // A short post shares common words with anything, so it also needs a deleted, similar-length original.
    const best = nearby.map(o => ({ o, score: overlap(o) }))
      .filter(({ o, score }) => p.prints.length >= 8 ? score >= 0.6 : o.deleted && !o.claimed && score >= 0.5 && Math.abs(o.length - p.length) <= 64)
      .sort((a, b) => b.score - a.score || b.o.deleted - a.o.deleted || b.o.time - a.o.time)[0]?.o;
    if (!best) return { why: 'no-similar', seen: nearby.length };
    // Registered brackets are at most 32 characters each side, so a bigger gap means only part was posted.
    if (best.length - p.length > 64) return about('partial', best);
    if (best.registered === null) return about('lookup-failed', best);
    if (!best.bracketFits && best.length > p.length) return about('bracket-unregistered', best);
    return about('text-changed', best);
  }
  expire(now) {
    for (const [id, o] of this.originals) if (now - o.time > 120000) this.originals.delete(id);
    for (const [id, p] of this.proxies) if (now - p.time > 120000) this.proxies.delete(id);
  }
}

// Slash-command replies from other apps are webhook messages owned by that
// application, not Tupper posts.
export const isAppReply = message => Boolean(message.webhookId && (message.interactionMetadata || message.interaction || (message.applicationId && message.webhookId === message.applicationId)));
