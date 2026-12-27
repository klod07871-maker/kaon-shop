import { Fail, esc } from './core.mjs';

// Chips are a bonus for finished orders only: they cannot be bought or cashed out.
export const CHIPS_PER_UAH = 0.5;

const chip = (n, w) => ({ id: 'c' + n, name: n + ' фишек', icon: 'chip', rarity: 0, chips: n, w });
const P = {
  plugin: (w) => ({ id: 'plugin', name: 'Плагин exteraGram', icon: 'plugin', rarity: 1, w }),
  gift: (w) => ({ id: 'gift', name: 'Подарок от админа', icon: 'gift', rarity: 1, w }),
  site: (w) => ({ id: 'site', name: 'Сайт', icon: 'site', rarity: 2, w }),
  miniapp: (w) => ({ id: 'miniapp', name: 'Мини-апп', icon: 'app', rarity: 2, w }),
  bot: (w) => ({ id: 'bot', name: 'Telegram-бот', icon: 'bot', rarity: 2, w }),
  client: (w) => ({ id: 'client', name: 'Telegram-клиент', icon: 'plane', rarity: 3, w }),
  premium: (w) => ({ id: 'premium', name: 'Telegram Premium', icon: 'star', rarity: 4, w }),
};
// w = weight; the chance is w / sum of weights of the case
export const CASES = [
  { id: 'daily', name: 'Ежедневный', price: 0, prizes: [chip(5, 5500), chip(15, 3000), chip(40, 1090), P.plugin(250), P.gift(100), P.bot(55), P.premium(5)] },
  { id: 'spark', name: 'Искра', price: 150, prizes: [chip(50, 4500), chip(150, 3000), chip(300, 800), P.plugin(1000), P.gift(500), P.site(150), P.bot(50)] },
  { id: 'orbit', name: 'Орбита', price: 400, prizes: [chip(150, 3500), chip(400, 2500), P.plugin(1500), P.gift(1200), P.site(600), P.miniapp(400), P.bot(250), P.premium(50)] },
  { id: 'crown', name: 'Корона', price: 1000, prizes: [P.plugin(2800), P.gift(2400), P.site(1800), P.miniapp(1400), P.bot(1100), P.client(350), P.premium(150)] },
];

const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv' }).format(new Date());

export function createCases({ store, get, put, all, rid, isAdmin, send, tellAdmin, btn, random }) {
  const empty = () => ({ chips: 0, day: '', credited: [] });
  const wallet = async (tgId) => (await get('wallet/' + tgId)) || empty();

  // Compare-and-swap: two requests at once must not spend the same chips twice.
  async function change(tgId, fn) {
    const key = 'wallet/' + tgId;
    for (let i = 0; i < 6; i++) {
      const cur = await store.getWithMetadata(key, { type: 'json' });
      const next = fn(structuredClone(cur?.data || empty()));
      if (!next) return null;
      const r = await store.setJSON(key, next, cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
      if (r?.modified !== false) return next;
    }
    throw new Fail('Слишком много запросов, попробуй ещё раз');
  }

  const list = async () => {
    const saved = (await get('odds')) || {};
    return CASES.map((c) => ({ ...c, prizes: c.prizes.map((p) => ({ ...p, w: saved[c.id]?.[p.id] ?? p.w })) }));
  };

  async function open(u, caseId) {
    const c = (await list()).find((x) => x.id === caseId);
    if (!c) throw new Fail('Кейс не найден');
    const admin = await isAdmin(u.tgId);
    const total = c.prizes.reduce((s, p) => s + p.w, 0);
    let roll = random(total), index = 0;
    while (roll >= c.prizes[index].w) roll -= c.prizes[index++].w;
    const prize = c.prizes[index];
    // the admin opens for free to test; such wins are marked and give no chips
    if (!admin) await change(u.tgId, (w) => {
      if (!c.price) {
        if (w.day === day()) throw new Fail('Бесплатный кейс уже открыт, приходи завтра');
        w.day = day();
      } else {
        if (w.chips < c.price) throw new Fail(`Не хватает фишек: нужно ${c.price}`);
        w.chips -= c.price;
      }
      w.chips += prize.chips || 0;
      return w;
    });
    let winId = '';
    if (!prize.chips) {
      winId = rid(6);
      await put('win/' + winId, { id: winId, tgId: u.tgId, user: u.username, caseName: c.name, prize: prize.name, icon: prize.icon, rarity: prize.rarity, status: 'won', created: Date.now(), ...(admin ? { test: true } : {}) });
    }
    return { caseId, index, winId };
  }

  const getWin = async (id) => (/^[a-f0-9]{12}$/.test(id) && (await get('win/' + id))) || null;

  async function claim(u, id) {
    const w = await getWin(id);
    if (!w || w.tgId !== u.tgId) throw new Fail('Приз не найден');
    if (w.status !== 'won') return;
    await put('win/' + id, { ...w, status: 'claimed' });
    await tellAdmin(`${w.test ? '🧪 ТЕСТ\n' : ''}🎁 Забирают приз: <b>${esc(w.prize)}</b>\nКто: @${esc(w.user)}\nКейс: ${esc(w.caseName)}`, [[btn('✅ Выдал', 'wdone:' + id, 'success')]]);
  }

  async function give(u, id) {
    if (!(await isAdmin(u.tgId))) throw new Fail('Только для админа');
    const w = await getWin(id);
    if (!w || w.status === 'done') return;
    await put('win/' + id, { ...w, status: 'done' });
    await send(w.tgId, `🎁 Твой приз «${esc(w.prize)}» выдан.`);
  }

  // Buyer and seller both get chips when an order is finished. The order id makes it happen once.
  async function reward(o) {
    const n = Math.floor(o.price * CHIPS_PER_UAH);
    if (o.test || !n) return;
    for (const id of new Set([o.tgId, o.seller].filter(Boolean))) {
      const done = await change(id, (w) => {
        if (w.credited.includes(o.id)) return null;
        w.credited = [...w.credited, o.id].slice(-200);
        w.chips += n;
        return w;
      });
      if (done) await send(id, `🪙 +${n} фишек за заказ №${o.id}. Открывай кейсы в приложении.`);
    }
  }

  async function setOdds(u, caseId, weights) {
    if (!(await isAdmin(u.tgId))) throw new Fail('Только для админа');
    const c = CASES.find((x) => x.id === caseId);
    if (!c) throw new Fail('Кейс не найден');
    const clean = {};
    for (const p of c.prizes) {
      const n = Math.round(Number(weights?.[p.id]));
      if (!(n >= 0 && n <= 1_000_000)) throw new Fail('Шанс: целое число от 0 до 1000000');
      clean[p.id] = n;
    }
    if (!Object.values(clean).some(Boolean)) throw new Fail('Хотя бы один приз должен выпадать');
    await put('odds', { ...((await get('odds')) || {}), [caseId]: clean });
  }

  async function view(u) {
    const cases = await list();
    if (!u) return { cases, chips: 0, daily: false, wins: [] };
    const admin = await isAdmin(u.tgId);
    const [w, wins] = await Promise.all([wallet(u.tgId), all('win/')]);
    return {
      cases, chips: w.chips, daily: admin || w.day !== day(),
      wins: wins.filter((x) => x.tgId === u.tgId || (admin && x.status !== 'won')).slice(0, 60).map(({ tgId, ...x }) => ({ ...x, mine: tgId === u.tgId })),
    };
  }

  return { open, claim, give, reward, setOdds, view };
}
