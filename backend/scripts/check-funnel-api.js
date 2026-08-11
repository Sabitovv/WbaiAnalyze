// Проверка официального API воронки продаж WB:
//   POST https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products
// Требуется токен категории «Аналитика».
//
// Использование:
//   node scripts/check-funnel-api.js <cabId> [dateFrom] [dateTo]
// Пример:
//   node scripts/check-funnel-api.js 2 2026-08-03 2026-08-09
//
// Скрипт:
//  1) берёт токен кабинета из cabs.wb_token (fallback WB_TOKENS),
//  2) запрашивает воронку за период,
//  3) печатает структуру ответа и суммарные показатели,
//  4) сравнивает с wb_sales (импорт из Statistics API) за тот же период.

require('dotenv').config();
const https = require('https');
const { URL } = require('url');
const pool = require('../db');

const FUNNEL_URL = 'https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products';

// NB: node fetch (undici) получает ECONNRESET от этого хоста — используем https.
function httpPost(url, body, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = JSON.stringify(body);
    const req = https.request({
      hostname: u.hostname, port: 443, path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(data),
        ...headers,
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

function fmtDate(d) { return d.toISOString().split('T')[0]; }

async function getToken(cabId) {
  const { rows } = await pool.query('SELECT wb_token FROM cabs WHERE id=$1', [cabId]);
  if (rows[0] && rows[0].wb_token) return rows[0].wb_token;
  try {
    const list = JSON.parse(process.env.WB_TOKENS || '[]');
    const found = list.find(t => Number(t.cabId ?? t.cab_id) === Number(cabId));
    if (found) return found.token;
  } catch (e) { /* ignore */ }
  return null;
}

async function main() {
  const cabId = parseInt(process.argv[2], 10);
  if (!cabId) {
    console.error('Использование: node scripts/check-funnel-api.js <cabId> [dateFrom] [dateTo]');
    process.exit(1);
  }
  // По умолчанию — последние 7 полных дней (без сегодняшнего).
  let dateFrom = process.argv[3];
  let dateTo = process.argv[4];
  if (!dateFrom || !dateTo) {
    const to = new Date(); to.setDate(to.getDate() - 1);
    const from = new Date(to); from.setDate(from.getDate() - 6);
    dateFrom = fmtDate(from); dateTo = fmtDate(to);
  }

  const token = await getToken(cabId);
  if (!token) {
    console.error(`Токен для кабинета ${cabId} не найден`);
    process.exit(1);
  }
  console.log(`Кабинет ${cabId}, период ${dateFrom}..${dateTo}`);

  // pastPeriod — такой же по длине период сразу перед selectedPeriod
  // (API отклоняет пару, где past не раньше selected).
  const days = Math.round((new Date(dateTo) - new Date(dateFrom)) / 86400000) + 1;
  const pastEnd = new Date(dateFrom + 'T00:00:00'); pastEnd.setDate(pastEnd.getDate() - 1);
  const pastStart = new Date(pastEnd); pastStart.setDate(pastStart.getDate() - days + 1);

  const body = {
    selectedPeriod: { start: dateFrom, end: dateTo },
    pastPeriod: { start: fmtDate(pastStart), end: fmtDate(pastEnd) },
    nmIds: [],
    brandNames: [],
    subjectIds: [],
    tagIds: [],
    skipDeletedNm: false,
    limit: 1000,
    offset: 0,
  };

  const { status, data } = await httpPost(FUNNEL_URL, body, { 'Authorization': token });

  console.log('HTTP', status);
  if (status !== 200) {
    console.log('Ответ:', typeof data === 'string' ? data.slice(0, 1000) : JSON.stringify(data, null, 2).slice(0, 2000));
    process.exit(2);
  }

  const products = (data.data && data.data.products) || [];
  console.log('currency:', data.data && data.data.currency, '| products:', products.length);

  // Структура первого товара — чтобы увидеть реальные имена полей.
  if (products[0]) {
    console.log('\nПример product keys:', Object.keys(products[0]));
    if (products[0].product) console.log('product keys:', Object.keys(products[0].product));
    if (products[0].statistic) {
      console.log('statistic keys:', Object.keys(products[0].statistic));
      if (products[0].statistic.selected) console.log('statistic.selected:', JSON.stringify(products[0].statistic.selected, null, 2));
    }
  }

  // Суммы по выбранному периоду (поддерживаем оба варианта имён полей).
  const num = (o, ...names) => { for (const n of names) { if (o && typeof o[n] === 'number') return o[n]; } return 0; };
  const totals = { openCount: 0, cartCount: 0, orderCount: 0, orderSum: 0, buyoutCount: 0, buyoutSum: 0, cancelCount: 0, cancelSum: 0 };
  for (const p of products) {
    const s = (p.statistic && p.statistic.selected) || {};
    totals.openCount   += num(s, 'openCount');
    totals.cartCount   += num(s, 'cartCount');
    totals.orderCount  += num(s, 'orderCount');
    totals.orderSum    += num(s, 'orderSum');
    totals.buyoutCount += num(s, 'buyoutCount');
    totals.buyoutSum   += num(s, 'buyoutSum');
    totals.cancelCount += num(s, 'cancelCount');
    totals.cancelSum   += num(s, 'cancelSum');
  }
  console.log('\nИТОГО по официальному API (selectedPeriod):');
  console.table(totals);

  // Сравнение с wb_sales (импорт Statistics API) за тот же период.
  const { rows: cols } = await pool.query(
    `SELECT column_name FROM information_schema.columns WHERE table_name='wb_sales'`
  );
  const colSet = new Set(cols.map(c => c.column_name));
  const select = [
    'COUNT(*) AS days', 'SUM(rev)::float AS rev',
    colSet.has('buyout') ? 'SUM(buyout)::float AS buyout' : 'NULL AS buyout',
    colSet.has('cancel') ? 'SUM(cancel)::float AS cancel' : 'NULL AS cancel',
  ].join(', ');
  const { rows } = await pool.query(
    `SELECT ${select} FROM wb_sales WHERE cab_id=$1 AND date BETWEEN $2 AND $3`,
    [cabId, dateFrom, dateTo]
  );
  console.log('Для сравнения — wb_sales (Statistics API) за тот же период:');
  console.table(rows);

  // Детализация из парсера WB Partners, если есть.
  const hasDetail = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name='wb_partner_funnel') AS e`
  );
  if (hasDetail.rows[0].e) {
    const { rows: pf } = await pool.query(
      `SELECT COUNT(*) AS days, SUM(order_count) AS order_count, SUM(order_sum)::float AS order_sum,
              SUM(buyout_count) AS buyout_count, SUM(buyout_sum)::float AS buyout_sum,
              SUM(cancel_count) AS cancel_count, SUM(cancel_sum)::float AS cancel_sum
       FROM wb_partner_funnel WHERE cab_id=$1 AND date BETWEEN $2 AND $3`,
      [cabId, dateFrom, dateTo]
    );
    console.log('Для сравнения — wb_partner_funnel (парсер WB Partners):');
    console.table(pf);
  } else {
    console.log('Таблицы wb_partner_funnel нет — данных парсера WB Partners в этой БД нет.');
  }

  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
