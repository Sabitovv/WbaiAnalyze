const pool = require('./db.js');
const { applyFinanceExpenses } = require('./wb.js');

(async () => {
  const client = await pool.connect();
  try {
    const { rows: cabs } = await client.query('SELECT id, name FROM cabs ORDER BY id');
    console.log('Cabs to recalc:', cabs.length);
    for (const cab of cabs) {
      try {
        await applyFinanceExpenses(client, cab.id);
        console.log('OK cab', cab.id, cab.name);
      } catch (e) {
        console.error('ERR cab', cab.id, cab.name, e.message);
      }
    }
    console.log('Recalc finished');
  } finally {
    client.release();
    await pool.end();
  }
})();
