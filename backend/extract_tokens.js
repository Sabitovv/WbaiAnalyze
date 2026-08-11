const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

(async () => {
  const reqPath = process.argv[2] || '/app/funnel_request.json';
  const req = JSON.parse(fs.readFileSync(reqPath, 'utf8'));
  const sellerLk = req.headers['wb-seller-lk'];
  const authV3 = req.headers['authorizev3'];
  if (!sellerLk || !authV3) {
    console.error('Missing tokens in', reqPath);
    process.exit(1);
  }

  // Сессия лежит рядом: wb_session.json
  const dir = path.dirname(reqPath);
  const sessionPath = path.join(dir, 'wb_session.json');
  let sessionJson = null;
  try {
    sessionJson = fs.readFileSync(sessionPath, 'utf8');
  } catch (e) {
    console.error('Warning: session file not found at', sessionPath);
  }

  await pool.query('BEGIN');
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ('wb_partner_seller_lk', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
    [sellerLk]
  );
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ('wb_partner_authorize_v3', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
    [authV3]
  );
  if (sessionJson) {
    await pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('wb_partner_session', $1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
      [sessionJson]
    );
  }
  await pool.query('COMMIT');
  console.log('Tokens saved from', reqPath);
  if (sessionJson) console.log('Session saved from', sessionPath);
  await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
