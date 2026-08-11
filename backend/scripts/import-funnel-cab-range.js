require('dotenv').config();
const pool = require('../db');
const { importFunnelRange } = require('../wb_funnel_api');

async function main() {
  const cabId = parseInt(process.argv[2], 10);
  const dateFrom = process.argv[3];
  const dateTo = process.argv[4];
  if (!cabId || !dateFrom || !dateTo) {
    console.error('Использование: node scripts/import-funnel-cab-range.js <cabId> <YYYY-MM-DD> <YYYY-MM-DD>');
    process.exit(1);
  }
  const { rows } = await pool.query('SELECT wb_token FROM cabs WHERE id=$1', [cabId]);
  if (!rows[0] || !rows[0].wb_token) {
    console.error(`WB Analytics API ключ для кабинета ${cabId} не найден`);
    process.exit(1);
  }
  const result = await importFunnelRange(pool, cabId, rows[0].wb_token, dateFrom, dateTo);
  console.log(JSON.stringify(result, null, 2));
  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
