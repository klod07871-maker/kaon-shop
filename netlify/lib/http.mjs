import { Fail } from './core.mjs';
import { createBot } from './bot.mjs';

const H = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { ...H, 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function handle(req, shop, site) {
  const path = new URL(req.url).pathname;
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: H });
  const photo = path.match(/^\/api\/photo\/([a-f0-9]{12})$/);
  if (photo) {
    const data = await shop.store.get('photo/' + photo[1], { type: 'arrayBuffer' });
    return data ? new Response(data, { headers: { ...H, 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=31536000, immutable' } }) : json({ error: 'нет' }, 404);
  }
  if (req.method !== 'POST') return json({ ok: true });
  try {
    const c = await shop.config();
    if (path === '/api/tg') {
      const secret = req.headers.get('x-telegram-bot-api-secret-token') || '';
      if (!c.secret || !shop.same(shop.sha(secret), shop.sha(c.secret))) return json({ error: 'нет доступа' }, 403);
      await createBot(shop, site)(await req.json());
      return json({ ok: true });
    }
    const d = await req.json();
    if (path === '/api/setup') {
      const real = shop.env('ADMIN_CODE') || '';
      if (!real || !shop.same(shop.sha(String(d.code)), shop.sha(real))) throw new Fail('Неверный код админа');
      if (d.crypto) {
        const crypto = String(d.crypto).trim();
        await shop.cryptoApi('getMe', {}, crypto);
        await shop.put('config', { ...c, cryptoToken: crypto });
        return json({ crypto: true });
      }
      const token = String(d.token || '');
      if (!/^\d+:[\w-]{30,}$/.test(token)) throw new Fail('Это не похоже на токен');
      const me = await shop.tg('getMe', {}, token);
      if (!me) throw new Fail('Telegram не принял токен');
      const secret = shop.rid(24);
      await shop.put('config', { ...c, token, secret, bot: me.username });
      const hook = await shop.tg('setWebhook', { url: site + '/api/tg', secret_token: secret, allowed_updates: ['message', 'callback_query'] }, token);
      if (!hook) throw new Fail('Не получилось подключить бота');
      await shop.tg('setMyCommands', { commands: [{ command: 'start', description: 'Меню' }] }, token);
      return json({ bot: me.username });
    }
    const u = await shop.auth((req.headers.get('authorization') || '').replace('Bearer ', ''));
    const a = d.action;
    if (a === 'register') return json(await shop.register(d.username, d.password));
    if (a === 'verify') return json(await shop.verify(d.username, d.requestId, d.code));
    if (a === 'login') return json(await shop.login(d.username, d.password));
    if (a === 'sync') { await shop.refreshPayments(u); return json(await shop.listFor(u)); }
    if (!u) throw new Fail('Сначала войди');
    const m = /^data:image\/jpeg;base64,(.+)$/.exec(d.image || '');
    const bytes = m ? new Uint8Array(Buffer.from(m[1], 'base64')).buffer : null;
    let extra = {};
    if (a === 'save') {
      await shop.saveProduct(u, { id: d.id, type: d.type, name: d.name, price: d.price, desc: d.desc, photoBytes: bytes });
    } else if (a === 'del') await shop.delProduct(u, d.id);
    else if (a === 'off') await shop.setOff(u, d.id, d.value);
    else if (a === 'pin') await shop.setPin(u, d.id, d.value);
    else if (a === 'badge') await shop.setBadge(u, d.id, d.value);
    else if (a === 'approve') await shop.approve(u, d.id);
    else if (a === 'order') extra = { orderId: (await shop.order(u, d.id, d.to)).id };
    else if (a === 'receipt') await shop.sendReceipt(u, d.id, bytes);
    else if (a === 'getreceipt') return json({ image: await shop.receiptData(u, d.id) });
    else if (a === 'paid') await shop.confirmPay(u, d.id);
    else if (a === 'reject') await shop.rejectPay(u, d.id);
    else if (a === 'crypto') extra = { payUrl: await shop.cryptoPay(u, d.id) };
    else if (a === 'cancel') await shop.cancel(u, d.id);
    else if (a === 'opencase') extra = { result: await shop.cases.open(u, d.id) };
    else if (a === 'claim') await shop.cases.claim(u, d.id);
    else if (a === 'give') await shop.cases.give(u, d.id);
    else if (a === 'odds') await shop.cases.setOdds(u, d.id, d.weights);
    else if (a === 'setverified') await shop.setVerified(u, d.username, !!d.value);
    else if (a === 'addtype') await shop.addType(u, d.name);
    else if (a === 'deltype') await shop.delType(u, d.name);
    else if (a === 'setcard') await shop.setCard(u, d.card, d.holder);
    else if (a === 'done') await shop.done(u, d.id);
    else if (a === 'ticket') await shop.ticket(u, d.kind, d.text);
    else if (a === 'reply') await shop.reply(u, d.id, d.text);
    else throw new Fail('Неизвестное действие');
    return json({ ...(await shop.listFor(u)), ...extra });
  } catch (e) {
    if (!(e instanceof Fail)) console.log(e);
    // Telegram must get 200, otherwise it resends the same update forever.
    return json({ error: e instanceof Fail ? e.message : 'Ошибка сервера' }, path === '/api/tg' ? 200 : 400);
  }
}
