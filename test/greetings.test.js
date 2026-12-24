import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { GuildConfigStore } from '../src/guild-settings.js';
import { saveGreetingForm, setupCheck } from '../src/setup.js';
import { greeting, sendGreeting, greetingForm, memberEventsAllowed, hasMemberIntent } from '../src/greetings.js';
import { linkChannels } from '../src/approval-welcome.js';

const G = '1566203164464513104', HALL = '1566205495742570686', RULES = '1566205495742570687', FORUM = '1566463751274758184', ADMIN = '1111111111111111111';
const ALL = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ManageWebhooks];
const perms = bits => ({ has: b => bits.includes(b) });
const chan = (id, name, type = 0, bits = ALL) => [id, { id, name, type, permissionsFor: () => perms(bits) }];
const guild = (bits = ALL) => ({ id: G, name: 'Moonfall', rulesChannelId: RULES, iconURL: () => 'https://cdn/icon.png', channels: { cache: new Map([chan(HALL, '👋》great-hall', 0, bits), chan(RULES, '📜》rules'), chan(FORUM, 'directory', 15)]) }, roles: { cache: new Map() }, members: { me: { permissions: perms(ALL) } } });
const member = (o = {}) => ({ id: '99', displayName: 'Arthur', user: { id: '99', username: 'arthur_d', bot: false }, displayAvatarURL: () => 'https://cdn/arthur.png', ...o });
async function setup() {
  const db = new PGlite();
  const store = new GuildConfigStore({ query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) });
  await store.init();
  return store;
}

