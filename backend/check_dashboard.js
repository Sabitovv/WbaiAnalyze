const pool = require('./db');
(async () => {
  const res = await fetch('http://localhost:3001/api/dashboard?dateFrom=2026-07-27&dateTo=2026-08-02&userId=1');
  const data = await res.json();
  console.log('totals', JSON.stringify(data.totals, null, 2));
  console.log('byCab', JSON.stringify(data.byCab?.map(c => ({name: c.cab_name, rev: c.rev, buyoutSum: c.funnel?.buyoutSum, orderSum: c.funnel?.orderSum})), null, 2));
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
