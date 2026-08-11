// Ручной запуск импорта воронки продаж через официальное API WB.
//
// Один кабинет:
//   node scripts/import-funnel.js 14
// Все кабинеты:
//   node scripts/import-funnel.js all

require('dotenv').config();
const pool = require('../db');
const { importFunnelForCab, importAllFunnels } = require('../wb_funnel_api');

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Использование: node scripts/import-funnel.js <cabId|all>');
    process.exit(1);
  }

  if (arg === 'all') {
    const result = await importAllFunnels(pool);
    console.log(JSON.stringify(result, null, 2));
  } else {
    const cabId = parseInt(arg, 10);
    const { rows } = await pool.query('SELECT wb_token FROM cabs WHERE id=$1', [cabId]);
    if (!rows[0] || !rows[0].wb_token) {
      console.error(`WB Analytics API ключ для кабинета ${cabId} не найден`);
      process.exit(1);
    }
    const result = await importFunnelForCab(pool, cabId, rows[0].wb_token);
    console.log(JSON.stringify(result, null, 2));
  }

  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
