import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export const TYPES = ['Премиум', 'Звёзды', 'Подарок', 'Бот'];
export const BADGES = { new: '🟢 NEW', hot: '🔴 ВАЖНОЕ', hit: '🟡 ХИТ' };
export class Fail extends Error {}
const fail = (m) => { throw new Fail(m); };
const rid = (n = 6) => randomBytes(n).toString('hex');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const hashPw = (pw, salt = rid(8)) => salt + ':' + scryptSync(pw, salt, 32).toString('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const checkPw = (pw, h) => same(hashPw(pw, h.split(':')[0]), h);
export const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
export const price = (p) => Math.max(1, Math.round((p.price * (100 - (p.off || 0))) / 100));
const uname = (u) => String(u || '').trim().replace(/^@/, '').toLowerCase();

export function createShop(store, env) {
  const get = (k) => store.get(k, { type: 'json' });
  const put = (k, v) => store.setJSON(k, v);
  const all = async (prefix) => {
    const { blobs } = await store.list({ prefix });
    return (await Promise.all(blobs.map((b) => get(b.key)))).filter(Boolean).sort((a, b) => b.created - a.created);
  };
  const config = async () => (await get('config')) || {};
  const isAdmin = async (tgId) => !!tgId && (await config()).adminId === tgId;

  // ---------- telegram ----------
  async function tg(method, body, token) {
    token = token || env('BOT_TOKEN') || (await config()).token;
    if (!token) return null;
    const form = body instanceof FormData;
    const r = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST', headers: form ? {} : { 'content-type': 'application/json' }, body: form ? body : JSON.stringify(body || {}),
    });
    const j = await r.json();
    if (!j.ok) console.log('tg', method, j.description);
    return j.ok ? j.result : null;
  }
  const btn = (text, data, style) => ({ text, callback_data: data, ...(style ? { style } : {}) });
  const send = (chat, text, rows) => tg('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', ...(rows ? { reply_markup: { inline_keyboard: rows } } : {}) });
  const tellAdmin = async (text, rows) => { const c = await config(); if (c.adminId) await send(c.adminId, text, rows); };

  // ---------- shared actions (app and bot) ----------
  const product = async (id) => (/^[a-f0-9]{12}$/.test(id) && (await get('product/' + id))) || fail('Товар не найден');
  const own = async (u, p) => p.owner === u.tgId || (await isAdmin(u.tgId));
  const needAdmin = async (u) => { if (!(await isAdmin(u.tgId))) fail('Только для админа'); };
  const savePhoto = async (bytes) => {
    if (bytes.byteLength > 900_000) fail('Фото слишком большое');
    const id = rid();
    await store.set('photo/' + id, bytes);
    return id;
  };

  async function saveProduct(u, d) {
    const admin = await isAdmin(u.tgId);
    const old = d.id ? await product(d.id) : null;
    if (old && !(await own(u, old))) fail('Это не твой товар');
    const name = String(d.name || '').trim().slice(0, 60), desc = String(d.desc || '').trim().slice(0, 600), cost = Math.round(Number(d.price));
    const type = old ? old.type : d.type;
    if (!TYPES.includes(type) || !name || !desc || !(cost > 0 && cost < 10_000_000)) fail('Заполни название, цену и описание');
    const photo = d.photoBytes ? await savePhoto(d.photoBytes) : old?.photo;
    if (!photo) fail('Добавь фото');
    if (!old && !admin && (await all('product/')).filter((p) => p.owner === u.tgId && p.status === 'wait').length >= 5) fail('Уже 5 товаров на проверке');
    const p = {
      ...(old || { id: rid(), owner: u.tgId, ownerName: u.username, created: Date.now(), off: 0, pin: '', badge: '' }),
      type, name, desc, price: cost, photo,
      ...(admin ? { status: 'ok' } : { status: 'wait', off: 0, pin: '', badge: '' }),
      fileId: d.fileId || (d.photoBytes ? '' : old?.fileId || ''),
    };
    await put('product/' + p.id, p);
    if (!admin) await tellAdmin(`🆕 Товар на проверку: <b>${esc(p.name)}</b> от @${esc(u.username)}`, [[btn('Открыть', 'p:' + p.id, 'primary')]]);
    return p;
  }
  async function delProduct(u, id) {
    const p = await product(id);
    if (!(await own(u, p))) fail('Это не твой товар');
    await store.delete('product/' + id);
    await store.delete('photo/' + p.photo);
  }
  async function patch(u, id, change) {
    await needAdmin(u);
    const p = await product(id);
    await put('product/' + id, { ...p, ...change });
  }
  const setOff = (u, id, n) => { n = Math.round(Number(n)); if (!(n >= 0 && n <= 90)) fail('Скидка от 0 до 90'); return patch(u, id, { off: n }); };
  const setPin = (u, id, why) => patch(u, id, { pin: String(why || '').trim().slice(0, 200) });
  const setBadge = (u, id, k) => patch(u, id, { badge: BADGES[k] ? k : '' });
  const approve = (u, id) => patch(u, id, { status: 'ok' });

  async function order(u, id, to) {
    const p = await product(id);
    to = String(to || '').trim();
    if (p.status !== 'ok' || p.owner === u.tgId) fail('Этот товар купить нельзя');
    if (!/^@[A-Za-z0-9_]{4,32}$/.test(to)) fail('Впиши @username получателя');
    const o = { id: rid(4), tgId: u.tgId, user: u.username, name: p.name, price: price(p), to, done: false, created: Date.now() };
    await put('order/' + o.id, o);
    await tellAdmin(`🧾 Новый заказ: <b>${esc(o.name)}</b> — ${o.price} ₴\nОт @${esc(o.user)}, кому ${esc(o.to)}`, [[btn('✅ Выполнен', 'done:' + o.id, 'success')]]);
    return o;
  }
  async function done(u, id) {
    await needAdmin(u);
    const o = (await get('order/' + id)) || fail('Заказ не найден');
    if (o.done) return;
    await put('order/' + id, { ...o, done: true });
    await send(o.tgId, `✅ Заказ «${esc(o.name)}» выполнен.`);
  }
  async function ticket(u, kind, text) {
    text = String(text || '').trim().slice(0, 600);
    if (!text) fail('Напиши текст');
    const t = { id: rid(4), tgId: u.tgId, user: u.username, kind: kind === 'Жалоба' ? 'Жалоба' : 'Поддержка', text, reply: '', created: Date.now() };
    await put('ticket/' + t.id, t);
    await tellAdmin(`✉️ ${t.kind} от @${esc(t.user)}:\n${esc(t.text)}`, [[btn('Ответить', 'reply:' + t.id, 'primary')]]);
  }
  async function reply(u, id, text) {
    await needAdmin(u);
    text = String(text || '').trim().slice(0, 600);
    const t = (await get('ticket/' + id)) || fail('Обращение не найдено');
    if (!text) fail('Напиши ответ');
    await put('ticket/' + id, { ...t, reply: text });
    await send(t.tgId, `💬 Ответ поддержки:\n${esc(text)}`);
  }
  async function listFor(u) {
    const admin = u ? await isAdmin(u.tgId) : false;
    const c = await config();
    const [products, orders, tickets] = await Promise.all([all('product/'), u ? all('order/') : [], u ? all('ticket/') : []]);
    const mine = (x) => admin || x.tgId === u.tgId;
    return {
      me: u ? u.username : null, admin, bot: c.bot || '',
      products: products.filter((p) => p.status === 'ok' || admin || (u && p.owner === u.tgId)).map(({ owner, fileId, ...p }) => ({ ...p, byAdmin: owner === c.adminId, mine: !!u && owner === u.tgId })),
      orders: orders.filter(mine).map(({ tgId, ...o }) => ({ ...o, mine: tgId === u.tgId })),
      tickets: tickets.filter(mine).map(({ tgId, ...t }) => ({ ...t, mine: tgId === u.tgId })),
    };
  }

  // ---------- accounts ----------
  async function session(user) {
    const token = rid(24);
    await put('session/' + sha(token), { username: user.username, until: Date.now() + 30 * 864e5 });
    return token;
  }
  async function auth(token) {
    if (!token) return null;
    const s = await get('session/' + sha(token));
    return s && s.until > Date.now() ? await get('user/' + s.username) : null;
  }
  async function register(username, pw) {
    const u = uname(username);
    if (!/^[a-z0-9_]{4,32}$/.test(u)) fail('Впиши свой @username из Telegram');
    if (String(pw).length < 6) fail('Пароль от 6 символов');
    const c = await config();
    if (!c.bot) fail('Бот ещё не подключён');
    const requestId = rid(16);
    await put('pending/' + u, { requestId, hash: hashPw(String(pw)), until: Date.now() + 10 * 60e3, code: '', tries: 0 });
    return { requestId, bot: c.bot };
  }
  async function issueCode(from) {
    const u = uname(from.username);
    if (!u) return { error: 'Сначала поставь @username в настройках Telegram.' };
    const p = await get('pending/' + u);
    if (!p || p.until < Date.now()) return { error: `Сначала в приложении нажми «Войти через Telegram» и впиши @${u}.` };
    const code = String(100000 + (randomBytes(4).readUInt32BE() % 900000));
    await put('pending/' + u, { ...p, code, tgId: from.id, tries: 0, until: Date.now() + 5 * 60e3 });
    return { code };
  }
  async function verify(username, requestId, code) {
    const u = uname(username);
    const p = await get('pending/' + u);
    if (!p || p.until < Date.now() || p.requestId !== requestId) fail('Запрос устарел, начни вход заново');
    if (!p.code) fail('Сначала получи код в боте');
    if (p.tries >= 5) fail('Слишком много попыток, начни заново');
    if (String(code).trim() !== p.code) { await put('pending/' + u, { ...p, tries: p.tries + 1 }); fail('Неверный код'); }
    const user = { username: u, tgId: p.tgId, hash: p.hash };
    await put('user/' + u, user);
    await store.delete('pending/' + u);
    return { token: await session(user) };
  }
  async function login(username, pw) {
    const u = uname(username);
    if (!/^[a-z0-9_]{4,32}$/.test(u)) fail('Неверное имя или пароль');
    const f = (await get('fail/' + u)) || { n: 0, until: 0 };
    if (f.n >= 8 && f.until > Date.now()) fail('Много ошибок. Подожди 15 минут');
    const user = await get('user/' + u);
    if (!user || !checkPw(String(pw), user.hash)) {
      await put('fail/' + u, { n: f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + 15 * 60e3 });
      fail('Неверное имя или пароль');
    }
    await store.delete('fail/' + u);
    return { token: await session(user) };
  }

  return { store, env, get, put, all, config, isAdmin, tg, btn, send, product, savePhoto, saveProduct, delProduct, setOff, setPin, setBadge, approve, order, done, ticket, reply, listFor, auth, register, issueCode, verify, login, same, sha, rid };
}
