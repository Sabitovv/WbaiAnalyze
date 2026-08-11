// Импорт воронки продаж из официального API WB (категория «Аналитика»).
// Замена парсингу WB Partners (seller-content.wildberries.ru).
//
// Используемые эндпоинты:
//   POST /api/analytics/v3/sales-funnel/products
//        — агрегаты по товарам за период до 365 дней (детализация wb_partner_funnel_detail).
//   POST /api/analytics/v3/sales-funnel/grouped/history
//        — подневные агрегаты по всем карточкам, максимум за последнюю неделю
//          (wb_partner_funnel).
//
// Ограничения официального API:
//   • подневная история — только за последние 7 дней;
//   • история по отменам в подневном разрезе не отдаётся, поэтому отмены
//     за неделю распределяются по дням пропорционально сумме заказов;
//     точные отмены по дням есть только в детализации за период.
//   • лимит 3 запроса в минуту на аккаунт продавца.

const https = require('https');
const { URL } = require('url');
const { syncManagerSalesFromPartnerFunnel } = require('./managerAssignments');

const API_BASE = 'https://seller-analytics-api.wildberries.ru';

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function fmtDate(d) { return d.toISOString().split('T')[0]; }

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return fmtDate(d);
}

function today() { return fmtDate(new Date()); }

function prevPeriodFor(dateFrom, dateTo) {
  const from = new Date(dateFrom + 'T00:00:00');
  const to = new Date(dateTo + 'T00:00:00');
  const days = Math.round((to - from) / (1000 * 60 * 60 * 24)) + 1;
  const prevTo = new Date(from);
  prevTo.setDate(prevTo.getDate() - 1);
  const prevFrom = new Date(prevTo);
  prevFrom.setDate(prevFrom.getDate() - days + 1);
  return { start: fmtDate(prevFrom), end: fmtDate(prevTo) };
}

