import { createHash } from 'node:crypto';
// One short fingerprint per word, so a failed match can be compared with nearby messages.
const wordPrints = text => text.split(/\s+/).filter(Boolean).map(w => digest(w).slice(0, 12));
const digest = text => createHash('sha256').update(text.trim()).digest('hex');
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
    this.originals.set(id, { id, playerId, channelId, time, hashes, deleted: false, claimed: false, length: content.trim().length, prints: wordPrints(content), registered: null, bracketFits: false });
  }
  deleted(id) { const original = this.originals.get(id); if (original) original.deleted = true; }
  addBrackets(id, content, brackets) {
    const original = this.originals.get(id);
    if (!original) return;
    original.registered = brackets.map(b => ({ prefix: b.prefix, suffix: b.suffix }));
    for (const b of brackets) {
      if (content.startsWith(b.prefix) && (!b.suffix || content.endsWith(b.suffix))) {
        original.bracketFits = true;
        original.hashes.add(digest(content.slice(b.prefix.length, b.suffix ? -b.suffix.length : undefined)));
      }
    }
  }
  proxy({ id, channelId, content, time, trusted }) {
    if (!this.proxies.has(id)) this.proxies.set(id, { id, channelId, hashes: [digest(content), digest(stripReplyQuote(content))], time, trusted, resolved: false, length: stripReplyQuote(content).trim().length, prints: wordPrints(stripReplyQuote(content)) });
  }
  resolve(id) {
    const p = this.proxies.get(id);
    if (!p || p.resolved) return { status: 'duplicate' };
    p.resolved = true;
    if (!p.trusted) return { status: 'untrusted-webhook' };
    const candidates = [...this.originals.values()].filter(o => o.channelId === p.channelId && o.time <= p.time && p.time - o.time <= this.windowMs && p.hashes.some(h => o.hashes.has(h)));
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
