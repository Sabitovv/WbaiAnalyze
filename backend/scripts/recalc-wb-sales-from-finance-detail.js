require("dotenv").config();
const pool = require("../db");
const { recalcWbSalesFromFinanceDetails } = require("../wb");

const CAB_ID = process.argv[2] ? parseInt(process.argv[2], 10) : null;
const DATE_FROM = process.argv[3] || null;
const DATE_TO = process.argv[4] || null;

async function main() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { updated, inserted, rows } = await recalcWbSalesFromFinanceDetails(client, {
      cabId: CAB_ID,
      dateFrom: DATE_FROM,
      dateTo: DATE_TO,
    });
    await client.query("COMMIT");
    console.log(`Done. Rows: ${rows}, Updated: ${updated}, Inserted: ${inserted}`);
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