function httpPost(url, body, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = JSON.stringify(body);
    const req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        'Authorization': token,
      },
    }, (res) => {
      let text = '';
      res.on('data', chunk => text += chunk);
      res.on('end', () => {
        let parsed;
        try { parsed = JSON.parse(text); } catch { parsed = text; }
        resolve({ status: res.statusCode, data: parsed });
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

async function callApi(path, body, token) {
  await sleep(21000); // 3 запроса в минуту → минимум 20 с между запросами
  const url = API_BASE + path;
  const { status, data } = await httpPost(url, body, token);
  if (status !== 200) {
    const snippet = typeof data === 'string' ? data.slice(0, 500) : JSON.stringify(data).slice(0, 500);
    throw new Error(`WB funnel API ${status}: ${snippet}`);
  }
  return data;
}

async function fetchFunnelProducts(dateFrom, dateTo, token) {
  const all = [];
  let offset = 0;
  const limit = 1000;
  while (true) {
    const body = {
      selectedPeriod: { start: dateFrom, end: dateTo },
      pastPeriod: prevPeriodFor(dateFrom, dateTo),
      nmIds: [],
      brandNames: [],
      subjectIds: [],
      tagIds: [],
      skipDeletedNm: false,
      limit,
      offset,
    };
    const data = await callApi('/api/analytics/v3/sales-funnel/products', body, token);
    const products = (data.data && data.data.products) || [];
    all.push(...products);
    if (products.length < limit) break;
    offset += limit;
  }
  return all;
}

async function fetchFunnelHistory(dateFrom, dateTo, token) {
  // /grouped/history принимает только selectedPeriod, без pastPeriod.
  // Максимум — последние 7 дней; лимит 3 запроса/мин.
  const body = {
    selectedPeriod: { start: dateFrom, end: dateTo },
    brandNames: [],
    subjectIds: [],
    tagIds: [],
    skipDeletedNm: false,
    aggregationLevel: 'day',
  };
  const data = await callApi('/api/analytics/v3/sales-funnel/grouped/history', body, token);
  const groups = Array.isArray(data) ? data : (data.data || []);

  // Агрегируем все группы в одну таблицу по дням.
  const byDay = new Map();
  const num = (o, n) => (o && typeof o[n] === 'number' ? o[n] : 0);
  for (const g of groups) {
    for (const h of (g.history || [])) {
      const date = h.date || (h.period && h.period.start);
      if (!date) continue;
      const cur = byDay.get(date) || { date, viewCount: 0, openCount: 0, cartCount: 0, addToWishlist: 0, orderCount: 0, orderSum: 0, buyoutCount: 0, buyoutSum: 0 };
      cur.viewCount      += num(h, 'viewCount');
      cur.openCount      += num(h, 'openCount');
      cur.cartCount      += num(h, 'cartCount');
      cur.addToWishlist  += num(h, 'addToWishlist');
      cur.orderCount     += num(h, 'orderCount');
      cur.orderSum       += num(h, 'orderSum');
      cur.buyoutCount    += num(h, 'buyoutCount');
      cur.buyoutSum      += num(h, 'buyoutSum');
      byDay.set(date, cur);
    }
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function sumProducts(products) {
  const num = (o, ...names) => { for (const n of names) { if (o && typeof o[n] === 'number') return o[n]; } return 0; };
  const totals = { cancelCount: 0, cancelSum: 0, orderSum: 0 };
  for (const p of products) {
    const s = (p.statistic && p.statistic.selected) || {};
    totals.cancelCount += num(s, 'cancelCount');
    totals.cancelSum   += num(s, 'cancelSum');
    totals.orderSum    += num(s, 'orderSum');
  }
  return totals;
}

async function saveFunnelDetail(client, cabId, dateFrom, dateTo, products) {
  await client.query(
    `DELETE FROM wb_partner_funnel_detail WHERE cab_id=$1 AND date_from=$2 AND date_to=$3`,
    [cabId, dateFrom, dateTo]
  );

  const num = (o, ...names) => { for (const n of names) { if (o && typeof o[n] === 'number') return o[n]; } return 0; };
  for (const p of products) {
    const pr = p.product || {};
    const s = (p.statistic && p.statistic.selected) || {};
    await client.query(
      `INSERT INTO wb_partner_funnel_detail
         (cab_id, date_from, date_to, nm_id, vendor_code, name, brand_name, subject_name,
          view_count, open_card_count, add_to_cart_count, add_to_wishlist_count,
          order_count, order_sum, buyout_count, buyout_sum, cancel_count, cancel_sum,
          avg_price, stock_wb_qty, stock_mp_qty, raw_data)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [
        cabId, dateFrom, dateTo,
        pr.nmId || 0,
        pr.vendorCode || '',
        pr.title || '',
        pr.brandName || '',
        pr.subjectName || '',
        0, // API не отдаёт «Показы» (impressions)
        num(s, 'openCount'),
        num(s, 'cartCount'),
        num(s, 'addToWishlist'),
        num(s, 'orderCount'),
        num(s, 'orderSum'),
        num(s, 'buyoutCount'),
        num(s, 'buyoutSum'),
        num(s, 'cancelCount'),
        num(s, 'cancelSum'),
        num(s, 'avgPrice'),
        (pr.stocks && pr.stocks.wb) || 0,
        (pr.stocks && pr.stocks.mp) || 0,
        JSON.stringify(p)
      ]
    );
  }
}

async function saveFunnelDaily(client, cabId, days, totalCancels) {
  const totalOrderSum = days.reduce((a, d) => a + d.orderSum, 0);

  for (const d of days) {
    // Распределяем отмены за неделю по дням пропорционально orderSum.
    let cancelCount = 0, cancelSum = 0;
    if (totalOrderSum > 0) {
      const ratio = d.orderSum / totalOrderSum;
      cancelCount = Math.round(totalCancels.cancelCount * ratio);
      cancelSum = Math.round(totalCancels.cancelSum * ratio);
    }
    await client.query(
      `INSERT INTO wb_partner_funnel
         (cab_id, date, open_count, cart_count, order_count, order_sum,
          buyout_count, buyout_sum, cancel_count, cancel_sum, raw_data)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (cab_id, date) DO UPDATE SET
         open_count=$3, cart_count=$4, order_count=$5, order_sum=$6,
         buyout_count=$7, buyout_sum=$8, cancel_count=$9, cancel_sum=$10,
         raw_data=$11, updated_at=NOW()`,
      [cabId, d.date, d.openCount, d.cartCount, d.orderCount, d.orderSum,
       d.buyoutCount, d.buyoutSum, cancelCount, cancelSum, JSON.stringify(d)]
    );
  }
}

async function syncWbSalesFromPartnerFunnel(pool, cabId, dateFrom, dateTo) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(
      `SELECT date, order_sum, buyout_sum, cancel_sum FROM wb_partner_funnel
       WHERE cab_id=$1 AND date BETWEEN $2 AND $3`,
      [cabId, dateFrom, dateTo]
    );
    for (const row of rows) {
      // Выручка = только выкупы (buyout_sum), как в WB Partners.
      const rev = +(row.buyout_sum || 0);
      const buyout = +(row.buyout_sum || 0);
      const cancel = +(row.cancel_sum || 0);
      const { rows: existing } = await client.query(
        `SELECT cost, ads, comm, cab_comm, log_f, log_r, ret FROM wb_sales WHERE cab_id=$1 AND date=$2`,
        [cabId, row.date]
      );
      const e = existing[0] || {};
      const cost = +(e.cost || 0), ads = +(e.ads || 0), comm = +(e.comm || 0), cabComm = +(e.cab_comm || 0);
      const logF = +(e.log_f || 0), logR = +(e.log_r || 0), ret = +(e.ret || 0);
      const profit = rev - cost - ads - comm - cabComm - logF - logR - ret;
      const margin = rev > 0 ? +(profit / rev * 100).toFixed(2) : 0;
      const drr = rev > 0 ? +(ads / rev * 100).toFixed(2) : 0;
      await client.query(
        `INSERT INTO wb_sales (cab_id, date, rev, buyout, cancel, cost, ads, comm, cab_comm, log_f, log_r, ret, profit, margin, drr, source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'partner')
         ON CONFLICT (cab_id, date) DO UPDATE SET
           rev=$3, buyout=$4, cancel=$5, cost=$6, ads=$7, comm=$8, cab_comm=$9, log_f=$10, log_r=$11, ret=$12,
           profit=$13, margin=$14, drr=$15, source='partner', updated_at=NOW()`,
        [cabId, row.date, rev, buyout, cancel, cost, ads, comm, cabComm, logF, logR, ret, profit, margin, drr]
      );
    }
    console.log('WB funnel API: synced', rows.length, 'wb_sales rows for cab', cabId);
  } finally {
    client.release();
  }
}

async function importFunnelRange(pool, cabId, token, dateFrom, dateTo) {
  // 1) Детализация по товарам за произвольный период (макс. 365 дней).
  console.log(`WB funnel API: детализация кабинета ${cabId} ${dateFrom}..${dateTo}`);
  const productsDetail = await fetchFunnelProducts(dateFrom, dateTo, token);
  console.log(`WB funnel API: получено ${productsDetail.length} товаров`);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await saveFunnelDetail(client, cabId, dateFrom, dateTo, productsDetail);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  // 2) Подневные агрегаты по чанкам не более 7 дней.
  // /grouped/history и /products/history отдают данные только за последние 7 дней от текущей даты.
  const start = new Date(dateFrom + 'T00:00:00');
  const end = new Date(dateTo + 'T00:00:00');
  const historyLimit = new Date();
  historyLimit.setDate(historyLimit.getDate() - 6);
  let chunkStart = new Date(start);
  let totalDays = 0;
  while (chunkStart <= end) {
    let chunkEnd = new Date(chunkStart);
    chunkEnd.setDate(chunkEnd.getDate() + 6);
    if (chunkEnd > end) chunkEnd = new Date(end);
    if (chunkEnd < historyLimit) {
      chunkStart.setDate(chunkStart.getDate() + 7);
      continue;
    }
    if (chunkStart < historyLimit) chunkStart = new Date(historyLimit);
    const df = fmtDate(chunkStart);
    const dt = fmtDate(chunkEnd);
    console.log(`WB funnel API: подневные данные ${cabId} ${df}..${dt}`);
    const days = await fetchFunnelHistory(df, dt, token);
    console.log(`WB funnel API: получено ${days.length} дней`);
    const productsDaily = await fetchFunnelProducts(df, dt, token);
    const totalCancels = sumProducts(productsDaily);

    const client2 = await pool.connect();
    try {
      await client2.query('BEGIN');
      await saveFunnelDaily(client2, cabId, days, totalCancels);
      await client2.query('COMMIT');
    } catch (e) {
      await client2.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client2.release();
    }
    totalDays += days.length;
    chunkStart.setDate(chunkStart.getDate() + 7);
  }

  return { cabId, detail: { dateFrom, dateTo, products: productsDetail.length }, daily: { dateFrom, dateTo, days: totalDays } };
}

async function importFunnelForCab(pool, cabId, token, opts = {}) {
  const detailDays = opts.detailDays || 35;
  const dailyDays  = opts.dailyDays  || 7;

  const dateToDetail = today();
  const dateFromDetail = daysAgo(detailDays - 1);
  const dateToDaily  = today();
  const dateFromDaily = daysAgo(dailyDays - 1);

  // 1) Детализация по товарам за detailDays.
  console.log(`WB funnel API: детализация кабинета ${cabId} ${dateFromDetail}..${dateToDetail}`);
  const productsDetail = await fetchFunnelProducts(dateFromDetail, dateToDetail, token);
  console.log(`WB funnel API: получено ${productsDetail.length} товаров`);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await saveFunnelDetail(client, cabId, dateFromDetail, dateToDetail, productsDetail);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  // 2) Подневные агрегаты за последние dailyDays (максимум 7).
  // Отдельно запрашиваем /products за тот же 7-дневный период, чтобы получить
  // общие отмены за эти дни — grouped/history отмены не отдаёт.
  console.log(`WB funnel API: подневные данные кабинета ${cabId} ${dateFromDaily}..${dateToDaily}`);
  const days = await fetchFunnelHistory(dateFromDaily, dateToDaily, token);
  console.log(`WB funnel API: получено ${days.length} дней`);
  const productsDaily = await fetchFunnelProducts(dateFromDaily, dateToDaily, token);
  const totalCancels = sumProducts(productsDaily);

  const client2 = await pool.connect();
  try {
    await client2.query('BEGIN');
    await saveFunnelDaily(client2, cabId, days, totalCancels);
    await client2.query('COMMIT');
  } catch (e) {
    await client2.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client2.release();
  }

  // 3) Синхронизация с wb_sales и менеджерскими отчётами.
  // await syncWbSalesFromPartnerFunnel(pool, cabId, dateFromDaily, dateToDaily); // отключено: wb_sales должен оставаться от finance
  console.log('WB funnel API: syncWbSalesFromPartnerFunnel отключён');

  try {
    const sync = await syncManagerSalesFromPartnerFunnel(pool, cabId, dateFromDetail, dateToDetail);
    console.log('WB funnel API: synced manager sales for cab', cabId, sync);
  } catch (e) {
    console.error('WB funnel API: syncManagerSalesFromPartnerFunnel error for cab', cabId, e.message);
  }

  return { cabId, detail: { dateFrom: dateFromDetail, dateTo: dateToDetail, products: productsDetail.length }, daily: { dateFrom: dateFromDaily, dateTo: dateToDaily, days: days.length } };
}

async function importAllFunnels(pool, opts = {}) {
  const client = await pool.connect();
  let cabs = [];
  try {
    const { rows } = await client.query(
      `SELECT id, name, wb_token FROM cabs WHERE wb_token IS NOT NULL AND wb_token <> '' ORDER BY id`
    );
    cabs = rows;
  } finally {
    client.release();
  }

  if (!cabs.length) {
    console.log('WB funnel API: нет кабинетов с WB Analytics API ключом');
    return { skipped: true, reason: 'no_cabs_with_api_key' };
  }

  const results = [];
  for (const cab of cabs) {
    try {
      const r = await importFunnelForCab(pool, cab.id, cab.wb_token, opts);
      results.push({ ...r, ok: true, name: cab.name });
    } catch (e) {
      console.error(`WB funnel API: ошибка импорта кабинета ${cab.id}:`, e.message);
      results.push({ cabId: cab.id, name: cab.name, ok: false, error: e.message });
    }
  }
  return { count: cabs.length, results };
}

module.exports = { importFunnelForCab, importAllFunnels, importFunnelRange };
