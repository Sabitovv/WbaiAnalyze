const { Pool } = require("pg");
const { importCabAds } = require("/app/wb.js");

const DATE_FROM = "2026-07-01";
const DATE_TO = "2026-08-10";

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    console.log("Deleting old advert stats", DATE_FROM, "..", DATE_TO);
    const del = await pool.query(
      "DELETE FROM wb_advert_stats WHERE date BETWEEN $1 AND $2",
      [DATE_FROM, DATE_TO]
    );
    console.log("deleted rows", del.rowCount);

    const { rows: cabs } = await pool.query(
      "SELECT * FROM cabs WHERE wb_token IS NOT NULL AND wb_token <> '' ORDER BY id"
    );
    console.log("cabs to import", cabs.length);

    for (const cab of cabs) {
      console.log("\n=== cab", cab.id, cab.name, "currency", cab.currency, "===");
      try {
        const isKZT = String(cab.currency).toUpperCase() === "KZT";
        const result = await importCabAds(pool, cab, DATE_FROM, DATE_TO, isKZT, {
          chunkSize: 50,
          chunkPauseMs: 5000,
        });
        console.log("result", JSON.stringify(result, null, 2));
      } catch (e) {
        console.error("import error for cab", cab.id, e.message);
      }
    }
  } finally {
    await pool.end();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
