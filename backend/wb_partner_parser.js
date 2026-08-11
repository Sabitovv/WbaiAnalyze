const pool = require('./db');
const https = require('https');
const { URL } = require('url');
const { syncManagerSalesFromPartnerFunnel } = require('./managerAssignments');

const WB_SELLER_LK = process.env.WB_SELLER_LK || '';
const AUTHORIZE_V3 = process.env.WB_AUTH_V3 || '';

const API_URL = 'https://seller-content.wildberries.ru/ns/analytics-api/content-analytics/api/v1/sales-funnel/report';

function httpPost(url, body, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = JSON.stringify(body);
    const options = {
      hostname: u.hostname, port: 443, path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...headers,
      },
    };
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          console.error(`HTTP ${res.statusCode}, body:`, body.slice(0, 500));
        }
        try { resolve(JSON.parse(body)); } catch(e) { resolve(body); }
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

function buildCookieHeader(sessionJson) {
  if (!sessionJson) return '';
  try {
    const session = JSON.parse(sessionJson);
    const parts = (session.cookies || [])
      .filter(c => c.domain && c.domain.endsWith('wildberries.ru'))
      .map(c => `${c.name}=${c.value}`);
    return parts.join('; ');
  } catch (e) {
    console.error('Failed to parse session JSON:', e.message);
    return '';
  }
}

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

async function fetchFunnel(dateFrom, dateTo, sellerLk, authV3, cookieHeader) {
  const body = {
    currentPeriod: { start: dateFrom, end: dateTo },
    subjects: [], brands: [], nms: [], tagIds: [],
    skipDeletedNm: false,
    orderBy: { field: 'orders', mode: 'desc' },
    prevPeriod: prevPeriodFor(dateFrom, dateTo),
  };

  const headers = {
    'wb-seller-lk': sellerLk,
    'authorizev3': authV3,
    'root-version': 'v1.105.3',
    'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
    'sec-ch-ua': '"Chromium";v="151", "Not=A?Brand";v="99"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Linux"',
    'referer': 'https://seller.wildberries.ru/',
    'accept-language': 'ru-RU',
    'content-type': 'application/json',
  };
  if (cookieHeader) headers['cookie'] = cookieHeader;

  return httpPost(API_URL, body, headers);
}