test('standard welcome: a card with the member\u2019s name, picture and this server\u2019s channels', () => {
  const p = greeting('welcome', { member: member(), guild: guild(), settings: { directory_forum: FORUM } }), e = p.embeds[0];
  assert.equal(e.title, 'Hey Arthur, welcome to Moonfall!');
  assert.deepEqual(e.thumbnail, { url: 'https://cdn/arthur.png' });
  assert.ok(e.description.includes(`<#${RULES}>`) && e.description.includes(`<#${FORUM}>`) && !e.description.includes('undefined'));
  assert.deepEqual(p.allowedMentions, { parse: [] });
  assert.ok(!greeting('welcome', { member: member(), guild: { name: 'X' }, settings: {} }).embeds[0].description.includes('<#'));
});
test('standard goodbye: a plain message; underscores in names survive', () => {
  const p = greeting('goodbye', { member: member(), guild: guild() });
  assert.equal(p.embeds, undefined);
  assert.match(p.content, /^\*\*arthur\\_d\*\* has left the server\./);
});
test('custom wording fills in, and names can\u2019t add mentions, links, formatting or placeholders', () => {
  const settings = { display_name: 'Wickhaven', welcome_message: { title: '{player} / {NAME}', body: '{player} {username} {server} {other}', image: 'none' }, goodbye_message: { body: '{name}' } };
  const e = greeting('welcome', { member: member(), guild: guild(), settings }).embeds[0];
  assert.equal(e.title, 'Arthur / Arthur'); assert.equal(e.description, '<@99> arthur\\_d Wickhaven {other}'); assert.equal(e.thumbnail, undefined);
  const bad = greeting('goodbye', { member: member({ displayName: '{server} <@&5> [free](https://x.y) **hi**' }), guild: guild(), settings }).content;
  assert.ok(bad.startsWith('{server} \\<@') && !bad.includes('https://') && !bad.includes('**hi**') && !/(^|[^\\])\[free/.test(bad), bad);
});
test('pictures: member, server, none or a link', () => {
  const pic = image => greeting('welcome', { member: member(), guild: guild(), settings: { welcome_message: { title: 't', body: 'b', image } } }).embeds[0].thumbnail?.url;
  assert.deepEqual(['member', 'server', 'none', 'https://a.b/c.png'].map(pic), ['https://cdn/arthur.png', 'https://cdn/icon.png', undefined, 'https://a.b/c.png']);
});
test('someone who left and isn\u2019t cached still gets a goodbye; bots and servers with no channel get nothing', async () => {
  const sent = [], send = async (...a) => sent.push(a);
  const settings = { welcome_channel: HALL, goodbye_channel: HALL };
  assert.equal(await sendGreeting('goodbye', { member: { id: '99', partial: true, user: { id: '99', username: 'gone' } }, guild: guild(), settings, send }), true);
  assert.equal(sent[0][0], HALL); assert.match(sent[0][1].content, /\*\*gone\*\*/);
  assert.equal(await sendGreeting('welcome', { member: member({ user: { id: '1', username: 'b', bot: true } }), guild: guild(), settings, send }), false);
  assert.equal(await sendGreeting('welcome', { member: member(), guild: guild(), settings: {}, send }), false);
  assert.equal(sent.length, 1);
});
test('the forms open with the current wording and fit Discord\u2019s limits', () => {
  for (const kind of ['welcome', 'goodbye']) for (const settings of [{}, { welcome_message: { title: 'T', body: `Go to <#${RULES}>${'x'.repeat(3970)}`, image: 'server' }, goodbye_message: { body: `Bye <#${RULES}>` } }]) {
    const f = greetingForm(kind, guild(), settings);
    assert.ok(f.title.length <= 45 && f.custom_id.length <= 100 && f.components.length <= 5);
    assert.equal(f.custom_id, `adm:gsaved:${kind}`);
    for (const { components: [c] } of f.components) assert.ok(c.label.length <= 45 && (c.placeholder ?? '').length <= 100 && c.value.length <= c.max_length && c.max_length <= 4000, c.custom_id);
    assert.ok(f.components.at(kind === 'welcome' ? 1 : 0).components[0].value.includes('rules') || (kind === 'goodbye' && !settings.goodbye_message));
  }
});
test('saving from the form links channels, keeps history and points out problems', async () => {
  const store = await setup(), rebuilt = [], g = guild(), ctx = { store, guildId: G, guild: g, userId: ADMIN, memberEvents: true, onChange: async id => rebuilt.push(id) };
  const values = { title: 'Hail {name}', body: 'See #rules\r\nand #nowhere {rank}', image: ' Server ' }, fields = v => ({ getTextInputValue: k => v[k] ?? '' }), me = member({ displayName: 'Sherbear' });
  await store.set(G, 'welcome_channel', HALL, ADMIN);
  let r = await saveGreetingForm(ctx, 'welcome', fields(values), me);
  assert.deepEqual((await store.get(G)).settings, { welcome_channel: HALL, welcome_message: { title: 'Hail {name}', body: `See <#${RULES}>\nand #nowhere {rank}`, image: 'server' } });
  assert.equal(r[1].title, 'Hail Sherbear'); assert.match(JSON.stringify(r), /#nowhere/); assert.match(JSON.stringify(r), /\{rank\}/); assert.match(JSON.stringify(r), /once the Ledger is live/);
  await assert.rejects(saveGreetingForm(ctx, 'welcome', fields({ ...values, image: 'cat.png' }), me), /picture must be/);
  await assert.rejects(saveGreetingForm(ctx, 'goodbye', fields({ body: ' ' }), me), /can’t be blank/);
  r = await saveGreetingForm(ctx, 'goodbye', fields({ body: 'Farewell {username}' }), me);
  assert.match(JSON.stringify(r), /It’s \*\*off\*\*/); assert.match(r[1].description, /Farewell arthur/);
  assert.deepEqual(rebuilt, [G, G]); assert.equal((await store.history(G)).length, 3);
  const c = await store.get(G);
  assert.match(JSON.stringify(setupCheck(c, g, g.members.me, { memberEvents: false })), /Server Members Intent/); assert.ok(!JSON.stringify(setupCheck(c, g, g.members.me)).includes('Server Members Intent'));
});
test('the intent is only used when Discord says it\u2019s on, and a failed check never stops the bot', async () => {
  assert.equal(hasMemberIntent({ flags: 1 << 15 }), true); assert.equal(hasMemberIntent({ flags: 1 << 14 }), true); assert.equal(hasMemberIntent({ flags: 1 << 19 }), false);
  assert.equal(hasMemberIntent({}), false);
  let calls = 0;
  assert.equal(await memberEventsAllowed(async () => { if (++calls < 3) throw new Error('blip'); return { flags: 1 << 15 }; }, { wait: 0 }), true);
  assert.equal(await memberEventsAllowed(async () => { throw new Error('down'); }, { wait: 0 }), false);
});
test('#names find channels with an emoji in front, unless two could match', () => {
  const g = { channels: { cache: new Map([chan('1', '📜》rules'), chan('2', '🧭》help'), chan('3', '🎲》help'), chan('4', '✨》lore'), chan('5', 'lore')]) } };
  assert.equal(linkChannels('#rules #help #lore #✨》lore', g), '<#1> #help <#5> <#4>');
});
