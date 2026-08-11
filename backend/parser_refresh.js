const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const pool = require('./db');

const STATE_FILE = path.join(__dirname, 'wb_session.json');

async function getSetting(client, key, defaultValue) {
  const { rows } = await client.query('SELECT value FROM app_settings WHERE key=$1', [key]);
  return rows[0]?.value ?? defaultValue;
}

async function fetchAndSaveFunnel(cabId) {
  if (!fs.existsSync(STATE_FILE)) {
    console.error('No wb_session.json found! Run discover_api.js locally first.');
    process.exit(1);
  }

  console.log('Loading saved session...');
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || '/usr/bin/chromium-browser';
  const browser = await chromium.launch({
    headless: true,
    executablePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({
    storageState: STATE_FILE,
    viewport: { width: 1400, height: 900 },
    locale: 'ru-RU',
  });
  const page = await context.newPage();

  let funnelData = null;

  page.on('response', async (resp) => {
    if (resp.url().includes('sales-funnel/report')) {
      try {
        funnelData = await resp.json();
        console.log('Captured funnel data');
      } catch (e) {
        console.error('Parse error:', e.message);
      }
    }
  });

  console.log('Navigating to Partners...');
  try {
    await page.goto('https://seller.wildberries.ru/analytics/sales-funnel', {
      waitUntil: 'networkidle',
      timeout: 60000,
    });

    await page.waitForTimeout(5000);

    if (!funnelData) {
      console.error('No funnel data captured. Session may be expired.');
      await browser.close();
      process.exit(1);
    }

    await context.storageState({ path: STATE_FILE });
    console.log('Session refreshed and saved');

    const byDay = funnelData.data?.chart?.byDay || [];
    console.log('Days received:', byDay.length);

    if (!byDay.length) {
      console.log('No data for today');
      await browser.close();
      return;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const day of byDay) {
        await client.query(
          `INSERT INTO wb_partner_funnel (cab_id, date, order_count, order_sum, buyout_count, buyout_sum, cancel_count, cancel_sum, raw_data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (cab_id, date) DO UPDATE SET
             order_count=$3, order_sum=$4, buyout_count=$5, buyout_sum=$6, cancel_count=$7, cancel_sum=$8, raw_data=$9, updated_at=NOW()`,
          [cabId, day.date, day.orderCount, day.orderSum, day.buyoutCount, day.buyoutSum, day.cancelCount, day.cancelSum, JSON.stringify(day)]
        );
        console.log('  ', day.date, 'orders:', day.orderCount, 'sum:', day.orderSum);
      }
      await client.query('COMMIT');
      console.log('Saved', byDay.length, 'days to DB for cab', cabId);
    } catch (e) {
      await client.query('ROLLBACK');
      console.error('DB error:', e.message);
    } finally {
      client.release();
    }
  } catch (e) {
    console.error('Error:', e.message);
  }

  await browser.close();
}

async function main() {
  const client = await pool.connect();
  let cabId;
  try {
    cabId = parseInt(process.argv[2], 10) || parseInt(await getSetting(client, 'partner_source_cab_id', '1'), 10) || 1;
  } finally {
    client.release();
  }
  console.log('Using cabId:', cabId);
  await fetchAndSaveFunnel(cabId);
  await pool.end();
}

main().catch(e => { console.error(e); process.exit(1); });
