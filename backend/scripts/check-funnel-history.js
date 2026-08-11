// Подневная статистика воронки по кабинету из официального API WB:
//   POST https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/grouped/history
// (карточки сгруппированы по предметам; пустые фильтры = все карточки продавца).
//
// Использование:
//   node scripts/check-funnel-history.js <cabId> [dateFrom] [dateTo]
//
// Печатает таблицу по дням — её удобно сверить с графиком
// «Аналитика → Воронка продаж» в кабинете WB Partners.

require('dotenv').config();
const https = require('https');
const { URL } = require('url');
const pool = require('../db');

const HISTORY_URL = 'https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/grouped/history';

function fmtDate(d) { return d.toISOString().split('T')[0]; }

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

async function getToken(cabId) {
  const { rows } = await pool.query('SELECT wb_token FROM cabs WHERE id=$1', [cabId]);
  if (rows[0] && rows[0].wb_token) return rows[0].wb_token;
  return null;
}

async function main() {
  const cabId = parseInt(process.argv[2], 10);
  if (!cabId) {
    console.error('Использование: node scripts/check-funnel-history.js <cabId> [dateFrom] [dateTo]');
    process.exit(1);
  }
  // Метод отдаёт максимум последнюю неделю.
  let dateFrom = process.argv[3];
  let dateTo = process.argv[4];
  if (!dateFrom || !dateTo) {
    const to = new Date(); to.setDate(to.getDate() - 1);
    const from = new Date(to); from.setDate(from.getDate() - 6);
    dateFrom = fmtDate(from); dateTo = fmtDate(to);
  }

  const token = await getToken(cabId);
  if (!token) { console.error(`Токен для кабинета ${cabId} не найден`); process.exit(1); }
  console.log(`Кабинет ${cabId}, период ${dateFrom}..${dateTo}`);

  const body = {
    selectedPeriod: { start: dateFrom, end: dateTo },
    pastPeriod: { start: dateFrom, end: dateTo },
    brandNames: [],
    subjectIds: [],
    tagIds: [],
    skipDeletedNm: false,
    aggregationLevel: 'day',
  };

  const { status, data } = await httpPost(HISTORY_URL, body, { 'Authorization': token });
  console.log('HTTP', status);
  if (status !== 200) {
    console.log('Ответ:', typeof data === 'string' ? data.slice(0, 1000) : JSON.stringify(data, null, 2).slice(0, 2000));
    process.exit(2);
  }

  // Ответ — массив групп { group: {...}, history: [...] } либо объект. Смотрим структуру.
  const groups = Array.isArray(data) ? data : (data.data || []);
  if (!groups.length) {
    console.log('Пустой ответ. Raw:', JSON.stringify(data).slice(0, 500));
    process.exit(0);
  }
  console.log('group keys:', Object.keys(groups[0]));
  const sample = groups[0].history && groups[0].history[0];
  if (sample) console.log('history item:', JSON.stringify(sample, null, 1).slice(0, 800));

  // Агрегируем все группы в одну таблицу по дням.
  const num = (o, n) => (o && typeof o[n] === 'number' ? o[n] : 0);
  const byDay = new Map();
  for (const g of groups) {
    for (const h of (g.history || [])) {
      const date = h.date || (h.period && h.period.start) || '';
      const cur = byDay.get(date) || { date, openCount: 0, cartCount: 0, orderCount: 0, orderSum: 0, buyoutCount: 0, buyoutSum: 0, cancelCount: 0, cancelSum: 0 };
      cur.openCount   += num(h, 'openCount');
      cur.cartCount   += num(h, 'cartCount');
      cur.orderCount  += num(h, 'orderCount');
      cur.orderSum    += num(h, 'orderSum');
      cur.buyoutCount += num(h, 'buyoutCount');
      cur.buyoutSum   += num(h, 'buyoutSum');
      cur.cancelCount += num(h, 'cancelCount');
      cur.cancelSum   += num(h, 'cancelSum');
      byDay.set(date, cur);
    }
  }
  const days = [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
  console.log('\nИТОГО по дням (все группы, официальный API):');
  console.table(days);

  // Сравнение с wb_sales по дням.
  const { rows } = await pool.query(
    `SELECT date::text, rev::float FROM wb_sales WHERE cab_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date`,
    [cabId, dateFrom, dateTo]
  );
  console.log('wb_sales (Statistics API) по дням:');
  console.table(rows);

  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
