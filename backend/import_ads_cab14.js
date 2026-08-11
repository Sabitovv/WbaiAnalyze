const { Pool } = require("pg");
const { importCabAds } = require("/app/wb.js");

const CAB_ID = 14;
const DATE_FROM = "2026-07-01";
const DATE_TO = "2026-08-10";

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const { rows } = await pool.query(
      "SELECT * FROM cabs WHERE id=$1 AND wb_token IS NOT NULL AND wb_token <> ''",
      [CAB_ID]
    );
    if (!rows.length) {
      console.error(`Cab ${CAB_ID} not found or no token`);
      process.exit(1);
    }
    const cab = rows[0];
    console.log(`=== Manual ads import: cab ${cab.id} ${cab.name} ${DATE_FROM}..${DATE_TO} ===`);

    const del = await pool.query(
      "DELETE FROM wb_advert_stats WHERE cab_id=$1 AND date BETWEEN $2 AND $3",
      [CAB_ID, DATE_FROM, DATE_TO]
    );
    console.log("deleted old rows", del.rowCount);

    const isKZT = String(cab.currency).toUpperCase() === "KZT";
    const result = await importCabAds(pool, cab, DATE_FROM, DATE_TO, isKZT, {
      chunkSize: 50,
      chunkPauseMs: 5000,
    });
    console.log("result", JSON.stringify(result, null, 2));
  } catch (e) {
    console.error("import error", e);
    process.exit(1);
  } finally {
    await pool.end();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
