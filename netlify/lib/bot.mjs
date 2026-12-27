import { TYPES, BADGES, Fail, esc, price } from './core.mjs';

export function createBot(shop, site) {
  const { get, put, store, btn, send, tg } = shop;
  const setState = (id, s) => (s ? put('state/' + id, s) : store.delete('state/' + id));
  const back = [btn('⬅️ Меню', 'menu')];

  async function menu(chat, u) {
    let rows = [
      [btn('🛒 Купить товары', 'cat', 'success')],
      [btn('📦 Мои заказы', 'orders', 'primary'), btn('💬 Помощь', 'sup')],
      [btn('➕ Продать своё', 'add'), btn('⚠️ Жалоба', 'bad', 'danger')],
      [btn('🔑 Код для входа в приложение', 'code', 'primary')],
    ];
    const admin = await shop.isAdmin(u.tgId);
    if (admin) rows = [
      [btn('🛒 Купить товары', 'cat', 'success')],
      [btn('➕ Выставить товар', 'add', 'success'), btn('🛠 Мои товары', 'goods', 'primary')],
      [btn('🧾 Заказы', 'orders', 'primary'), btn('✉️ Обращения', 'tickets', 'primary')],
      [btn('✅ Верификация', 'ver', 'primary'), btn('🕓 На проверке', 'review')],
      [btn('💳 Реквизиты', 'card'), btn('🗂 Типы', 'types')],
      [btn('🔑 Код для входа в приложение', 'code')],
    ];
    const mark = (await shop.verifiedIds()).has(u.tgId) ? '\n✅ Ты верифицирован' : '';
    await send(chat, '<b>Каон-шоп</b>\nPremium, звёзды, подарки и боты.' + mark, rows);
  }
  const label = (p) => `${p.pin ? '📌 ' : ''}${p.badge ? BADGES[p.badge].split(' ')[0] + ' ' : ''}${p.name} — ${price(p)} ₴${p.off ? ` (−${p.off}%)` : ''}`;
  async function listProducts(chat, title, items, empty) {
    items.sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0));
    await send(chat, items.length ? title : empty, [...items.slice(0, 40).map((p) => [btn(label(p), 'p:' + p.id, p.pin ? 'primary' : undefined)]), back]);
  }

  async function card(chat, u, id) {
    const p = await shop.product(id);
    const admin = await shop.isAdmin(u.tgId), mine = p.owner === u.tgId, c = await shop.config();
    if (p.status !== 'ok' && !admin && !mine) throw new Fail('Товар на проверке');
    const text = [p.owner === c.adminId ? `👑 <b>ADMINS</b>${(await shop.verifiedIds()).has(p.owner) ? ' ✅' : ''}` : `Продавец: @${esc(p.ownerName)}${(await shop.verifiedIds()).has(p.owner) ? ' ✅' : ''}`, p.badge ? `<b>${BADGES[p.badge]}</b>` : '',
      `<b>${esc(p.name)}</b>  ·  ${p.type}`, p.off ? `<s>${p.price} ₴</s> <b>${price(p)} ₴</b> (−${p.off}%)` : `<b>${p.price} ₴</b>`,
      p.pin ? `📌 <i>${esc(p.pin)}</i>` : '', '', esc(p.desc), p.status === 'wait' ? '\n🕓 На проверке' : ''].filter((x, i) => x || i === 5).join('\n');
    const rows = [];
    if (p.status === 'ok' && (!mine || admin)) rows.push([btn('🛒 Купить', 'buy:' + id, 'success')]);
    if (admin) {
      if (p.status === 'wait') rows.push([btn('✅ Одобрить', 'ok:' + id, 'success')]);
      rows.push([btn('✏️ Изменить', 'edit:' + id), btn('％ Скидка', 'off:' + id, 'primary')],
        [btn(p.pin ? '📌 Открепить' : '📌 Закрепить', (p.pin ? 'unpin:' : 'pin:') + id, 'primary'), btn('🏷 Пометка', 'mark:' + id)]);
    }
    if (admin || mine) rows.push([btn('🗑 Удалить', 'del:' + id, 'danger')]);
    rows.push(back);
    const extra = { chat_id: chat, caption: text.slice(0, 1024), parse_mode: 'HTML', reply_markup: { inline_keyboard: rows } };
    const sent = await tg('sendPhoto', { ...extra, photo: p.fileId || `${site}/api/photo/${p.photo}` });
    if (!sent) await send(chat, text, rows);
    else if (!p.fileId) await put('product/' + id, { ...p, fileId: sent.photo.at(-1).file_id });
  }

  async function payMenu(chat, o) {
    const c = await shop.config(), rows = [];
    if (c.card) rows.push([btn('💳 Картой', 'pc:' + o.id, 'primary')]);
    if (shop.env('CRYPTO_TOKEN') || c.cryptoToken) rows.push([btn('🪙 Криптой (CryptoBot)', 'pk:' + o.id, 'success')]);
    const has = rows.length;
    rows.push([btn('✖️ Отменить заказ', 'cancel:' + o.id, 'danger')], back);
    await send(chat, `🧾 Заказ №${o.id}: <b>${esc(o.name)}</b> — ${o.price} ₴\n${has ? 'Как оплатишь?' : 'Оплата ещё не настроена, админ напишет.'}`, rows);
  }

  async function photoBytes(sizes) {
    const best = [...sizes].reverse().find((s) => Math.max(s.width, s.height) <= 1280) || sizes[0];
    const f = await tg('getFile', { file_id: best.file_id });
    if (!f) throw new Fail('Не смог скачать фото');
    const token = shop.env('BOT_TOKEN') || (await shop.config()).token;
    const r = await fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`);
    return { bytes: await r.arrayBuffer(), fileId: best.file_id };
  }

  const ASK = { name: 'Название товара?', price: 'Стоимость в гривнах? Только число.', desc: 'Описание товара?', photo: 'Пришли фото товара (как фото, не файлом).' };
  const ORDER = ['name', 'price', 'desc', 'photo'];
  async function input(chat, u, msg, s) {
    const text = (msg.text || '').trim();
    if (s.step === 'add') {
      const d = s.data;
      if (s.field === 'photo') {
        if (!msg.photo) return send(chat, ASK.photo);
        const { bytes, fileId } = await photoBytes(msg.photo);
        const p = await shop.saveProduct(u, { ...d, photoBytes: bytes, fileId });
        await setState(chat, null);
        await send(chat, p.status === 'ok' ? '✅ Товар выставлен. Он уже в боте и в приложении.' : '🕓 Отправлено на проверку.');
        return card(chat, u, p.id);
      }
      if (!text) return send(chat, ASK[s.field]);
      if (s.field === 'price' && !/^\d{1,7}$/.test(text)) return send(chat, 'Только число, например 599.');
      d[s.field] = text;
      const next = ORDER[ORDER.indexOf(s.field) + 1];
      await setState(chat, { ...s, field: next, data: d });
      return send(chat, ASK[next], [[btn('✖️ Отмена', 'menu', 'danger')]]);
    }
    if (s.step === 'receipt') {
      if (!msg.photo) return send(chat, 'Пришли скрин чека как фото.', [[btn('✖️ Отмена', 'menu', 'danger')]]);
      const { bytes, fileId } = await photoBytes(msg.photo);
      await shop.sendReceipt(u, s.id, bytes, fileId);
      await setState(chat, null);
      return send(chat, '🕓 Чек отправлен. Напишу, когда оплату подтвердят.', [back]);
    }
    if (!text) return send(chat, 'Нужен текст.');
    if (s.step === 'buy') { const o = await shop.order(u, s.id, text); await setState(chat, null); return payMenu(chat, o); }
    if (s.step === 'ver') {
      const name = text.replace(/^@/, '').toLowerCase(), found = (await shop.people()).find((x) => x.username === name);
      if (!found) return send(chat, 'Не нашёл такого. Пусть человек нажмёт /start в боте, потом пришли @username ещё раз.', [back]);
      await setState(chat, null);
      return send(chat, `@${name}: ${found.verified ? '✅ верифицирован' : 'без верификации'}`,
        [[found.verified ? btn('Снять верификацию', `vset:${name}:0`, 'danger') : btn('✅ Выдать верификацию', `vset:${name}:1`, 'success')], back]);
    }
    if (s.step === 'newtype') await shop.addType(u, text);
    if (s.step === 'card') { const [number, holder] = text.split('\n'); await shop.setCard(u, number === '0' ? '' : number, holder); }
    if (s.step === 'ticket') { await shop.ticket(u, s.kind, text); await setState(chat, null); return send(chat, 'Отправил админу.', [back]); }
    if (s.step === 'reply') await shop.reply(u, s.id, text);
    if (s.step === 'off') await shop.setOff(u, s.id, text);
    if (s.step === 'pin') await shop.setPin(u, s.id, text);
    if (s.step === 'edit') {
      const p = await shop.product(s.id);
      const [name, cost, ...desc] = text.split('\n');
      await shop.saveProduct(u, { id: p.id, name, price: cost, desc: desc.join('\n') });
    }
    await setState(chat, null);
    return send(chat, '✅ Готово.', [back]);
  }

  async function press(chat, u, from, data) {
    const [a, id, arg] = data.split(':');
    if (!['reply', 'menu'].includes(a)) await setState(chat, null);
    const admin = await shop.isAdmin(u.tgId);
    const adminOnly = () => { if (!admin) throw new Fail('Только для админа'); };
    const ask = async (s, q) => { await setState(chat, s); await send(chat, q, [[btn('✖️ Отмена', 'menu', 'danger')]]); };
    if (a === 'menu') { await setState(chat, null); return menu(chat, u); }
    if (a === 'p') return card(chat, u, id);
    if (a === 'code') {
      const r = await shop.issueCode(from);
      return send(chat, r.error || `Твой код для входа: <code>${r.code}</code>\nДействует 5 минут. Никому его не говори.\nЕсли ты не входил в приложение, просто не обращай внимания.`, [back]);
    }
    if (a === 'card') { adminOnly(); const c = await shop.config(); return ask({ step: 'card' }, `${c.card ? `Сейчас: <code>${c.card}</code> ${esc(c.holder)}\n\n` : ''}Пришли двумя строками:\nномер карты\nимя получателя\n\n0 — убрать оплату картой.`); }
    if (a === 'orders') await shop.refreshPayments(u);
    const data2 = await shop.listFor(u);
    if (a === 'cat') return send(chat, 'Что смотрим?', [...data2.types.map((t) => [btn(t, 'type:' + t, 'primary')]), [btn('Всё', 'type:all', 'success')], back]);
    if (a === 'type') return listProducts(chat, 'Выбирай:', data2.products.filter((p) => p.status === 'ok' && (id === 'all' || p.type === id)), 'Тут пока пусто.');
    if (a === 'goods') { adminOnly(); return listProducts(chat, 'Твои товары:', data2.products.filter((p) => p.mine), 'Товаров нет.'); }
    if (a === 'review') { adminOnly(); return listProducts(chat, 'Ждут проверки:', data2.products.filter((p) => p.status === 'wait'), 'Всё проверено.'); }
    if (a === 'orders') {
      const list = data2.orders.slice(0, 12);
      const icon = (o) => (o.done ? '✅' : o.pay === 'paid' ? '💰' : o.pay === 'check' ? '🔎' : '🕓');
      const rows = list.filter((o) => !o.done).flatMap((o) => {
        const self = admin && o.mine && o.pay === 'new' ? [[btn(`💳 Оплатить №${o.id}`, 'pay:' + o.id, 'primary')]] : [];
        if (admin && o.pay === 'paid') return [[btn(`✅ Выполнен №${o.id}`, 'done:' + o.id, 'success')]];
        if (admin) return [...self, [btn(`💰 Деньги пришли №${o.id}`, 'paid:' + o.id, 'primary')], ...(o.pay === 'check' ? [[btn(`❌ Не пришли №${o.id}`, 'reject:' + o.id, 'danger')]] : [])];
        return o.pay === 'new' ? [[btn(`💳 Оплатить №${o.id}`, 'pay:' + o.id, 'primary')]] : [];
      });
      return send(chat, list.length ? '✅ выполнен · 💰 оплачен · 🔎 проверяется · 🕓 не оплачен\n\n' + list.map((o) => `${icon(o)} №${o.id} ${o.test ? '🧪 ' : ''}${esc(o.name)} — ${o.price} ₴ → ${esc(o.to)}${admin ? ' (@' + esc(o.user) + ')' : ''}`).join('\n') : 'Заказов нет.', [...rows, back]);
    }
    if (a === 'tickets') {
      adminOnly();
      const list = data2.tickets.filter((t) => !t.reply).slice(0, 10);
      return send(chat, list.length ? list.map((t) => `#${t.id} ${t.kind} от @${esc(t.user)}:\n${esc(t.text)}`).join('\n\n') : 'Открытых обращений нет.',
        [...list.map((t) => [btn(`Ответить #${t.id}`, 'reply:' + t.id, 'primary')]), back]);
    }
    if (a === 'add') return send(chat, 'Что выставляем?', [...data2.types.map((t) => [btn(t, 'new:' + t, 'primary')]), back]);
    if (a === 'new') {
      if (!data2.types.includes(id)) throw new Fail('Такого типа больше нет');
      return ask({ step: 'add', field: 'name', data: { type: id } }, ASK.name);
    }
    if (a === 'ver') {
      adminOnly();
      const ok = (await shop.people()).filter((x) => x.verified);
      return ask({ step: 'ver' }, (ok.length ? 'Верифицированы:\n' + ok.slice(0, 50).map((x) => '✅ @' + esc(x.username)).join('\n') + '\n\n' : '') + 'Пришли @username, кому выдать или снять.');
    }
    if (a === 'vset') { await shop.setVerified(u, id, arg === '1'); return send(chat, arg === '1' ? '✅ Выдал.' : 'Снял.', [back]); }
    if (a === 'types' || a === 'deltype') {
      adminOnly();
      if (a === 'deltype') await shop.delType(u, id);
      const list = await shop.types();
      return send(chat, 'Типы товаров:\n' + list.map((t) => '• ' + esc(t)).join('\n'), [
        [btn('➕ Новый тип', 'newtype', 'success')], ...list.filter((t) => !TYPES.includes(t)).map((t) => [btn('🗑 ' + t, 'deltype:' + t, 'danger')]), back]);
    }
    if (a === 'newtype') { adminOnly(); return ask({ step: 'newtype' }, 'Как назвать новый тип?'); }
    if (a === 'buy') return ask({ step: 'buy', id }, 'Кому отправить? Напиши @username.');
    if (a === 'sup') return ask({ step: 'ticket', kind: 'Поддержка' }, 'Напиши вопрос одним сообщением.');
    if (a === 'bad') return ask({ step: 'ticket', kind: 'Жалоба' }, 'Что случилось? Напиши одним сообщением.');
    if (a === 'reply') { adminOnly(); return ask({ step: 'reply', id }, 'Напиши ответ.'); }
    if (a === 'wdone') { await shop.cases.give(u, id); return send(chat, '✅ Отметил, приз выдан.', [back]); }
    if (a === 'done') { await shop.done(u, id); return send(chat, '✅ Заказ выполнен.', [back]); }
    if (a === 'paid') { await shop.confirmPay(u, id); return send(chat, '💰 Оплата подтверждена.', [back]); }
    if (a === 'reject') { await shop.rejectPay(u, id); return send(chat, 'Отклонил, покупателю написал.', [back]); }
    if (a === 'cancel') { await shop.cancel(u, id); return send(chat, 'Заказ отменён.', [back]); }
    if (['pay', 'pc', 'pk', 'pchk'].includes(a)) {
      if (a === 'pchk') await shop.refreshPayments(u);
      const o = data2.orders.find((x) => x.id === id && x.mine);
      if (!o) throw new Fail('Заказ не найден');
      if (a === 'pchk') {
        const now = (await shop.listFor(u)).orders.find((x) => x.id === id);
        return send(chat, now.pay === 'paid' ? '💰 Оплата получена.' : 'Оплаты пока не видно. Если уже оплатил, нажми ещё раз через минуту.', now.pay === 'paid' ? [back] : [[btn('🔄 Проверить', 'pchk:' + id, 'primary')], back]);
      }
      if (a === 'pay') return payMenu(chat, o);
      if (a === 'pc') {
        const c = await shop.config();
        if (!c.card) throw new Fail('Оплата картой пока не подключена');
        return ask({ step: 'receipt', id }, `Переведи <b>${o.price} ₴</b> на карту:\n<code>${c.card}</code>\n${esc(c.holder)}\n\nПотом пришли сюда скрин чека.`);
      }
      const url = await shop.cryptoPay(u, id);
      return send(chat, `Счёт на <b>${o.price} ₴</b> в крипте. Действует час.`, [[{ text: '🪙 Оплатить', url }], [btn('🔄 Проверить оплату', 'pchk:' + id, 'primary')], back]);
    }
    if (a === 'off') { adminOnly(); return ask({ step: 'off', id }, 'Скидка в процентах от 1 до 90. 0 — убрать.'); }
    if (a === 'pin') { adminOnly(); return ask({ step: 'pin', id }, 'Почему закрепляем? Это увидят покупатели.'); }
    if (a === 'edit') { adminOnly(); return ask({ step: 'edit', id }, 'Пришли одним сообщением три строки:\nназвание\nцена\nописание'); }
    if (a === 'unpin') { await shop.setPin(u, id, ''); return card(chat, u, id); }
    if (a === 'ok') { await shop.approve(u, id); return card(chat, u, id); }
    if (a === 'mark') { adminOnly(); return send(chat, 'Какая пометка?', [[btn('NEW', `set:${id}:new`, 'success')], [btn('ВАЖНОЕ', `set:${id}:hot`, 'danger')], [btn('ХИТ', `set:${id}:hit`, 'primary')], [btn('Убрать', `set:${id}:`)], back]); }
    if (a === 'set') { await shop.setBadge(u, id, arg); return card(chat, u, id); }
    if (a === 'del') return send(chat, 'Точно удалить?', [[btn('Да, удалить', 'delyes:' + id, 'danger')], back]);
    if (a === 'delyes') { await shop.delProduct(u, id); return send(chat, '🗑 Удалено.', [back]); }
    return menu(chat, u);
  }

  return async function update(up) {
    const q = up.callback_query, msg = q ? q.message : up.message;
    const from = q ? q.from : msg?.from;
    if (!msg || !from || msg.chat.type !== 'private') return;
    const chat = msg.chat.id, u = { tgId: from.id, username: (from.username || 'id' + from.id).toLowerCase() };
    try {
      if (from.username) await shop.seen(from.id, from.username.toLowerCase());
      if (q) { await tg('answerCallbackQuery', { callback_query_id: q.id }); return await press(chat, u, from, q.data); }
      const text = (msg.text || '').trim();
      if (text.startsWith('/admin')) {
        await tg('deleteMessage', { chat_id: chat, message_id: msg.message_id });
        const code = text.split(/\s+/)[1] || '', real = shop.env('ADMIN_CODE') || '';
        if (!real || !shop.same(shop.sha(code), shop.sha(real))) return await send(chat, 'Неверный код.');
        await put('config', { ...(await shop.config()), adminId: from.id });
        await send(chat, '👑 Ты теперь админ.');
        return await menu(chat, u);
      }
      if (text.startsWith('/')) { await setState(chat, null); return await menu(chat, u); }
      const s = await get('state/' + chat);
      return s ? await input(chat, u, msg, s) : await menu(chat, u);
    } catch (e) {
      if (!(e instanceof Fail)) console.log(e);
      await send(chat, '⚠️ ' + (e instanceof Fail ? esc(e.message) : 'Что-то сломалось, попробуй ещё раз.'), [back]);
    }
  };
}