async function fetchAndSave(dateFrom, dateTo, cabId, sellerLk, authV3, cookieHeader) {
  console.log('Fetching', dateFrom, '..', dateTo, 'cab', cabId);
  const data = await fetchFunnel(dateFrom, dateTo, sellerLk, authV3, cookieHeader);

  if (data.error) {
    console.error('API error:', data.errorText, data);
    return null;
  }

  const byDay = data.data && data.data.chart && data.data.chart.byDay || [];
  console.log('Got', byDay.length, 'days');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (byDay.length) {
      for (const day of byDay) {
        await client.query(
          `INSERT INTO wb_partner_funnel (cab_id, date, order_count, order_sum, buyout_count, buyout_sum, cancel_count, cancel_sum, raw_data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (cab_id, date) DO UPDATE SET
             order_count=$3, order_sum=$4, buyout_count=$5, buyout_sum=$6, cancel_count=$7, cancel_sum=$8, raw_data=$9, updated_at=NOW()`,
          [cabId, day.date, day.orderCount, day.orderSum, day.buyoutCount, day.buyoutSum, day.cancelCount, day.cancelSum, JSON.stringify(day)]
        );
      }
      console.log('Saved', byDay.length, 'days for cab', cabId);
    }

    // Детализация по артикулам за период (itemsGroup из groups).
    const groups = data.data && data.data.groups || [];
    const items = [];
    for (const g of groups) {
      if (Array.isArray(g.itemsGroup)) items.push(...g.itemsGroup);
    }
    console.log('Got', items.length, 'articles');
    if (items.length) {
      await client.query(`DELETE FROM wb_partner_funnel_detail WHERE cab_id=$1 AND date_from=$2 AND date_to=$3`, [cabId, dateFrom, dateTo]);
      for (const it of items) {
        await client.query(
          `INSERT INTO wb_partner_funnel_detail
             (cab_id, date_from, date_to, nm_id, vendor_code, name, brand_name, subject_name,
              view_count, open_card_count, add_to_cart_count, add_to_wishlist_count,
              order_count, order_sum, buyout_count, buyout_sum, cancel_count, cancel_sum,
              avg_price, stock_wb_qty, stock_mp_qty, raw_data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
          [
            cabId, dateFrom, dateTo,
            it.nmId || 0,
            it.vendorCode || '',
            it.name || '',
            it.brandName || '',
            it.subjectName || '',
            (it.viewCount && it.viewCount.current) || 0,
            (it.openCard && it.openCard.current) || 0,
            (it.addToCart && it.addToCart.current) || 0,
            (it.addToWishlist && it.addToWishlist.current) || 0,
            (it.orders && it.orders.current) || 0,
            (it.ordersSum && it.ordersSum.current) || 0,
            (it.buyoutCount && it.buyoutCount.current) || 0,
            (it.buyoutSum && it.buyoutSum.current) || 0,
            (it.cancelCount && it.cancelCount.current) || 0,
            (it.cancelSum && it.cancelSum.current) || 0,
            (it.avgPrice && it.avgPrice.current) || 0,
            it.stockWbQty || 0,
            it.stockMpQty || 0,
            JSON.stringify(it)
          ]
        );
      }
      console.log('Saved', items.length, 'articles for cab', cabId);
    }

    await client.query('COMMIT');
  } catch(e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }

  await syncWbSalesFromPartnerFunnel(cabId, dateFrom, dateTo);

  try {
    const sync = await syncManagerSalesFromPartnerFunnel(pool, cabId, dateFrom, dateTo);
    console.log('Synced manager sales for cab', cabId, sync);
  } catch (e) {
    console.error('syncManagerSalesFromPartnerFunnel error for cab', cabId, e.message);
  }

  return data;
}

async function syncWbSalesFromPartnerFunnel(cabId, dateFrom, dateTo) {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(
      `SELECT date, order_sum, buyout_sum, cancel_sum FROM wb_partner_funnel
       WHERE cab_id=$1 AND date BETWEEN $2 AND $3`,
      [cabId, dateFrom, dateTo]
    );
    for (const row of rows) {
      const rev = +(row.order_sum || 0);
      const buyout = +(row.buyout_sum || 0);
      const cancel = +(row.cancel_sum || 0);
      // Try to preserve existing cost/ads/comm/logistics from wb_sales
      const { rows: existing } = await client.query(
        `SELECT cost, ads, comm, cab_comm, log_f, log_r, ret FROM wb_sales WHERE cab_id=$1 AND date=$2`,
        [cabId, row.date]
      );
      const e = existing[0] || {};
      const cost = +(e.cost || 0);
      const ads = +(e.ads || 0);
      const comm = +(e.comm || 0);
      const cabComm = +(e.cab_comm || 0);
      const logF = +(e.log_f || 0);
      const logR = +(e.log_r || 0);
      const ret = +(e.ret || 0);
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
    console.log('Synced', rows.length, 'wb_sales rows for cab', cabId);
  } catch(e) {
    console.error('syncWbSalesFromPartnerFunnel error:', e.message);
    throw e;
  } finally {
    client.release();
  }
}

async function getSetting(client, key, defaultValue) {
  const { rows } = await client.query('SELECT value FROM app_settings WHERE key=$1', [key]);
  return rows[0]?.value ?? defaultValue;
}

function fmtDate(d) {
  return d.toISOString().split('T')[0];
}

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return fmtDate(d);
}

function today() {
  return fmtDate(new Date());
}

// Импорт воронки через API для шедулера.
// Берёт токены из таблицы wb_partner_cab_tokens (одна запись на кабинет),
// запрашивает последние 35 дней (запас для догонка) для каждого кабинета.
async function importPartnerFunnelViaApi(pool) {
  const client = await pool.connect();
  let tokens = [];
  try {
    const { rows } = await client.query(
      `SELECT cab_id, wb_seller_lk, authorizev3, session_json
       FROM wb_partner_cab_tokens
       WHERE wb_seller_lk <> '' AND authorizev3 <> ''
       ORDER BY cab_id`
    );
    tokens = rows;
  } finally {
    client.release();
  }

  // Fallback на старые app_settings для плавного перехода.
  if (!tokens.length) {
    const client2 = await pool.connect();
    try {
      const cabId = parseInt(await getSetting(client2, 'partner_source_cab_id', ''), 10);
      const sellerLk = await getSetting(client2, 'wb_partner_seller_lk', '');
      const authV3 = await getSetting(client2, 'wb_partner_authorize_v3', '');
      const sessionJson = await getSetting(client2, 'wb_partner_session', '');
      if (cabId && sellerLk && authV3) {
        tokens = [{ cab_id: cabId, wb_seller_lk: sellerLk, authorizev3: authV3, session_json: sessionJson }];
      }
    } finally {
      client2.release();
    }
  }

  if (!tokens.length) {
    console.log('WB scheduler: токены WB Partners не заданы, пропускаем воронку Partners');
    return { skipped: true, reason: 'no_partner_tokens' };
  }

  const dateFrom = daysAgo(35);
  const dateTo = today();
  const results = [];

  for (const t of tokens) {
    const cookieHeader = buildCookieHeader(t.session_json);
    if (!cookieHeader) {
      console.log(`WB scheduler: пропускаем кабинет ${t.cab_id}, нет сессии`);
      results.push({ cabId: t.cab_id, skipped: true, reason: 'no_session' });
      continue;
    }
    console.log(`WB scheduler: импорт воронки Partners через API для кабинета ${t.cab_id} (${dateFrom}..${dateTo})`);
    try {
      const data = await fetchAndSave(dateFrom, dateTo, t.cab_id, t.wb_seller_lk, t.authorizev3, cookieHeader);
      results.push({ cabId: t.cab_id, dateFrom, dateTo, ok: true, data });
    } catch (e) {
      console.error(`WB scheduler: ошибка импорта Partners для кабинета ${t.cab_id}:`, e.message);
      results.push({ cabId: t.cab_id, skipped: false, error: e.message });
    }
  }

  return { dateFrom, dateTo, count: tokens.length, results };
}

if (require.main === module) {
  const dateFrom = process.argv[2] || '2026-07-01';
  const dateTo = process.argv[3] || '2026-08-08';

  (async () => {
    const client = await pool.connect();
    let cabId, sellerLk, authV3, sessionJson;
    try {
      cabId = parseInt(process.argv[4], 10) || parseInt(await getSetting(client, 'partner_source_cab_id', '1'), 10) || 1;
      sellerLk = await getSetting(client, 'wb_partner_seller_lk', WB_SELLER_LK);
      authV3 = await getSetting(client, 'wb_partner_authorize_v3', AUTHORIZE_V3);
      sessionJson = await getSetting(client, 'wb_partner_session', '');
    } finally {
      client.release();
    }
    if (!sellerLk || !authV3) {
      console.error('Не заданы токены WB Partners (wb_partner_seller_lk / wb_partner_authorize_v3)');
      process.exit(1);
    }
    const cookieHeader = buildCookieHeader(sessionJson);
    if (!cookieHeader) {
      console.error('Не задана сессия WB Partners (wb_partner_session)');
      process.exit(1);
    }
    await fetchAndSave(dateFrom, dateTo, cabId, sellerLk, authV3, cookieHeader);
    await pool.end();
  })().catch(e => { console.error(e); process.exit(1); });
}

module.exports = { fetchFunnel, fetchAndSave, importPartnerFunnelViaApi };
