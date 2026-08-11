const pool = require('./db');
(async () => {
  const res = await fetch('http://localhost:3001/api/dashboard?dateFrom=2026-08-04&dateTo=2026-08-10&userId=1');
  const data = await res.json();
  console.log('totals', JSON.stringify(data.totals, null, 2));
  console.log('funnel', JSON.stringify(data.totals?.funnel, null, 2));
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
