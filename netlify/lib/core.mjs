import { randomBytes, randomInt, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { createCases } from './cases.mjs';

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

export function createShop(store, env, random = randomInt) {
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

  const cases = createCases({ store, get, put, all, rid, isAdmin, send, tellAdmin, btn, random });

  // ---------- shared actions (app and bot) ----------
  const product = async (id) => (/^[a-f0-9]{12}$/.test(id) && (await get('product/' + id))) || fail('Товар не найден');
  const own = async (u, p) => p.owner === u.tgId || (await isAdmin(u.tgId));
  const needAdmin = async (u) => { if (!(await isAdmin(u.tgId))) fail('Только для админа'); };

  // ---------- product types: built-in ones plus the admin's own ----------
  const types = async () => [...TYPES, ...((await config()).types || [])];
  async function addType(u, name) {
    await needAdmin(u);
    name = String(name || '').trim().replace(/\s+/g, ' ');
    if (!/^[\p{L}\p{N} .+-]{2,20}$/u.test(name) || /^\d+$/.test(name) || ['все', 'всё', 'all'].includes(name.toLowerCase())) fail('Название от 2 до 20 символов: буквы, цифры, пробел');
    const list = await types();
    if (list.some((t) => t.toLowerCase() === name.toLowerCase())) fail('Такой тип уже есть');
    if (list.length >= 16) fail('Слишком много типов');
    const c = await config();
    await put('config', { ...c, types: [...(c.types || []), name] });
  }
  async function delType(u, name) {
    await needAdmin(u);
    if (TYPES.includes(name)) fail('Основные типы удалить нельзя');
    if ((await all('product/')).some((p) => p.type === name)) fail('Сначала удали товары этого типа');
    const c = await config();
    await put('config', { ...c, types: (c.types || []).filter((t) => t !== name) });
  }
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
    if (!(await types()).includes(type) || !name || !desc || !(cost > 0 && cost < 10_000_000)) fail('Заполни название, цену и описание');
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

  // ---------- orders and payment ----------
  // o.pay: 'new' (not paid) -> 'check' (receipt sent) -> 'paid'
  const getOrder = async (id) => (/^[a-f0-9]{8}$/.test(id) && (await get('order/' + id))) || fail('Заказ не найден');
  const myOrder = async (u, id) => { const o = await getOrder(id); if (o.tgId !== u.tgId && !(await isAdmin(u.tgId))) fail('Это не твой заказ'); return o; };
  const save = async (o) => { await put('order/' + o.id, o); return o; };
  const line = (o) => `${o.test ? '🧪 ТЕСТ\n' : ''}<b>${esc(o.name)}</b> — ${o.price} ₴ (№${o.id})\nОт @${esc(o.user)}, кому ${esc(o.to)}`;

  async function cryptoApi(method, body, token) {
    token = token || env('CRYPTO_TOKEN') || (await config()).cryptoToken;
    if (!token) fail('Оплата криптой пока не подключена');
    let j;
    try {
      const r = await fetch(`https://pay.crypt.bot/api/${method}`, { method: 'POST', headers: { 'content-type': 'application/json', 'Crypto-Pay-API-Token': token }, body: JSON.stringify(body || {}) });
      j = await r.json();
    } catch { fail('CryptoBot не отвечает, попробуй позже'); }
    if (!j.ok) { console.log('crypto', method, JSON.stringify(j.error)); fail('CryptoBot отклонил запрос'); }
    return j.result;
  }

  async function order(u, id, to) {
    const p = await product(id);
    to = String(to || '').trim();
    // the admin may buy their own goods to try the whole flow; such orders are marked as test
    const test = await isAdmin(u.tgId);
    if (p.status !== 'ok' || (p.owner === u.tgId && !test)) fail('Этот товар купить нельзя');
    if (!/^@[A-Za-z0-9_]{4,32}$/.test(to)) fail('Впиши @username получателя');
    if ((await all('order/')).filter((o) => o.tgId === u.tgId && !o.done && (o.pay || 'new') === 'new').length >= 5) fail('Сначала оплати или отмени прошлые заказы');
    const o = await save({ id: rid(4), tgId: u.tgId, user: u.username, name: p.name, price: price(p), seller: p.owner, to, pay: 'new', done: false, created: Date.now(), ...(test ? { test: true } : {}) });
    await tellAdmin(`🧾 Новый заказ (ещё не оплачен)\n${line(o)}`);
    return o;
  }

  async function sendReceipt(u, id, bytes, fileId) {
    const o = await getOrder(id);
    if (o.tgId !== u.tgId) fail('Это не твой заказ');
    if (o.pay === 'paid') fail('Заказ уже оплачен');
    if (!(await config()).card) fail('Оплата картой пока не подключена');
    if (!bytes?.byteLength || bytes.byteLength > 900_000) fail('Приложи фото чека');
    await store.set('receipt/' + o.id, bytes);
    await save({ ...o, pay: 'check', method: 'card' });
    const c = await config();
    if (!c.adminId) return;
    const caption = `💳 Чек на проверку\n${line(o)}\n\n⚠️ Скрин можно подделать: сначала проверь приход в банке.`;
    const rows = [[btn('✅ Деньги пришли', 'paid:' + o.id, 'success')], [btn('❌ Не пришли', 'reject:' + o.id, 'danger')]];
    let photo = fileId;
    if (!photo) {
      photo = new FormData();
      photo.set('chat_id', String(c.adminId)); photo.set('caption', caption); photo.set('parse_mode', 'HTML');
      photo.set('reply_markup', JSON.stringify({ inline_keyboard: rows }));
      photo.set('photo', new Blob([bytes], { type: 'image/jpeg' }), 'check.jpg');
      if (await tg('sendPhoto', photo)) return;
    } else if (await tg('sendPhoto', { chat_id: c.adminId, photo, caption, parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } })) return;
    await send(c.adminId, caption, rows);
  }
  async function receiptData(u, id) {
    await myOrder(u, id);
    const data = await store.get('receipt/' + id, { type: 'arrayBuffer' });
    return data ? 'data:image/jpeg;base64,' + Buffer.from(data).toString('base64') : fail('Чека нет');
  }

  async function markPaid(o) {
    await save({ ...o, pay: 'paid' });
    await send(o.tgId, `💰 Оплата за «${esc(o.name)}» получена. Скоро выполним.`);
    await tellAdmin(`💰 Оплачено (${o.method === 'crypto' ? 'крипта' : 'карта'})\n${line(o)}`, [[btn('✅ Выполнен', 'done:' + o.id, 'success')]]);
  }
  async function confirmPay(u, id) {
    await needAdmin(u);
    const o = await getOrder(id);
    if (o.pay !== 'paid') await markPaid(o);
  }
  async function rejectPay(u, id) {
    await needAdmin(u);
    const o = await getOrder(id);
    if (o.pay !== 'check') return;
    await save({ ...o, pay: 'new' });
    await store.delete('receipt/' + id);
    await send(o.tgId, `❌ Оплата за «${esc(o.name)}» не найдена. Проверь перевод и пришли чек ещё раз или напиши в поддержку.`);
  }

  async function cryptoPay(u, id) {
    const o = await getOrder(id);
    if (o.tgId !== u.tgId) fail('Это не твой заказ');
    if (o.pay === 'paid') fail('Заказ уже оплачен');
    if (o.payUrl && o.payUntil > Date.now()) return o.payUrl;
    const inv = await cryptoApi('createInvoice', { currency_type: 'fiat', fiat: 'UAH', amount: String(o.price), description: `Каон-шоп: ${o.name}, заказ №${o.id}`, payload: o.id, expires_in: 3600 });
    const invoices = [...(o.invoices || []), inv.invoice_id].slice(-5);
    await save({ ...o, invoices, payUrl: inv.bot_invoice_url, payUntil: Date.now() + 55 * 60e3 });
    return inv.bot_invoice_url;
  }
  // Asks CryptoBot about unpaid crypto invoices; no webhook needed.
  async function refreshPayments(u) {
    if (!u) return;
    const admin = await isAdmin(u.tgId);
    const open = (await all('order/')).filter((o) => o.invoices?.length && o.pay !== 'paid' && (admin || o.tgId === u.tgId) && Date.now() - o.created < 3 * 864e5).slice(0, 20);
    if (!open.length) return;
    try {
      const r = await cryptoApi('getInvoices', { invoice_ids: open.flatMap((o) => o.invoices).join(','), count: 100 });
      const paid = new Set((r.items || []).filter((i) => i.status === 'paid').map((i) => i.invoice_id));
      for (const o of open) if (o.invoices.some((i) => paid.has(i))) {
        const now = await getOrder(o.id);
        if (now.pay !== 'paid') await markPaid({ ...now, method: 'crypto' });
      }
    } catch (e) { if (!(e instanceof Fail)) throw e; }
  }
  async function cancel(u, id) {
    await myOrder(u, id);
    await refreshPayments(u);
    const o = await getOrder(id);
    if ((o.pay || 'new') !== 'new' || o.done) fail('Этот заказ уже нельзя отменить');
    for (const i of o.invoices || []) await cryptoApi('deleteInvoice', { invoice_id: i }).catch(() => {});
    await store.delete('order/' + id);
  }
  async function done(u, id) {
    await needAdmin(u);
    const o = await getOrder(id);
    if (o.done) return;
    if (o.pay !== 'paid') fail('Сначала подтверди оплату');
    await cases.reward(o);
    await save({ ...o, done: true });
    await send(o.tgId, `✅ Заказ «${esc(o.name)}» выполнен.`);
  }
  async function setCard(u, number, holder) {
    await needAdmin(u);
    const card = String(number || '').replace(/[\s-]/g, '');
    if (card) {
      const sum = [...card].reverse().reduce((t, ch, i) => { const d = +ch * (i % 2 ? 2 : 1); return t + (d > 9 ? d - 9 : d); }, 0);
      if (!/^\d{16}$/.test(card) || sum % 10) fail('Проверь номер карты: 16 цифр без ошибок');
    }
    await put('config', { ...(await config()), card, holder: String(holder || '').trim().slice(0, 40) });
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
  // ---------- verification (a check mark the admin gives to people) ----------
  const userId = async (name) => (await get('user/' + name))?.tgId || (await get('seen/' + name))?.tgId;
  async function seen(tgId, username) {
    if ((await get('seen/' + username))?.tgId !== tgId) await put('seen/' + username, { tgId, username, created: Date.now() });
  }
  async function setVerified(u, name, value) {
    await needAdmin(u);
    name = uname(name);
    const id = /^[a-z0-9_]{4,32}$/.test(name) && (await userId(name));
    if (!id) fail('Этот человек ещё не заходил в бота. Пусть нажмёт там /start');
    if (value) await put('verified/' + id, { id, username: name, created: Date.now() });
    else await store.delete('verified/' + id);
    await send(id, value ? '✅ Тебе выдали верификацию в Каон-шоп.' : 'Верификация в Каон-шоп снята.');
  }
  const verifiedIds = async () => new Set((await all('verified/')).map((v) => v.id));
  async function people() {
    const ok = await verifiedIds(), map = new Map();
    for (const x of [...(await all('seen/')), ...(await all('user/'))]) map.set(x.username, x.tgId);
    return [...map].map(([username, id]) => ({ username, verified: ok.has(id) })).sort((a, b) => Number(b.verified) - Number(a.verified) || a.username.localeCompare(b.username));
  }

  async function listFor(u) {
    const admin = u ? await isAdmin(u.tgId) : false;
    const c = await config();
    const [products, orders, tickets] = await Promise.all([all('product/'), u ? all('order/') : [], u ? all('ticket/') : []]);
    const mine = (x) => admin || x.tgId === u.tgId;
    const ok = await verifiedIds();
    return {
      me: u ? u.username : null, verified: !!u && ok.has(u.tgId), users: admin ? await people() : [], admin, bot: c.bot || '', types: await types(),
      pay: u ? { card: c.card || '', holder: c.holder || '', crypto: !!(env('CRYPTO_TOKEN') || c.cryptoToken) } : null,
      products: products.filter((p) => p.status === 'ok' || admin || (u && p.owner === u.tgId)).map(({ owner, fileId, ...p }) => ({ ...p, byAdmin: owner === c.adminId, verified: ok.has(owner), mine: !!u && owner === u.tgId })),
      orders: orders.filter(mine).map(({ tgId, seller, invoices, payUrl, payUntil, ...o }) => ({ ...o, pay: o.pay || 'new', mine: tgId === u.tgId })),
      tickets: tickets.filter(mine).map(({ tgId, ...t }) => ({ ...t, mine: tgId === u.tgId })),
      ...(await cases.view(u)),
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

  return { cases, store, env, get, put, all, config, isAdmin, tg, btn, send, product, savePhoto, saveProduct, delProduct, setOff, setPin, setBadge, approve, order, done, sendReceipt, receiptData, confirmPay, rejectPay, cryptoPay, cryptoApi, refreshPayments, cancel, setCard, ticket, reply, listFor, auth, register, issueCode, verify, login, same, sha, rid, types, addType, delType, seen, setVerified, verifiedIds, people };
}
