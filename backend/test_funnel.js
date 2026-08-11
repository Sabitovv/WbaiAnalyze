const pool = require('./db');
(async () => {
  const { rows } = await pool.query('SELECT id, name, wb_api_key FROM cabs WHERE id=14');
  const token = rows[0].wb_api_key;
  const body = JSON.stringify({selectedPeriod:{start:'2026-08-04',end:'2026-08-10'},pastPeriod:{start:'2026-07-28',end:'2026-08-03'},nmIds:[],brandNames:[],subjectIds:[],tagIds:[],skipDeletedNm:false,limit:5,offset:0});
  const res = await fetch('https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products', {method:'POST', headers:{'Authorization': token, 'Content-Type':'application/json'}, body});
  const data = await res.json();
  console.log('status', res.status, 'products', data?.data?.products?.length);
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
