import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { GuildConfigStore } from '../src/guild-settings.js';
import { setupCommand, handleSetup, saveGreetingForm, setupCheck, setupView } from '../src/setup-command.js';
import { greeting, sendGreeting, greetingForm, parseGreetingForm, defaultGreeting, memberEventsAllowed, hasMemberIntent } from '../src/greetings.js';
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
const base = (admin = true, g = guild()) => ({ guildId: G, guild: g, user: { id: ADMIN }, member: member({ displayName: 'Sherbear' }), memberPermissions: perms(admin ? [P.ManageGuild] : []) });
const ix = (sub, action, channel = null, admin = true, g = guild()) => ({ ...base(admin, g), options: { getSubcommand: () => sub, getString: k => k === 'action' ? action : null, getChannel: () => channel } });
const form = (values, admin = true) => ({ ...base(admin), fields: { getTextInputValue: k => values[k] ?? '' } });
const text = p => JSON.stringify(p.embeds);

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
    const f = greetingForm(kind, guild(), settings, HALL);
    assert.ok(f.title.length <= 45 && f.custom_id.length <= 100 && f.components.length <= 5);
    assert.deepEqual(parseGreetingForm(f.custom_id), { kind, channelId: HALL });
    for (const { components: [c] } of f.components) assert.ok(c.label.length <= 45 && (c.placeholder ?? '').length <= 100 && c.value.length <= c.max_length && c.max_length <= 4000, c.custom_id);
    assert.ok(f.components.at(kind === 'welcome' ? 1 : 0).components[0].value.includes('rules') || (kind === 'goodbye' && !settings.goodbye_message));
  }
  assert.deepEqual(parseGreetingForm('setup:greeting:welcome'), { kind: 'welcome', channelId: null });
  for (const id of ['setup:approval-dm', 'setup:greeting:constructor', undefined]) assert.equal(parseGreetingForm(id), null);
});
test('saving from the form: admins only, links channels, keeps history, and can set the channel too', async () => {
  const store = await setup(), rebuilt = [], opts = { store, onChange: async g => rebuilt.push(g) };
  const values = { title: 'Hail {name}', body: 'See #rules\r\nand #nowhere {rank}', image: ' Server ' };
  await assert.rejects(saveGreetingForm(form(values, false), { kind: 'welcome' }, opts), /Only administrators/);
  let r = await saveGreetingForm(form(values), { kind: 'welcome', channelId: HALL }, opts);
  let s = (await store.get(G)).settings;
  assert.deepEqual(s, { welcome_channel: HALL, welcome_message: { title: 'Hail {name}', body: `See <#${RULES}>\nand #nowhere {rank}`, image: 'server' } });
  assert.equal(r.embeds[1].title, 'Hail Sherbear'); assert.match(text(r), /#nowhere/); assert.match(text(r), /\{rank\}/); assert.match(text(r), /once the Ledger is live/);
  await assert.rejects(saveGreetingForm(form({ ...values, image: 'cat.png' }), { kind: 'welcome' }, opts), /picture must be/);
  await assert.rejects(saveGreetingForm(form({ body: ' ' }), { kind: 'goodbye' }, opts), /can’t be blank/);
  r = await saveGreetingForm(form({ body: 'Farewell {username}' }), { kind: 'goodbye' }, opts);
  assert.match(text(r), /It’s \*\*off\*\*/); assert.match(r.embeds[1].description, /Farewell arthur/);
  assert.deepEqual(rebuilt, [G, G]); assert.equal((await store.history(G)).length, 3);
});
test('set channel, preview, turn off and reset; turning off keeps the wording', async () => {
  const store = await setup();
  await assert.rejects(handleSetup(ix('goodbye', 'channel'), { store }), /Pick a channel/);
  let r = await handleSetup(ix('goodbye', 'channel', { id: HALL, type: 0 }), { store });
  assert.match(text(r), /Goodbye channel saved/); assert.equal((await store.get(G)).settings.goodbye_channel, HALL);
  await saveGreetingForm(form({ body: 'Farewell' }), { kind: 'goodbye' }, { store });
  assert.match(text(await handleSetup(ix('goodbye', 'preview'), { store })), /Farewell/);
  await handleSetup(ix('goodbye', 'off'), { store });
  assert.deepEqual((await store.get(G)).settings, { goodbye_message: { body: 'Farewell' } });
  await handleSetup(ix('goodbye', 'reset'), { store });
  assert.deepEqual((await store.get(G)).settings, {});
  assert.match(text(await handleSetup(ix('welcome', 'channel', { id: HALL, type: 0 }, true, guild([P.ViewChannel])), { store })), /Ledger needs Send Messages/);
});
test('check and set channel say when Server Members Intent is off', async () => {
  const store = await setup();
  const r = await handleSetup(ix('welcome', 'channel', { id: HALL, type: 0 }), { store, memberEvents: false });
  assert.match(text(r), /Server Members Intent/);
  const c = await store.get(G), me = guild().members.me;
  assert.match(text(setupCheck(c, guild(), me, { memberEvents: false })), /Server Members Intent/);
  assert.ok(!text(setupCheck(c, guild(), me)).includes('Server Members Intent'));
  assert.match(text(setupView(c, guild(), me)), /Welcome message\*\*: standard message/);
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
test('/ledger-setup stays inside Discord\u2019s command limits', () => {
  const c = setupCommand({ quests: true });
  let size = 0;
  const walk = o => { size += o.name.length + (o.description?.length ?? 0); assert.ok((o.description?.length ?? 0) <= 100, o.name); for (const x of o.choices ?? []) size += x.name.length + String(x.value).length; for (const x of o.options ?? []) walk(x); };
  walk(c);
  assert.ok(size <= 4000, `${size} characters`); assert.ok(c.options.length <= 25);
  for (const sub of c.options) for (const o of sub.options ?? []) assert.ok((o.choices?.length ?? 0) <= 25, sub.name);
});
