require("dotenv").config();
const pool = require("../db");
const { fetchSalesReportsList, fetchSalesReportsDetailedByReportId, persistSalesReportsDetailed, getCabToken } = require("../wb");

const dateFrom = process.argv[2] || "2026-07-01";
const dateTo = process.argv[3] || "2026-08-05";
const REQUEST_DELAY_MS = parseInt(process.argv[4], 10) || 60000;
const CONCURRENCY = parseInt(process.argv[5], 10) || 3;

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

class Semaphore {
  constructor(max) {
    this.max = max;
    this.queue = [];
    this.current = 0;
  }
  async acquire() {
    if (this.current < this.max) {
      this.current++;
      return;
    }
    await new Promise(resolve => this.queue.push(resolve));
    this.current++;
  }
  release() {
    this.current--;
    if (this.queue.length) {
      const next = this.queue.shift();
      next();
    }
  }
}

async function importCab(cab) {
  console.log(`[finance-daily] start cab ${cab.id} (${cab.name})`);
  const token = getCabToken(cab);
  if (!token) {
    console.warn(`  cab ${cab.id} no token, skipped`);
    return { cabId: cab.id, skipped: true, reason: "no_token" };
  }

  let reports;
  try {
    reports = await fetchSalesReportsList(token, dateFrom, dateTo);
  } catch (e) {
    console.error(`  cab ${cab.id} list error: ${e.message}`);
    return { cabId: cab.id, error: e.message };
  }
  console.log(`[finance-daily] cab ${cab.id} list => ${reports.length} reports`);
  if (!reports.length) {
    return { cabId: cab.id, reports: 0, rows: 0 };
  }

  const client = await pool.connect();
  let totalRows = 0;
  try {
    for (let i = 0; i < reports.length; i++) {
      const report = reports[i];
      if (i > 0) await delay(REQUEST_DELAY_MS);
      let rows;
      let failed = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (attempt > 0) {
            console.log(`  cab ${cab.id} report ${report.reportId} retry ${attempt} after ${REQUEST_DELAY_MS}ms`);
            await delay(REQUEST_DELAY_MS);
          }
          rows = await fetchSalesReportsDetailedByReportId(token, report.reportId);
          break;
        } catch (e) {
          console.error(`  cab ${cab.id} report ${report.reportId} attempt ${attempt + 1} error: ${e.message}`);
          if (attempt === 2) failed = true;
        }
      }
      if (failed) {
        console.error(`  cab ${cab.id} report ${report.reportId} FAILED`);
        continue;
      }
      console.log(`[finance-daily] cab ${cab.id} report ${report.reportId} (${report.dateFrom}..${report.dateTo}) => ${rows.length} rows`);
      if (rows.length) {
        await persistSalesReportsDetailed(client, cab.id, rows, cab.currency);
        totalRows += rows.length;
      }
    }
  } finally {
    client.release();
  }
  console.log(`[finance-daily] cab ${cab.id} DONE => ${totalRows} rows`);
  return { cabId: cab.id, reports: reports.length, rows: totalRows };
}

async function main() {
  const { rows: cabs } = await pool.query("SELECT * FROM cabs ORDER BY id");
  console.log(`Importing finance daily details for ${cabs.length} cabs, ${dateFrom}..${dateTo}, concurrency=${CONCURRENCY}, delay=${REQUEST_DELAY_MS}ms`);
  const sem = new Semaphore(CONCURRENCY);
  const results = await Promise.all(cabs.map(async cab => {
    await sem.acquire();
    try {
      return await importCab(cab);
    } finally {
      sem.release();
    }
  }));
  const totalRows = results.reduce((sum, r) => sum + (r.rows || 0), 0);
  const errors = results.filter(r => r.error).length;
  console.log(`Done. Total rows: ${totalRows}, errors: ${errors}`);
  await pool.end();
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
