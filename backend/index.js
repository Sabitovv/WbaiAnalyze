require('dotenv').config();
const express = require('express');
const cors    = require('cors');
const bcrypt  = require('bcryptjs');
const pool    = require('./db');
const wb      = require('./wb');
const managerAssignments = require('./managerAssignments');
const wbPartnerLogin = require('./wb_partner_login');
const wbPartnerCollect = require('./wb_partner_collect');
const wbFunnelApi = require('./wb_funnel_api');

wbPartnerLogin.attachPool(pool);

const app = express();
app.use(cors());
app.use(express.json());

// ── Создать таблицу user_cabs если нет ───────────────────────────────────────
pool.query(`ALTER TABLE cabs ADD COLUMN IF NOT EXISTS wb_token TEXT`).catch(e => console.error('ALTER wb_token:', e.message));
pool.query(`ALTER TABLE cabs ADD COLUMN IF NOT EXISTS wb_api_key TEXT`).catch(e => console.error('ALTER wb_api_key:', e.message));
pool.query(`ALTER TABLE cabs ADD COLUMN IF NOT EXISTS cab_type TEXT`).catch(e => console.error('ALTER cab_type:', e.message));
pool.query(`ALTER TABLE cabs ADD COLUMN IF NOT EXISTS commission NUMERIC`).catch(e => console.error('ALTER commission:', e.message));
pool.query(`ALTER TABLE cabs ADD COLUMN IF NOT EXISTS wb_store_id TEXT`).catch(e => console.error('ALTER wb_store_id:', e.message));
pool.query(`ALTER TABLE cabs ADD COLUMN IF NOT EXISTS currency TEXT`).catch(e => console.error('ALTER currency:', e.message));
pool.query(`ALTER TABLE cabs ADD COLUMN IF NOT EXISTS buyout INTEGER DEFAULT 88`);
pool.query(`
  CREATE TABLE IF NOT EXISTS user_cabs (
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    cab_id  INTEGER REFERENCES cabs(id)  ON DELETE CASCADE,
    PRIMARY KEY (user_id, cab_id)
  )
`).catch(e => console.error('user_cabs init error:', e.message));

pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS salary_pct NUMERIC DEFAULT 0`)
  .catch(e => console.error('salary_pct init error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS teams (
  id   SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
)`).catch(e => console.error('teams init error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS team_members (
  team_id INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, user_id)
)`).catch(e => console.error('team_members init error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS history_items (
  id         SERIAL PRIMARY KEY,
  history_id INTEGER REFERENCES history(id) ON DELETE CASCADE,
  product    TEXT,
  qty        NUMERIC DEFAULT 0,
  cost       NUMERIC DEFAULT 0,
  comm       NUMERIC DEFAULT 0
)`).catch(e => console.error('history_items init error:', e.message));

pool.query(`ALTER TABLE history ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE SET NULL`)
  .catch(e => console.error('history user_id init error:', e.message));

// Backfill user_id for existing records where it's null
pool.query(`
  UPDATE history h SET user_id = u.id
  FROM users u
  WHERE h.user_id IS NULL AND LOWER(h.user_login) = LOWER(u.login)
`).catch(e => console.error('history backfill error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS user_goals (
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  month   TEXT NOT NULL,
  goal    NUMERIC NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, month)
)`).catch(e => console.error('user_goals init error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS wb_advert_stats (
  id SERIAL PRIMARY KEY,
  cab_id INTEGER REFERENCES cabs(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  campaign_id BIGINT NOT NULL,
  campaign_name TEXT,
  campaign_type INTEGER,
  status INTEGER,
  date DATE NOT NULL,
  views INTEGER DEFAULT 0,
  clicks INTEGER DEFAULT 0,
  ctr NUMERIC DEFAULT 0,
  cpc NUMERIC DEFAULT 0,
  sum NUMERIC DEFAULT 0,
  atbs INTEGER DEFAULT 0,
  orders INTEGER DEFAULT 0,
  cr NUMERIC DEFAULT 0,
  shks INTEGER DEFAULT 0,
  sum_price NUMERIC DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(cab_id, campaign_id, date)
)`).catch(e => console.error('wb_advert_stats init error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS wb_advert_campaign_assignments (
  campaign_id BIGINT NOT NULL,
  cab_id INTEGER REFERENCES cabs(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (campaign_id, cab_id)
)`).catch(e => console.error('wb_advert_campaign_assignments init error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS wb_partner_funnel (
  id SERIAL PRIMARY KEY,
  cab_id INTEGER REFERENCES cabs(id) ON DELETE CASCADE,
  date DATE NOT NULL,
  open_count INTEGER NOT NULL DEFAULT 0,
  cart_count INTEGER NOT NULL DEFAULT 0,
  order_count INTEGER NOT NULL DEFAULT 0,
  order_sum NUMERIC NOT NULL DEFAULT 0,
  buyout_count INTEGER NOT NULL DEFAULT 0,
  buyout_sum NUMERIC NOT NULL DEFAULT 0,
  cancel_count INTEGER NOT NULL DEFAULT 0,
  cancel_sum NUMERIC NOT NULL DEFAULT 0,
  raw_data JSONB,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(cab_id, date)
)`).catch(e => console.error('wb_partner_funnel init error:', e.message));

pool.query(`ALTER TABLE wb_partner_funnel ADD COLUMN IF NOT EXISTS open_count INTEGER NOT NULL DEFAULT 0`).catch(e => console.error('ALTER wb_partner_funnel.open_count error:', e.message));
pool.query(`ALTER TABLE wb_partner_funnel ADD COLUMN IF NOT EXISTS cart_count INTEGER NOT NULL DEFAULT 0`).catch(e => console.error('ALTER wb_partner_funnel.cart_count error:', e.message));

pool.query(`ALTER TABLE wb_partner_funnel DROP CONSTRAINT IF EXISTS wb_partner_funnel_date_key`)
  .catch(e => console.error('wb_partner_funnel drop old unique error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS wb_partner_funnel_detail (
  id SERIAL PRIMARY KEY,
  cab_id INTEGER REFERENCES cabs(id) ON DELETE CASCADE,
  date_from DATE NOT NULL,
  date_to DATE NOT NULL,
  nm_id BIGINT NOT NULL,
  vendor_code TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  brand_name TEXT NOT NULL DEFAULT '',
  subject_name TEXT NOT NULL DEFAULT '',
  view_count INTEGER NOT NULL DEFAULT 0,
  open_card_count INTEGER NOT NULL DEFAULT 0,
  add_to_cart_count INTEGER NOT NULL DEFAULT 0,
  add_to_wishlist_count INTEGER NOT NULL DEFAULT 0,
  order_count INTEGER NOT NULL DEFAULT 0,
  order_sum NUMERIC NOT NULL DEFAULT 0,
  buyout_count INTEGER NOT NULL DEFAULT 0,
  buyout_sum NUMERIC NOT NULL DEFAULT 0,
  cancel_count INTEGER NOT NULL DEFAULT 0,
  cancel_sum NUMERIC NOT NULL DEFAULT 0,
  avg_price NUMERIC NOT NULL DEFAULT 0,
  stock_wb_qty INTEGER NOT NULL DEFAULT 0,
  stock_mp_qty INTEGER NOT NULL DEFAULT 0,
  raw_data JSONB,
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(cab_id, date_from, date_to, nm_id)
)`).catch(e => console.error('wb_partner_funnel_detail init error:', e.message));

pool.query(`CREATE TABLE IF NOT EXISTS wb_partner_cab_tokens (
  cab_id INTEGER PRIMARY KEY REFERENCES cabs(id) ON DELETE CASCADE,
  wb_seller_lk TEXT NOT NULL,
  authorizev3 TEXT NOT NULL,
  session_json TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
)`).catch(e => console.error('wb_partner_cab_tokens init error:', e.message));

pool.query(`ALTER TABLE wb_sales ADD COLUMN IF NOT EXISTS buyout NUMERIC DEFAULT 0`).catch(e => console.error('ALTER wb_sales.buyout error:', e.message));
pool.query(`ALTER TABLE wb_sales ADD COLUMN IF NOT EXISTS cancel NUMERIC DEFAULT 0`).catch(e => console.error('ALTER wb_sales.cancel error:', e.message));

// ── Курс RUB/KZT ─────────────────────────────────────────────────────────────
app.get('/api/rate', async (_req, res) => {
  try {
    const r = await fetch('https://open.er-api.com/v6/latest/RUB');
    const data = await r.json();
    const kzt = data.rates?.KZT;
    if (!kzt) throw new Error('No KZT rate');
    res.json({ rate: +kzt.toFixed(4), date: data.time_last_update_utc });
  } catch (e) {
    // фолбэк: ЦБ РФ XML
    try {
      const r2 = await fetch('https://www.cbr.ru/scripts/XML_daily.asp');
      const xml = await r2.text();
      const m = xml.match(/KZT[\s\S]*?<Value>([\d,]+)<\/Value>/);
      const rubPerKzt = m ? parseFloat(m[1].replace(',', '.')) : null;
      if (!rubPerKzt) throw new Error('parse fail');
      res.json({ rate: +(1 / rubPerKzt * 100).toFixed(4), date: new Date().toUTCString() });
    } catch { res.status(500).json({ error: e.message }); }
  }
});

// ── Auth ──────────────────────────────────────────────────────────────────────
app.post('/api/auth/login', async (req, res) => {
  const { login, password } = req.body;
  try {
    const { rows } = await pool.query(`SELECT * FROM users WHERE login=$1`, [login]);
    if (!rows.length) return res.status(401).json({ error: 'Неверный логин или пароль' });
    const ok = await bcrypt.compare(password, rows[0].password);
    if (!ok)  return res.status(401).json({ error: 'Неверный логин или пароль' });
    const { password: _, ...user } = rows[0];
    const { rows: cabRows } = await pool.query(
      `SELECT cab_id FROM user_cabs WHERE user_id=$1`, [user.id]
    );
    user.cab_ids = cabRows.map(r => r.cab_id);
    res.json(user);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/auth/register', async (req, res) => {
  const { login, password, name } = req.body;
  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (login, password, name, role) VALUES ($1,$2,$3,'employee') RETURNING id,login,name,role`,
      [login, hash, name]
    );
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Логин уже занят' });
    res.status(500).json({ error: e.message });
  }
});

// ── Users ─────────────────────────────────────────────────────────────────────
app.get('/api/users', async (_req, res) => {
  const { rows } = await pool.query(`SELECT id,login,name,role,created_at,salary_pct,pattern FROM users ORDER BY id`);
  const { rows: cabRows } = await pool.query(`SELECT user_id, cab_id FROM user_cabs`);
  const cabMap = {};
  cabRows.forEach(r => {
    if (!cabMap[r.user_id]) cabMap[r.user_id] = [];
    cabMap[r.user_id].push(r.cab_id);
  });
  res.json(rows.map(u => ({ ...u, cab_ids: cabMap[u.id] || [] })));
});

app.delete('/api/users/:id', async (req, res) => {
  try {
    const { rows: admins } = await pool.query(`SELECT id FROM users WHERE role='admin'`);
    const target = await pool.query(`SELECT role FROM users WHERE id=$1`, [req.params.id]);
    if (target.rows[0]?.role === 'admin' && admins.length <= 1)
      return res.status(400).json({ error: 'Нельзя удалить последнего администратора' });
    await pool.query(`DELETE FROM users WHERE id=$1`, [req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── User-Cabs назначение ──────────────────────────────────────────────────────
app.get('/api/user-cabs/:userId', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT cab_id FROM user_cabs WHERE user_id=$1`, [req.params.userId]
  );
  res.json(rows.map(r => r.cab_id));
});

app.put('/api/user-cabs/:userId', async (req, res) => {
  const userId = req.params.userId;
  const cabIds = req.body.cab_ids || [];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM user_cabs WHERE user_id=$1`, [userId]);
    for (const cabId of cabIds) {
      await client.query(
        `INSERT INTO user_cabs (user_id, cab_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [userId, cabId]
      );
    }
    await client.query('COMMIT');
    res.json({ ok: true, cab_ids: cabIds });
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: e.message });
  } finally { client.release(); }
});

// ── Catalog ───────────────────────────────────────────────────────────────────
app.get('/api/catalog', async (_req, res) => {
  const { rows } = await pool.query(`SELECT * FROM catalog ORDER BY id`);
  res.json(rows);
});

app.post('/api/catalog', async (req, res) => {
  const { name, cost, comm, w, d, h } = req.body;
  const { rows } = await pool.query(
    `INSERT INTO catalog (name,cost,comm,w,d,h) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [name, cost, comm, w, d, h]
  );
  res.json(rows[0]);
});

app.put('/api/catalog/:id', async (req, res) => {
  const { name, cost, comm, w, d, h } = req.body;
  const { rows } = await pool.query(
    `UPDATE catalog SET name=$1,cost=$2,comm=$3,w=$4,d=$5,h=$6 WHERE id=$7 RETURNING *`,
    [name, cost, comm, w, d, h, req.params.id]
  );
  res.json(rows[0]);
});

app.delete('/api/catalog/:id', async (req, res) => {
  await pool.query(`DELETE FROM catalog WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
});

app.post('/api/catalog/import-commission', async (req, res) => {
  try {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    await new Promise((resolve, reject) => { req.on('end', resolve); req.on('error', reject); });
    const buf = Buffer.concat(chunks);
    const match = /Content-Type:[^\r\n]*\s([\s\S]*?)------/.exec(buf.toString('latin1'));
    if (!match) return res.status(400).json({ error: 'Файл не распознан' });
    const body = match[1];
    const headerEnd = body.indexOf('\r\n\r\n');
    if (headerEnd < 0) return res.status(400).json({ error: 'Неверный формат файла' });
    const fileData = Buffer.from(body.slice(headerEnd + 4).trim(), 'latin1');
    const XLSX = require('xlsx');
    const wb = XLSX.read(fileData);
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1 });
    const rates = [];
    for (const r of rows) {
      if (!r || r.length < 2) continue;
      const article = String(r[0]).replace(/[^0-9]/g, '');
      const comm = parseFloat(String(r[1]).replace(',', '.'));
      if (article && !isNaN(comm) && comm > 0) rates.push({ article, comm });
      else if (article && !isNaN(comm)) rates.push({ article, comm: 0 });
    }
    res.json({ rates, count: rates.length });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/catalog/apply-commission', async (req, res) => {
  try {
    const { rates } = req.body;
    if (!Array.isArray(rates)) return res.status(400).json({ error: 'rates должен быть массивом' });
    const client = await pool.connect();
    let updated = 0;
    try {
      await client.query('BEGIN');
      for (const r of rates) {
        if (!r.article) continue;
        const { rowCount } = await client.query(
          `UPDATE catalog SET comm=$1 WHERE article=$2`, [r.comm, r.article]
        );
        updated += rowCount;
      }
      await client.query('COMMIT');
    } catch (err) { await client.query('ROLLBACK'); throw err; }
    finally { client.release(); }
    res.json({ updated });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Cabs ─────────────────────────────────────────────────────────────────────
app.get('/api/cabs', async (_req, res) => {
  const { rows } = await pool.query(`SELECT * FROM cabs ORDER BY id`);
  res.json(rows);
});

app.post('/api/cabs', async (req, res) => {
  try {
    const { name, buyout = 88 } = req.body;
    const { rows } = await pool.query(
      `INSERT INTO cabs (name, buyout) VALUES ($1,$2) RETURNING *`, [name, buyout]
    );
    res.json(rows[0]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Уже существует' });
    res.status(500).json({ error: e.message });
  }
});

app.put('/api/cabs/:id', async (req, res) => {
  const { name, buyout, wb_token, wb_api_key, cab_type, commission, wb_store_id, currency } = req.body;
  const { rows } = await pool.query(
    `UPDATE cabs SET
       name=COALESCE($1,name),
       buyout=COALESCE($2,buyout),
       wb_token=COALESCE($3,wb_token),
       wb_api_key=COALESCE($4,wb_api_key),
       cab_type=COALESCE($5,cab_type),
       commission=COALESCE($6,commission),
       wb_store_id=COALESCE($7,wb_store_id),
       currency=COALESCE($8,currency)
     WHERE id=$9 RETURNING *`,
    [name, buyout, wb_token, wb_api_key, cab_type, commission, wb_store_id, currency, req.params.id]
  );
  res.json(rows[0]);
});

app.get('/api/cabs/:id', async (req, res) => {
  const { rows } = await pool.query(`SELECT id, name, buyout, cab_type, commission, wb_store_id, currency, created_at FROM cabs WHERE id=$1`, [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Не найден' });
  res.json(rows[0]);
});

app.delete('/api/cabs/:id', async (req, res) => {
  await pool.query(`DELETE FROM cabs WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
});

// ── History ───────────────────────────────────────────────────────────────────
app.get('/api/history', async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT h.*, COALESCE(h.user_id, u.id) AS user_id
    FROM history h
    LEFT JOIN users u ON LOWER(u.login) = LOWER(h.user_login)
    ORDER BY h.created_at DESC
  `);
  res.json(rows);
});

app.post('/api/history', async (req, res) => {
  const { date, cabinet, user_login, user_id, rev, ads, cost, comm, cab_comm, log_f, log_r, ret, profit, margin, drr, comment, items } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO history (date,cabinet,user_login,user_id,rev,ads,cost,comm,cab_comm,log_f,log_r,ret,profit,margin,drr,comment)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [date, cabinet, user_login, user_id || null, rev, ads, cost, comm, cab_comm||0, log_f, log_r, ret, profit, margin, drr, comment||'']
    );
    const histId = rows[0].id;
    if (Array.isArray(items)) {
      for (const it of items) {
        if (!it.product || !it.qty) continue;
        await client.query(
          `INSERT INTO history_items (history_id, product, qty, cost, comm) VALUES ($1,$2,$3,$4,$5)`,
          [histId, it.product, it.qty || 0, it.cost || 0, it.comm || 0]
        );
      }
    }
    await client.query('COMMIT');
    res.json(rows[0]);
  } catch (e) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.get('/api/history-items', async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT hi.*, h.date, h.cabinet, h.user_login, h.user_id
    FROM history_items hi
    JOIN history h ON h.id = hi.history_id
    ORDER BY h.date DESC
  `);
  res.json(rows);
});

app.put('/api/history/:id', async (req, res) => {
  const { date, cabinet, rev, ads, cost, comm, cab_comm, log_f, log_r, ret, profit, margin, drr, comment } = req.body;
  const { rows } = await pool.query(
    `UPDATE history SET date=$1,cabinet=$2,rev=$3,ads=$4,cost=$5,comm=$6,cab_comm=$7,log_f=$8,log_r=$9,ret=$10,profit=$11,margin=$12,drr=$13,comment=$14 WHERE id=$15 RETURNING *`,
    [date, cabinet, rev, ads, cost, comm, cab_comm||0, log_f, log_r, ret, profit, margin, drr, comment||'', req.params.id]
  );
  res.json(rows[0]);
});

app.delete('/api/history/:id', async (req, res) => {
  await pool.query(`DELETE FROM history WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
});

app.delete('/api/history', async (_req, res) => {
  await pool.query(`DELETE FROM history`);
  res.json({ ok: true });
});

// ── Teams ─────────────────────────────────────────────────────────────────────
app.get('/api/teams', async (_req, res) => {
  const { rows: teams } = await pool.query(`SELECT * FROM teams ORDER BY id`);
  const { rows: members } = await pool.query(`SELECT team_id, user_id FROM team_members`);
  const map = {};
  members.forEach(m => { if (!map[m.team_id]) map[m.team_id] = []; map[m.team_id].push(m.user_id); });
  res.json(teams.map(t => ({ ...t, member_ids: map[t.id] || [] })));
});
app.post('/api/teams', async (req, res) => {
  try {
    const { rows } = await pool.query(`INSERT INTO teams (name) VALUES ($1) RETURNING *`, [req.body.name]);
    res.json({ ...rows[0], member_ids: [] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Команда уже существует' });
    res.status(500).json({ error: e.message });
  }
});
app.delete('/api/teams/:id', async (req, res) => {
  await pool.query(`DELETE FROM teams WHERE id=$1`, [req.params.id]);
  res.json({ ok: true });
});
app.put('/api/teams/:id/members', async (req, res) => {
  const { user_ids = [] } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`DELETE FROM team_members WHERE team_id=$1`, [req.params.id]);
    for (const uid of user_ids)
      await client.query(`INSERT INTO team_members (team_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [req.params.id, uid]);
    await client.query('COMMIT');
    res.json({ ok: true, user_ids });
  } catch (e) { await client.query('ROLLBACK'); res.status(500).json({ error: e.message }); }
  finally { client.release(); }
});

// ── Change password ───────────────────────────────────────────────────────────
app.put('/api/users/:id/password', async (req, res) => {
  const { old_password, new_password } = req.body;
  try {
    const { rows } = await pool.query(`SELECT * FROM users WHERE id=$1`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Пользователь не найден' });
    const ok = await bcrypt.compare(old_password, rows[0].password);
    if (!ok) return res.status(400).json({ error: 'Неверный текущий пароль' });
    const hash = await bcrypt.hash(new_password, 10);
    await pool.query(`UPDATE users SET password=$1 WHERE id=$2`, [hash, req.params.id]);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/users/:id', async (req, res) => {
  const { name, pattern } = req.body;
  const updates = [], vals = [];
  if (name !== undefined) { updates.push(`name=$${updates.length + 1}`); vals.push(name); }
  if (pattern !== undefined) { updates.push(`pattern=$${updates.length + 1}`); vals.push(pattern); }
  if (updates.length) {
    vals.push(req.params.id);
    await pool.query(`UPDATE users SET ${updates.join(', ')} WHERE id=$${vals.length}`, vals);
  }
  res.json({ ok: true });
});

// ── Salary rate ───────────────────────────────────────────────────────────────
app.put('/api/users/:id/salary', async (req, res) => {
  const { salary_pct } = req.body;
  await pool.query(`UPDATE users SET salary_pct=$1 WHERE id=$2`, [salary_pct, req.params.id]);
  res.json({ ok: true });
});

// ── Manager reports ────────────────────────────────────────────────────────────
app.get('/api/users/report', async (req, res) => {
  try {
    const { userId, dateFrom, dateTo } = req.query;
    if (!userId) return res.status(400).json({ error: 'userId required' });
    const uid = parseInt(userId);

    // Сначала пробуем классические агрегаты (ad-share / article); если пусто — строим из WB Partners.
    const { rows: classic } = await pool.query(
      `SELECT ms.cab_id, c.name AS cab_name, ms.user_id, ms.date, ms.rev, ms.ads, ms.cost, ms.comm,
              ms.cab_comm, ms.log_f, ms.log_r, ms.ret, ms.profit, ms.margin, ms.drr
       FROM wb_manager_sales ms JOIN cabs c ON c.id=ms.cab_id
       WHERE ms.user_id=$1 AND ms.date BETWEEN $2 AND $3
       ORDER BY ms.date DESC, ms.cab_id`,
      [uid, dateFrom, dateTo]
    );
    if (classic.length) return res.json(classic);

    const rows = await managerAssignments.buildManagerReportFromPartnerFunnel(pool, {
      userId: uid, dateFrom, dateTo,
    });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/users/report-detail', async (req, res) => {
  try {
    const { userId, dateFrom, dateTo } = req.query;
    if (!userId) return res.status(400).json({ error: 'userId required' });
    const uid = parseInt(userId);

    const { rows: classic } = await pool.query(
       `SELECT d.cab_id, c.name AS cab_name, d.date, d.article, COALESCE(cat.name,d.article) AS product,
               d.subject, d.qty, d.rev, d.cost, d.comm,
               d.ads, d.profit, d.user_id
       FROM wb_manager_sales_detail d
       JOIN cabs c ON c.id=d.cab_id
       LEFT JOIN catalog cat ON cat.article=d.article AND cat.article IS NOT NULL
       WHERE d.user_id=$1 AND d.date BETWEEN $2 AND $3
       ORDER BY d.date DESC, d.cab_id, d.rev DESC`,
      [uid, dateFrom, dateTo]
    );
    if (classic.length) return res.json(classic);

    const rows = await managerAssignments.buildManagerDetailFromPartnerFunnel(pool, {
      userId: uid, dateFrom, dateTo,
    });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/users/:id/campaigns', async (req, res) => {
  try {
    const { dateFrom, dateTo } = req.query;
    const { rows } = await pool.query(
      `SELECT a.cab_id, c.name AS cab_name, a.campaign_id, a.campaign_name, COUNT(DISTINCT a.date)::int AS days,
              SUM(a.views)::bigint AS views, SUM(a.clicks)::bigint AS clicks, SUM(a.orders)::bigint AS orders,
              ROUND(SUM(a.sum)::numeric,2) AS sum
       FROM wb_advert_stats a JOIN cabs c ON c.id=a.cab_id
       WHERE a.user_id=$1 AND a.date BETWEEN $2 AND $3
       GROUP BY a.cab_id, c.name, a.campaign_id, a.campaign_name
       ORDER BY SUM(a.sum) DESC`,
      [parseInt(req.params.id), dateFrom, dateTo]
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/campaigns/unassigned', async (req, res) => {
  try {
    const { dateFrom, dateTo } = req.query;
    const { rows } = await pool.query(
      `SELECT a.cab_id, c.name AS cab_name, a.campaign_id, a.campaign_name,
              COUNT(DISTINCT a.date)::int AS days, SUM(a.views)::bigint AS views,
              SUM(a.clicks)::bigint AS clicks, SUM(a.orders)::bigint AS orders,
              ROUND(SUM(a.sum)::numeric,2) AS sum
       FROM wb_advert_stats a JOIN cabs c ON c.id=a.cab_id
       WHERE a.user_id IS NULL AND a.date BETWEEN $1 AND $2
       GROUP BY a.cab_id, c.name, a.campaign_id, a.campaign_name
       ORDER BY SUM(a.sum) DESC`,
      [dateFrom, dateTo]
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/campaigns/all', async (req, res) => {
  try {
    const { dateFrom, dateTo } = req.query;
    const { rows } = await pool.query(
      `SELECT a.cab_id, c.name AS cab_name, a.campaign_id, a.campaign_name,
              COALESCE(ca.user_id, a.user_id) AS user_id,
              ca.user_id AS manual_user_id,
              COUNT(DISTINCT a.date)::int AS days,
              SUM(a.views)::bigint AS views,
              SUM(a.clicks)::bigint AS clicks,
              SUM(a.orders)::bigint AS orders,
              ROUND(SUM(a.sum)::numeric,2) AS sum
       FROM wb_advert_stats a
       JOIN cabs c ON c.id=a.cab_id
       LEFT JOIN wb_advert_campaign_assignments ca
         ON ca.campaign_id=a.campaign_id AND ca.cab_id=a.cab_id
       WHERE a.date BETWEEN $1 AND $2
       GROUP BY a.cab_id, c.name, a.campaign_id, a.campaign_name, ca.user_id, a.user_id
       ORDER BY SUM(a.sum) DESC`,
      [dateFrom, dateTo]
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/campaign-assignments', async (req, res) => {
  try {
    const { campaignId, cabId, userId } = req.body;
    if (!campaignId || !cabId || !userId) {
      return res.status(400).json({ error: 'campaignId, cabId, userId required' });
    }
    await pool.query(
      `INSERT INTO wb_advert_campaign_assignments (campaign_id, cab_id, user_id, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (campaign_id, cab_id) DO UPDATE SET user_id=$3, updated_at=NOW()`,
      [campaignId, cabId, userId]
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/campaign-assignments/:campaignId/:cabId', async (req, res) => {
  try {
    await pool.query(
      `DELETE FROM wb_advert_campaign_assignments WHERE campaign_id=$1 AND cab_id=$2`,
      [req.params.campaignId, req.params.cabId]
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── User Goals (планы на месяц) ───────────────────────────────────────────────
app.get('/api/user-goals', async (req, res) => {
  try {
    const month = req.query.month || new Date().toISOString().slice(0, 7);
    const { rows } = await pool.query(
      `SELECT user_id, month, goal FROM user_goals WHERE month=$1`, [month]
    );
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/user-goals/:userId/:month', async (req, res) => {
  try {
    const { goal } = req.body;
    await pool.query(
      `INSERT INTO user_goals (user_id, month, goal) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, month) DO UPDATE SET goal=$3`,
      [req.params.userId, req.params.month, goal]
    );
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// ── Дашборд и отчёты ────────────────────────────────────────────────────────
function parseDateRange(req) {
  let { dateFrom, dateTo } = req.query;
  if (!dateFrom || !dateTo) {
    const to = new Date();
    const from = new Date();
    from.setDate(from.getDate() - 6);
    dateTo = to.toISOString().split('T')[0];
    dateFrom = from.toISOString().split('T')[0];
  }
  return { dateFrom, dateTo };
}

async function getFinanceCosts(dateFrom, dateTo, cabId) {
  const p = [dateFrom, dateTo];
  let f = '';
  if (cabId && cabId !== 'all') { p.push(parseInt(cabId)); f = `AND fr.cab_id=$${p.length}`; }
  const { rows } = await pool.query(
    `SELECT fr.cab_id, fr.date_from, fr.date_to, UPPER(COALESCE(c.currency,'RUB')) AS currency,
            SUM(fr.retail_amount)::float AS retail,
            SUM(fr.delivery_service)::float AS dlv, SUM(fr.paid_storage)::float AS st,
            SUM(fr.paid_acceptance)::float AS accept, SUM(fr.penalty)::float AS pen,
            SUM(fr.deduction)::float AS ded
     FROM wb_finance_reports fr
     JOIN cabs c ON c.id=fr.cab_id
     WHERE fr.date_from <= $2 AND fr.date_to >= $1 ${f}
     GROUP BY fr.cab_id, fr.date_from, fr.date_to, c.currency`, p);
  return rows;
}

async function applyFinanceToRows(rows, fnRows) {
  if (!fnRows || !fnRows.length || !rows.length) return;
  const hasNonKzt = fnRows.some(f => String(f.currency || 'RUB').toUpperCase() !== 'KZT');
  const rate = hasNonKzt ? await wb.fetchRate() : 1;
  const totals = { retail: 0, dlv: 0, st: 0, accept: 0, pen: 0, ded: 0 };
  fnRows.forEach(f => {
    const k = String(f.currency || 'RUB').toUpperCase() === 'KZT' ? 1 : rate;
    totals.retail += +f.retail * k; totals.dlv += +f.dlv * k; totals.st += +f.st * k;
    totals.accept += +f.accept * k; totals.pen += +f.pen * k; totals.ded += +f.ded * k;
  });
  const totalRev = rows.reduce((s, r) => s + (+r.rev || 0), 0);
  if (totalRev <= 0) return;
  rows.forEach(row => {
    const share = (+row.rev || 0) / totalRev;
    if (share <= 0) return;
    // Always scale rev to match finance report retail_amount
    if (totals.retail > 0) {
      row.rev = +((+row.rev || 0) * totals.retail / totalRev).toFixed(2);
    }
    // Set finance costs (log_f/storage/etc.) and adjust profit — this runs when
    // applyFinanceExpenses has NOT already updated wb_sales (e.g. API-only path)
    row.log_f = +((+row.log_f || 0) + totals.dlv * share).toFixed(2);
    row.storage = +((+row.storage || 0) + totals.st * share).toFixed(2);
    row.acceptance = +((+row.acceptance || 0) + totals.accept * share).toFixed(2);
    row.penalties = +((+row.penalties || 0) + totals.pen * share).toFixed(2);
    row.other_deductions = +((+row.other_deductions || 0) + totals.ded * share).toFixed(2);
    const extra = (parseFloat(row.storage)||0) + (parseFloat(row.penalties)||0) + (parseFloat(row.other_deductions)||0) + (parseFloat(row.acceptance)||0);
    row.profit = +((+row.profit || 0) - extra).toFixed(2);
  });
}

app.get('/api/settings', async (_req, res) => {
  try {
    const { rows } = await pool.query('SELECT key, value FROM app_settings');
    res.json(Object.fromEntries(rows.map(r => [r.key, r.value])));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/settings', async (req, res) => {
  try {
    const { buyout_days } = req.body;
    if (buyout_days !== undefined) {
      await pool.query(`INSERT INTO app_settings (key, value) VALUES ('buyout_days', $1) ON CONFLICT (key) DO UPDATE SET value=$1`, [String(buyout_days)]);
    }
    const { rows } = await pool.query('SELECT key, value FROM app_settings');
    res.json(Object.fromEntries(rows.map(r => [r.key, r.value])));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/dashboard', async (req, res) => {
  try {
    const { dateFrom, dateTo } = parseDateRange(req);
    const userId = req.query.userId ? parseInt(req.query.userId, 10) : null;
    const cabIdRaw = req.query.cabId;
    const cabId = cabIdRaw && cabIdRaw !== 'all' ? parseInt(cabIdRaw, 10) : null;

    let userIdFilter = null;
    if (userId) {
      const { rows: u } = await pool.query('SELECT role FROM users WHERE id=$1', [userId]);
      if (u.length && u[0].role !== 'admin') userIdFilter = userId;
    }

    // builds SQL filter for a given table alias (empty alias = column without prefix)
    function buildCabFilter(alias = '') {
      const prefix = alias ? `${alias}.` : '';
      const conds = [];
      let idx = 3; // $1/$2 are the date bounds
      if (userIdFilter) {
        conds.push(`${prefix}cab_id IN (SELECT cab_id FROM user_cabs WHERE user_id=$${idx})`);
        idx++;
      }
      if (cabId) {
        conds.push(`${prefix}cab_id=$${idx}`);
        idx++;
      }
      return conds.length ? 'AND ' + conds.join(' AND ') : '';
    }

    const partnerCabFilter = buildCabFilter('pf');
    const dailyCabFilter = buildCabFilter('fd');
    const finCabFilter = buildCabFilter('fr');
    const cabFilter = buildCabFilter('a');
    const salesCabFilter = buildCabFilter('ws');

    const params = [dateFrom, dateTo];
    const partnerP = [dateFrom, dateTo];
    const dailyP = [dateFrom, dateTo];
    const finP = [dateFrom, dateTo];
    if (userIdFilter) { params.push(userIdFilter); partnerP.push(userIdFilter); dailyP.push(userIdFilter); finP.push(userIdFilter); }
    if (cabId) { params.push(cabId); partnerP.push(cabId); dailyP.push(cabId); finP.push(cabId); }

    // Revenue, qty and returns from WB Partners funnel
    const { rows: partnerRev } = await pool.query(
      `SELECT pf.cab_id, UPPER(COALESCE(c.currency,'RUB')) AS currency,
              SUM(pf.buyout_sum)::float AS rev,
              MIN(pf.date)::text AS actual_from,
              MAX(pf.date)::text AS actual_to
       FROM wb_partner_funnel pf
       JOIN cabs c ON c.id=pf.cab_id
       WHERE pf.date BETWEEN $1 AND $2 ${partnerCabFilter}
       GROUP BY pf.cab_id, c.currency`, partnerP);

    const hasNonKzt = partnerRev.some(r => r.currency !== 'KZT');
    const rate = hasNonKzt ? await wb.fetchRate() : 1;

    const rev = partnerRev.reduce((a, r) => a + (r.rev || 0) * (r.currency === 'KZT' ? 1 : rate), 0);
    const actualFrom = partnerRev.length
      ? partnerRev.reduce((a, r) => (a && a < r.actual_from ? a : r.actual_from), partnerRev[0].actual_from)
      : dateFrom;
    const actualTo = partnerRev.length
      ? partnerRev.reduce((a, r) => (a && a > r.actual_to ? a : r.actual_to), partnerRev[0].actual_to)
      : dateTo;

    // Commission from finance API: sales commission from daily details, fallback to finance_reports.commission_amount
    const { rows: commRows } = await pool.query(
      `SELECT cab_id, SUM(ABS(ppvz_sales_commission))::float AS comm
       FROM wb_finance_daily_details fd
       WHERE fd.date BETWEEN $1 AND $2 ${dailyCabFilter}
       GROUP BY cab_id`, dailyP);

    const { rows: commFallbackRows } = await pool.query(
      `SELECT cab_id, SUM(commission_amount)::float AS comm
       FROM wb_finance_reports fr
       WHERE fr.date_to >= $1 AND fr.date_from <= $2 ${finCabFilter}
       GROUP BY cab_id`, finP);

    const commMap = new Map();
    for (const r of commRows) commMap.set(r.cab_id, r.comm || 0);
    for (const r of commFallbackRows) if (!commMap.has(r.cab_id)) commMap.set(r.cab_id, r.comm || 0);
    const totalComm = Array.from(commMap.values()).reduce((a, v) => a + v, 0);

    // Ads from WB Advert API
    const { rows: exp } = await pool.query(
      `SELECT COALESCE(SUM(a.sum)::float,0) AS ads
       FROM wb_advert_stats a WHERE a.date BETWEEN $1 AND $2 ${cabFilter}`, params);
    const ads = exp[0].ads;

    // Cost from catalog via wb_sales
    const { rows: costRows } = await pool.query(
      `SELECT COALESCE(SUM(ws.cost)::float,0) AS cost, COUNT(*)::int AS days
       FROM wb_sales ws WHERE ws.date BETWEEN $1 AND $2 ${salesCabFilter}`, params);
    const cost = costRows[0].cost;

    // Returns from funnel cancel_sum
    const { rows: retRows } = await pool.query(
      `SELECT COALESCE(SUM(cancel_sum)::float,0) AS ret
       FROM wb_partner_funnel pf
       WHERE pf.date BETWEEN $1 AND $2 ${partnerCabFilter}`, partnerP);
    const ret = retRows[0].ret;

    const profit = rev - cost - ads - totalComm - ret;
    const margin = rev > 0 ? +(profit / rev * 100).toFixed(2) : 0;
    const drr = rev > 0 ? +(ads / rev * 100).toFixed(2) : 0;
    const expenses = cost + ads + totalComm + ret;

    // Per-cabinet breakdown
    const { rows: byCab } = await pool.query(
`SELECT c.id AS cab_id, c.name AS cab_name, UPPER(COALESCE(c.currency,'RUB')) AS currency,
        COALESCE(pf.rev::float,0) AS partner_rev,
        COALESCE(a.ads::float,0) AS ads,
        COALESCE(s.cost::float,0) AS cost,
        COALESCE(fd.comm::float,0) AS daily_comm,
        COALESCE(fr.comm::float,0) AS report_comm,
        COALESCE(fn.views,0) AS fn_views,
        COALESCE(fn.opens,0) AS fn_opens,
        COALESCE(fn.cart,0) AS fn_cart,
        COALESCE(fn.wishlist,0) AS fn_wishlist,
        COALESCE(fn.orders,0) AS fn_orders,
        COALESCE(fn.order_sum,0) AS fn_order_sum,
        COALESCE(fn.buyouts,0) AS fn_buyouts,
        COALESCE(fn.buyout_sum,0) AS fn_buyout_sum,
        COALESCE(fn.cancels,0) AS fn_cancels,
        COALESCE(fn.cancel_sum,0) AS fn_cancel_sum
       FROM cabs c
       LEFT JOIN (SELECT cab_id, SUM(buyout_sum)::float AS rev FROM wb_partner_funnel WHERE date BETWEEN $1 AND $2 ${partnerCabFilter.replace(/pf\./g,'')} GROUP BY cab_id) pf ON pf.cab_id = c.id
       LEFT JOIN (SELECT cab_id, SUM(sum)::float AS ads FROM wb_advert_stats a WHERE a.date BETWEEN $1 AND $2 ${cabFilter} GROUP BY cab_id) a ON a.cab_id = c.id
       LEFT JOIN (SELECT cab_id, SUM(cost)::float AS cost FROM wb_sales ws WHERE ws.date BETWEEN $1 AND $2 ${salesCabFilter} GROUP BY cab_id) s ON s.cab_id = c.id
       LEFT JOIN (SELECT cab_id, SUM(ABS(ppvz_sales_commission))::float AS comm FROM wb_finance_daily_details fd WHERE fd.date BETWEEN $1 AND $2 ${dailyCabFilter} GROUP BY cab_id) fd ON fd.cab_id = c.id
       LEFT JOIN (SELECT cab_id, SUM(commission_amount)::float AS comm FROM wb_finance_reports fr WHERE fr.date_to >= $1 AND fr.date_from <= $2 ${finCabFilter} GROUP BY cab_id) fr ON fr.cab_id = c.id
       LEFT JOIN (SELECT cab_id,
                    COALESCE(SUM((raw_data->>'viewCount')::int),0) AS views,
                    COALESCE(SUM((raw_data->>'openCardCount')::int), SUM((raw_data->>'openCount')::int), 0) AS opens,
                    COALESCE(SUM((raw_data->>'addToCartCount')::int), SUM((raw_data->>'cartCount')::int), 0) AS cart,
                    COALESCE(SUM((raw_data->>'addToWishlistCount')::int),0) AS wishlist,
                    SUM(order_count) AS orders,
                    SUM(order_sum)::float AS order_sum,
                    SUM(buyout_count) AS buyouts,
                    SUM(buyout_sum)::float AS buyout_sum,
                    SUM(cancel_count) AS cancels,
                    SUM(cancel_sum)::float AS cancel_sum
             FROM wb_partner_funnel
             WHERE date BETWEEN $1 AND $2 ${partnerCabFilter.replace(/pf\./g,'')}
             GROUP BY cab_id) fn ON fn.cab_id = c.id
       WHERE pf.rev IS NOT NULL
       ORDER BY pf.rev DESC`, partnerP);

    for (const r of byCab) {
      const k = r.currency === 'KZT' ? 1 : rate;
      r.rev = +((r.partner_rev || 0) * k).toFixed(2);
      r.source = 'partner';
      r.ads = +(r.ads || 0).toFixed(2);
      r.cost = +(r.cost || 0).toFixed(2);
      r.ret = +((r.fn_cancel_sum || 0) * k).toFixed(2);
      r.comm = +((r.daily_comm || r.report_comm || 0) * k).toFixed(2);
      const nr = r.rev || 0;
      r.profit = +(nr - r.cost - r.ads - r.comm - r.ret).toFixed(2);
      r.expenses = +(r.cost + r.ads + r.comm + r.ret).toFixed(2);
      r.margin = nr > 0 ? +(r.profit / nr * 100).toFixed(2) : 0;
      r.drr = nr > 0 ? +(r.ads / nr * 100).toFixed(2) : 0;

      r.funnel = {
        views: +(r.fn_views || 0),
        opens: +(r.fn_opens || 0),
        ctr: +(r.fn_views || 0) > 0 ? +((r.fn_opens / r.fn_views) * 100).toFixed(2) : 0,
        cart: +(r.fn_cart || 0),
        cartConv: +(r.fn_opens || 0) > 0 ? +((r.fn_cart / r.fn_opens) * 100).toFixed(2) : 0,
        wishlist: +(r.fn_wishlist || 0),
        orders: +(r.fn_orders || 0),
        orderSum: +((r.fn_order_sum || 0) * k).toFixed(2),
        orderConv: +(r.fn_cart || 0) > 0 ? +((r.fn_orders / r.fn_cart) * 100).toFixed(2) : 0,
        buyouts: +(r.fn_buyouts || 0),
        buyoutSum: +((r.fn_buyout_sum || 0) * k).toFixed(2),
        cancels: +(r.fn_cancels || 0),
        cancelSum: +((r.fn_cancel_sum || 0) * k).toFixed(2),
        buyoutPct: (+(r.fn_buyouts || 0) + +(r.fn_cancels || 0)) > 0 ? +((+(r.fn_buyouts || 0) / (+(r.fn_buyouts || 0) + +(r.fn_cancels || 0))) * 100).toFixed(2) : 0,
      };
      delete r.fn_views; delete r.fn_opens; delete r.fn_cart; delete r.fn_wishlist;
      delete r.fn_orders; delete r.fn_order_sum; delete r.fn_buyouts; delete r.fn_buyout_sum;
      delete r.fn_cancels; delete r.fn_cancel_sum;
      delete r.partner_rev; delete r.daily_comm; delete r.report_comm;
    }

    // Daily breakdown: revenue from partner funnel, cost from wb_sales, ads from advert_stats
    const { rows: byDayRaw } = await pool.query(
      `WITH days AS (
         SELECT generate_series($1::date, $2::date, '1 day'::interval)::date AS date
       ),
       rev AS (
         SELECT pf.date AS date, SUM(pf.buyout_sum)::float AS rev, UPPER(COALESCE(c.currency,'RUB')) AS currency
         FROM wb_partner_funnel pf
         JOIN cabs c ON c.id = pf.cab_id
         WHERE pf.date BETWEEN $1 AND $2 ${partnerCabFilter}
         GROUP BY pf.date, c.currency
       ),
       cost AS (
         SELECT ws.date AS date, SUM(ws.cost)::float AS cost
         FROM wb_sales ws
         WHERE ws.date BETWEEN $1 AND $2 ${salesCabFilter}
         GROUP BY ws.date
       ),
       ads AS (
         SELECT a.date AS date, SUM(a.sum)::float AS ads
         FROM wb_advert_stats a
         WHERE a.date BETWEEN $1 AND $2 ${cabFilter}
         GROUP BY a.date
       )
       SELECT d.date::text AS date, r.rev, r.currency, c.cost, a.ads
       FROM days d
       LEFT JOIN rev r ON r.date = d.date
       LEFT JOIN cost c ON c.date = d.date
       LEFT JOIN ads a ON a.date = d.date
       ORDER BY d.date`,
      partnerP
    );

    const byDayMap = new Map();
    for (const row of byDayRaw) {
      if (!byDayMap.has(row.date)) {
        byDayMap.set(row.date, { date: row.date, rev: 0, cost: +(row.cost || 0), ads: +(row.ads || 0) });
      }
      const d = byDayMap.get(row.date);
      if (row.rev) {
        const k = row.currency === 'KZT' ? 1 : rate;
        d.rev += row.rev * k;
      }
    }
    const byDay = Array.from(byDayMap.values()).map(d => {
      d.rev = +d.rev.toFixed(2);
      d.cost = +d.cost.toFixed(2);
      d.ads = +d.ads.toFixed(2);
      d.expenses = +(d.cost + d.ads).toFixed(2);
      d.profit = +(d.rev - d.cost - d.ads).toFixed(2);
      d.margin = d.rev > 0 ? +(d.profit / d.rev * 100).toFixed(2) : 0;
      d.drr = d.rev > 0 ? +(d.ads / d.rev * 100).toFixed(2) : 0;
      return d;
    });

    // Funnel totals across selected cabinets/period (converted to KZT)
    const { rows: funnelTotalRows } = await pool.query(
      `SELECT UPPER(COALESCE(c.currency,'RUB')) AS currency,
        COALESCE(SUM((raw_data->>'viewCount')::int),0) AS views,
        COALESCE(SUM((raw_data->>'openCardCount')::int), SUM((raw_data->>'openCount')::int), 0) AS opens,
        COALESCE(SUM((raw_data->>'addToCartCount')::int), SUM((raw_data->>'cartCount')::int), 0) AS cart,
        COALESCE(SUM((raw_data->>'addToWishlistCount')::int),0) AS wishlist,
        COALESCE(SUM(order_count),0) AS orders,
        COALESCE(SUM(order_sum),0) AS order_sum,
        COALESCE(SUM(buyout_count),0) AS buyouts,
        COALESCE(SUM(buyout_sum),0) AS buyout_sum,
        COALESCE(SUM(cancel_count),0) AS cancels,
        COALESCE(SUM(cancel_sum),0) AS cancel_sum
       FROM wb_partner_funnel pf
       JOIN cabs c ON c.id=pf.cab_id
       WHERE pf.date BETWEEN $1 AND $2 ${partnerCabFilter}
       GROUP BY c.currency`,
      partnerP
    );
    const funnelTotals = funnelTotalRows.reduce((acc, ft) => {
      const k = ft.currency === 'KZT' ? 1 : rate;
      acc.views += +(ft.views || 0);
      acc.opens += +(ft.opens || 0);
      acc.cart += +(ft.cart || 0);
      acc.wishlist += +(ft.wishlist || 0);
      acc.orders += +(ft.orders || 0);
      acc.orderSum += +(ft.order_sum || 0) * k;
      acc.buyouts += +(ft.buyouts || 0);
      acc.buyoutSum += +(ft.buyout_sum || 0) * k;
      acc.cancels += +(ft.cancels || 0);
      acc.cancelSum += +(ft.cancel_sum || 0) * k;
      return acc;
    }, { views:0, opens:0, cart:0, wishlist:0, orders:0, orderSum:0, buyouts:0, buyoutSum:0, cancels:0, cancelSum:0 });
    const fnViews = funnelTotals.views;
    const fnOpens = funnelTotals.opens;
    const fnCart = funnelTotals.cart;
    const fnOrders = funnelTotals.orders;
    const fnBuyouts = funnelTotals.buyouts;
    funnelTotals.ctr = fnViews > 0 ? +((fnOpens / fnViews) * 100).toFixed(2) : 0;
    funnelTotals.cartConv = fnOpens > 0 ? +((fnCart / fnOpens) * 100).toFixed(2) : 0;
    funnelTotals.orderSum = +funnelTotals.orderSum.toFixed(2);
    funnelTotals.orderConv = fnCart > 0 ? +((fnOrders / fnCart) * 100).toFixed(2) : 0;
    funnelTotals.buyoutSum = +funnelTotals.buyoutSum.toFixed(2);
    funnelTotals.cancelSum = +funnelTotals.cancelSum.toFixed(2);
    funnelTotals.buyoutPct = (fnBuyouts + funnelTotals.cancels) > 0 ? +((fnBuyouts / (fnBuyouts + funnelTotals.cancels)) * 100).toFixed(2) : 0;

    res.json({
      period: { dateFrom, dateTo, actualFrom: actualFrom || dateFrom, actualTo: actualTo || dateTo },
      totals: {
        rev: +rev.toFixed(2),
        cost: +cost.toFixed(2),
        ads: +ads.toFixed(2),
        comm: +totalComm.toFixed(2),
        ret: +ret.toFixed(2),
        profit: +profit.toFixed(2),
        expenses: +expenses.toFixed(2),
        margin, drr,
        qty: costRows[0].days,
        funnel: funnelTotals
      },
      byCab,
      byDay
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/reports/daily', async (req, res) => {
  try {
    const { dateFrom, dateTo } = parseDateRange(req);
    const cabId = req.query.cabId;
    const params = [dateFrom, dateTo];
    let cabF = '', cabF2 = '';
    if (cabId && cabId !== 'all') { params.push(parseInt(cabId)); cabF = 'AND d.cab_id=$3'; cabF2 = 'AND ws.cab_id=$3'; }
    const { rows } = await pool.query(`WITH q AS (
      SELECT DISTINCT ON (d.cab_id,d.date,d.article) d.cab_id,d.date,d.article,d.qty
      FROM wb_manager_sales_detail d WHERE d.date BETWEEN $1 AND $2 ${cabF} AND BTRIM(d.article)<>''
        AND (COALESCE(d.rev,0)<>0 OR COALESCE(d.cost,0)<>0 OR COALESCE(d.comm,0)<>0 OR COALESCE(d.ads,0)<>0 OR COALESCE(d.profit,0)<>0)
      ORDER BY d.cab_id,d.date,d.article,(d.user_id IS NULL),d.updated_at DESC,d.id DESC
    ), q2 AS (SELECT cab_id,date,SUM(qty) AS qty FROM q GROUP BY cab_id,date),
    s AS (SELECT ws.cab_id,ws.date,SUM(ws.rev)AS rev,SUM(ws.cost)AS cost,SUM(ws.comm)AS comm,SUM(ws.ads)AS ads,
      SUM(ws.cab_comm)AS cab_comm,SUM(ws.log_f)AS log_f,SUM(ws.log_r)AS log_r,
      SUM(CASE WHEN COALESCE(ws.ret,0)<>0 THEN ws.ret ELSE GREATEST(ws.rev-ws.profit-ws.cost-ws.ads-ws.comm-ws.cab_comm-ws.log_f-ws.log_r,0) END)AS ret,
      SUM(ws.profit)AS profit FROM wb_sales ws WHERE ws.date BETWEEN $1 AND $2 ${cabF2} GROUP BY cab_id,date)
    SELECT TO_CHAR(s.date,'YYYY-MM-DD') AS date,COALESCE(SUM(q2.qty),0)::float AS qty,
      SUM(s.rev)::float AS rev,SUM(s.cost)::float AS cost,SUM(s.comm)::float AS comm,SUM(s.ads)::float AS ads,
      SUM(s.cab_comm)::float AS cab_comm,SUM(s.log_f)::float AS log_f,SUM(s.log_r)::float AS log_r,SUM(s.ret)::float AS ret,SUM(s.profit)::float AS profit
    FROM s LEFT JOIN q2 ON q2.cab_id=s.cab_id AND q2.date=s.date GROUP BY s.date ORDER BY s.date`, params);
    rows.forEach(r => { const nr = (+r.rev||0); r.margin = nr>0 ? +(+r.profit/nr*100).toFixed(2) : 0; r.drr = nr>0 ? +(+r.ads/nr*100).toFixed(2) : 0; });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/reports/monthly', async (req, res) => {
  try {
    const { dateFrom, dateTo } = parseDateRange(req);
    const cabId = req.query.cabId;
    const params = [dateFrom, dateTo];
    let f = ''; if (cabId && cabId !== 'all') { params.push(parseInt(cabId)); f = 'AND d.cab_id=$3'; }
    let f2 = ''; if (cabId && cabId !== 'all') { f2 = 'AND ws.cab_id=$3'; }
    const { rows } = await pool.query(`WITH q AS (
      SELECT DISTINCT ON (d.cab_id,d.date,d.article) d.cab_id,d.date,d.article,d.qty
      FROM wb_manager_sales_detail d WHERE d.date BETWEEN $1 AND $2 ${f} AND BTRIM(d.article)<>''
        AND (COALESCE(d.rev,0)<>0 OR COALESCE(d.cost,0)<>0 OR COALESCE(d.comm,0)<>0 OR COALESCE(d.ads,0)<>0 OR COALESCE(d.profit,0)<>0)
      ORDER BY d.cab_id,d.date,d.article,(d.user_id IS NULL),d.updated_at DESC,d.id DESC
    ), q2 AS (SELECT cab_id,date,SUM(qty) AS qty FROM q GROUP BY cab_id,date),
    s AS (SELECT ws.cab_id,ws.date,SUM(ws.rev)AS rev,SUM(ws.cost)AS cost,SUM(ws.comm)AS comm,SUM(ws.ads)AS ads,
      SUM(ws.cab_comm)AS cab_comm,SUM(ws.log_f)AS log_f,SUM(ws.log_r)AS log_r,
      SUM(CASE WHEN COALESCE(ws.ret,0)<>0 THEN ws.ret ELSE GREATEST(ws.rev-ws.profit-ws.cost-ws.ads-ws.comm-ws.cab_comm-ws.log_f-ws.log_r,0) END)AS ret,
      SUM(ws.profit)AS profit FROM wb_sales ws WHERE ws.date BETWEEN $1 AND $2 ${f2} GROUP BY cab_id,date)
    SELECT TO_CHAR(s.date,'YYYY-MM') AS month,COALESCE(SUM(q2.qty),0)::float AS qty,
      SUM(s.rev)::float AS rev,SUM(s.cost)::float AS cost,SUM(s.comm)::float AS comm,SUM(s.ads)::float AS ads,
      SUM(s.cab_comm)::float AS cab_comm,SUM(s.log_f)::float AS log_f,SUM(s.log_r)::float AS log_r,SUM(s.ret)::float AS ret,SUM(s.profit)::float AS profit
    FROM s LEFT JOIN q2 ON q2.cab_id=s.cab_id AND q2.date=s.date GROUP BY TO_CHAR(s.date,'YYYY-MM') ORDER BY month`, params);
    rows.forEach(r => { const nr = (+r.rev||0); r.margin = nr>0 ? +(+r.profit/nr*100).toFixed(2) : 0; r.drr = nr>0 ? +(+r.ads/nr*100).toFixed(2) : 0; });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/reports/weekly', async (req, res) => {
  try {
    const { dateFrom, dateTo } = parseDateRange(req);
    const cabId = req.query.cabId;
    const params = [dateFrom, dateTo];
    let f = ''; if (cabId && cabId !== 'all') { params.push(parseInt(cabId)); f = 'AND d.cab_id=$3'; }
    let f2 = ''; if (cabId && cabId !== 'all') { f2 = 'AND ws.cab_id=$3'; }
    const { rows } = await pool.query(`WITH q AS (
      SELECT DISTINCT ON (d.cab_id,d.date,d.article) d.cab_id,d.date,d.article,d.qty
      FROM wb_manager_sales_detail d WHERE d.date BETWEEN $1 AND $2 ${f} AND BTRIM(d.article)<>''
        AND (COALESCE(d.rev,0)<>0 OR COALESCE(d.cost,0)<>0 OR COALESCE(d.comm,0)<>0 OR COALESCE(d.ads,0)<>0 OR COALESCE(d.profit,0)<>0)
      ORDER BY d.cab_id,d.date,d.article,(d.user_id IS NULL),d.updated_at DESC,d.id DESC
    ), q2 AS (SELECT cab_id,date,SUM(qty) AS qty FROM q GROUP BY cab_id,date),
    s AS (SELECT ws.cab_id,ws.date,SUM(ws.rev)AS rev,SUM(ws.cost)AS cost,SUM(ws.comm)AS comm,SUM(ws.ads)AS ads,
      SUM(ws.cab_comm)AS cab_comm,SUM(ws.log_f)AS log_f,SUM(ws.log_r)AS log_r,
      SUM(CASE WHEN COALESCE(ws.ret,0)<>0 THEN ws.ret ELSE GREATEST(ws.rev-ws.profit-ws.cost-ws.ads-ws.comm-ws.cab_comm-ws.log_f-ws.log_r,0) END)AS ret,
      SUM(ws.profit)AS profit
    FROM wb_sales ws WHERE ws.date BETWEEN $1 AND $2 ${f2}
    GROUP BY ws.cab_id,ws.date)
    SELECT TO_CHAR(date_trunc('week', s.date::date + interval '1 day'), 'IYYY-"W"IW') AS week,
      MIN(s.date)::text AS week_start, MAX(s.date)::text AS week_end,
      COALESCE(SUM(q2.qty),0)::float AS qty,
      SUM(s.rev)::float AS rev, SUM(s.cost)::float AS cost, SUM(s.comm)::float AS comm, SUM(s.ads)::float AS ads,
      SUM(s.cab_comm)::float AS cab_comm, SUM(s.log_f)::float AS log_f, SUM(s.log_r)::float AS log_r,
      SUM(s.ret)::float AS ret, SUM(s.profit)::float AS profit
    FROM s LEFT JOIN q2 ON q2.cab_id=s.cab_id AND q2.date=s.date
    GROUP BY week ORDER BY week`, params);
    rows.forEach(r => { const nr = (+r.rev||0); r.margin = nr>0 ? +(+r.profit/nr*100).toFixed(2) : 0; r.drr = nr>0 ? +(+r.ads/nr*100).toFixed(2) : 0; });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/reports/category', async (req, res) => {
  try {
    const { dateFrom, dateTo } = parseDateRange(req);
    const cabId = req.query.cabId;
    const params = [dateFrom, dateTo];
    let f = ''; if (cabId && cabId !== 'all') { params.push(parseInt(cabId)); f = 'AND d.cab_id=$3'; }
    const { rows } = await pool.query(`WITH q AS (
      SELECT DISTINCT ON (d.cab_id,d.date,d.article) d.cab_id,d.date,d.article,d.subject,d.qty,d.rev,d.cost,d.comm
      FROM wb_manager_sales_detail d WHERE d.date BETWEEN $1 AND $2 ${f} AND BTRIM(d.article)<>''
        AND (COALESCE(d.rev,0)<>0 OR COALESCE(d.cost,0)<>0 OR COALESCE(d.comm,0)<>0 OR COALESCE(d.ads,0)<>0 OR COALESCE(d.profit,0)<>0)
      ORDER BY d.cab_id,d.date,d.article,(d.user_id IS NULL),d.updated_at DESC,d.id DESC
    ), c2 AS (SELECT c.id,c.subject,c.article FROM catalog c WHERE c.article IS NOT NULL),
    f2 AS (SELECT q.cab_id,q.date,q.qty,q.rev,q.cost,q.comm,COALESCE(c2.subject,q.subject) AS category
      FROM q LEFT JOIN c2 ON c2.article=q.article),
    cr AS (SELECT f2.cab_id,SUM(f2.rev)AS rev FROM f2 GROUP BY f2.cab_id),
    s AS (SELECT ws.cab_id,SUM(ws.ads)AS ads,SUM(ws.cab_comm)AS cab,SUM(ws.log_f)AS lf,SUM(ws.log_r)AS lr,
      SUM(CASE WHEN COALESCE(ws.ret,0)<>0 THEN ws.ret ELSE GREATEST(ws.rev-ws.profit-ws.cost-ws.ads-ws.comm-ws.cab_comm-ws.log_f-ws.log_r,0) END)AS ret,
      SUM(ws.profit)AS profit FROM wb_sales ws WHERE ws.date BETWEEN $1 AND $2 ${f.replace(/d\./g,'ws.')} GROUP BY ws.cab_id)
    SELECT f2.category,SUM(f2.qty)::float AS qty,SUM(f2.rev)::float AS rev,SUM(f2.cost)::float AS cost,SUM(f2.comm)::float AS comm,
      SUM(CASE WHEN cr.rev>0 THEN f2.rev/cr.rev*COALESCE(s.ads,0) ELSE 0 END)::float AS ads,
      SUM(CASE WHEN cr.rev>0 THEN f2.rev/cr.rev*COALESCE(s.cab,0) ELSE 0 END)::float AS cab_comm,
      SUM(CASE WHEN cr.rev>0 THEN f2.rev/cr.rev*COALESCE(s.lf,0) ELSE 0 END)::float AS log_f,
      SUM(CASE WHEN cr.rev>0 THEN f2.rev/cr.rev*COALESCE(s.lr,0) ELSE 0 END)::float AS log_r,
      SUM(CASE WHEN cr.rev>0 THEN f2.rev/cr.rev*COALESCE(s.ret,0) ELSE 0 END)::float AS ret,
      SUM(CASE WHEN cr.rev>0 THEN f2.rev/cr.rev*COALESCE(s.profit,0) ELSE 0 END)::float AS profit
    FROM f2 JOIN cr ON cr.cab_id=f2.cab_id LEFT JOIN s ON s.cab_id=f2.cab_id GROUP BY f2.category ORDER BY SUM(f2.rev) DESC`, params);
    rows.forEach(r => { const nr = (+r.rev||0); r.margin = nr>0 ? +(+r.profit/nr*100).toFixed(2) : 0; r.drr = nr>0 ? +(+r.ads/nr*100).toFixed(2) : 0; });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/reports/article', async (req, res) => {
  try {
    const { dateFrom, dateTo } = parseDateRange(req);
    const cabId = req.query.cabId;
    const params = [dateFrom, dateTo];
    let f = ''; if (cabId && cabId !== 'all') { params.push(parseInt(cabId)); f = 'AND d.cab_id=$3'; }
    let f2 = ''; if (cabId && cabId !== 'all') { f2 = 'AND ws.cab_id=$3'; }
    const { rows } = await pool.query(`WITH q AS (
      SELECT DISTINCT ON (d.cab_id,d.date,d.article) d.cab_id,d.date,d.article,d.subject,d.qty,d.rev,d.cost,d.comm
      FROM wb_manager_sales_detail d WHERE d.date BETWEEN $1 AND $2 ${f} AND BTRIM(d.article)<>''
        AND (COALESCE(d.rev,0)<>0 OR COALESCE(d.cost,0)<>0 OR COALESCE(d.comm,0)<>0 OR COALESCE(d.ads,0)<>0 OR COALESCE(d.profit,0)<>0)
      ORDER BY d.cab_id,d.date,d.article,(d.user_id IS NULL),d.updated_at DESC,d.id DESC
    ), s AS (SELECT ws.cab_id,SUM(ws.ads)AS ads,SUM(ws.cab_comm)AS cab,SUM(ws.log_f)AS lf,SUM(ws.log_r)AS lr,
      SUM(CASE WHEN COALESCE(ws.ret,0)<>0 THEN ws.ret ELSE GREATEST(ws.rev-ws.profit-ws.cost-ws.ads-ws.comm-ws.cab_comm-ws.log_f-ws.log_r,0) END)AS ret,
      SUM(ws.profit)AS profit FROM wb_sales ws WHERE ws.date BETWEEN $1 AND $2 ${f2} GROUP BY ws.cab_id),
    tot AS (SELECT q.cab_id,SUM(q.rev)AS rev FROM q GROUP BY q.cab_id),
    r AS (SELECT q.article,q.subject,SUM(q.qty)AS qty,SUM(q.rev)AS rev,SUM(q.cost)AS cost,SUM(q.comm)AS comm,q.cab_id
      FROM q GROUP BY q.article,q.subject,q.cab_id)
    SELECT r.article,MIN(r.subject)AS subject,SUM(r.qty)::float AS qty,SUM(r.rev)::float AS rev,SUM(r.cost)::float AS cost,
      SUM(r.comm)::float AS comm,
      SUM(CASE WHEN tot.rev>0 THEN r.rev/tot.rev*COALESCE(s.ads,0) ELSE 0 END)::float AS ads,
      SUM(CASE WHEN tot.rev>0 THEN r.rev/tot.rev*COALESCE(s.cab,0) ELSE 0 END)::float AS cab_comm,
      SUM(CASE WHEN tot.rev>0 THEN r.rev/tot.rev*COALESCE(s.lf,0) ELSE 0 END)::float AS log_f,
      SUM(CASE WHEN tot.rev>0 THEN r.rev/tot.rev*COALESCE(s.lr,0) ELSE 0 END)::float AS log_r,
      SUM(CASE WHEN tot.rev>0 THEN r.rev/tot.rev*COALESCE(s.ret,0) ELSE 0 END)::float AS ret,
      SUM(CASE WHEN tot.rev>0 THEN r.rev/tot.rev*COALESCE(s.profit,0) ELSE 0 END)::float AS profit
    FROM r JOIN tot ON tot.cab_id=r.cab_id LEFT JOIN s ON s.cab_id=r.cab_id
    GROUP BY r.article ORDER BY SUM(r.rev) DESC LIMIT 1000`, params);
    rows.forEach(r => { const nr = (+r.rev||0); r.margin = nr>0 ? +(+r.profit/nr*100).toFixed(2) : 0; r.drr = nr>0 ? +(+r.ads/nr*100).toFixed(2) : 0; });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/reports/product', async (req, res) => {
  try {
    const { dateFrom, dateTo } = parseDateRange(req);
    const cabId = req.query.cabId;
    const params = [dateFrom, dateTo];
    let f = ''; if (cabId && cabId !== 'all') { params.push(parseInt(cabId)); f = 'AND d.cab_id=$3'; }
    let f2 = ''; if (cabId && cabId !== 'all') { f2 = 'AND ws.cab_id=$3'; }
    const { rows } = await pool.query(`WITH q AS (
      SELECT DISTINCT ON (d.cab_id,d.date,d.article) d.cab_id,d.date,d.article,d.subject,d.qty,d.rev,d.cost,d.comm
      FROM wb_manager_sales_detail d WHERE d.date BETWEEN $1 AND $2 ${f} AND BTRIM(d.article)<>''
        AND (COALESCE(d.rev,0)<>0 OR COALESCE(d.cost,0)<>0 OR COALESCE(d.comm,0)<>0 OR COALESCE(d.ads,0)<>0 OR COALESCE(d.profit,0)<>0)
      ORDER BY d.cab_id,d.date,d.article,(d.user_id IS NULL),d.updated_at DESC,d.id DESC
    ), c2 AS (SELECT c.id,c.article,c.name,c.subject FROM catalog c WHERE c.article IS NOT NULL),
    f2a AS (SELECT q.cab_id,q.article,COALESCE(c2.name,q.article) AS product,COALESCE(c2.subject,q.subject) AS subject,q.qty,q.rev,q.cost,q.comm
      FROM q LEFT JOIN c2 ON c2.article=q.article),
    s AS (SELECT ws.cab_id,SUM(ws.ads)AS ads,SUM(ws.cab_comm)AS cab,SUM(ws.log_f)AS lf,SUM(ws.log_r)AS lr,
      SUM(CASE WHEN COALESCE(ws.ret,0)<>0 THEN ws.ret ELSE GREATEST(ws.rev-ws.profit-ws.cost-ws.ads-ws.comm-ws.cab_comm-ws.log_f-ws.log_r,0) END)AS ret,
      SUM(ws.profit)AS profit FROM wb_sales ws WHERE ws.date BETWEEN $1 AND $2 ${f2} GROUP BY ws.cab_id),
    cr AS (SELECT f2a.cab_id,SUM(f2a.rev)AS rev FROM f2a GROUP BY f2a.cab_id)
    SELECT f2a.product,MIN(f2a.subject)AS subject,COUNT(DISTINCT f2a.article)::int AS articles,
      SUM(f2a.qty)::float AS qty,SUM(f2a.rev)::float AS rev,SUM(f2a.cost)::float AS cost,SUM(f2a.comm)::float AS comm,
      SUM(CASE WHEN cr.rev>0 THEN f2a.rev/cr.rev*COALESCE(s.ads,0) ELSE 0 END)::float AS ads,
      SUM(CASE WHEN cr.rev>0 THEN f2a.rev/cr.rev*COALESCE(s.cab,0) ELSE 0 END)::float AS cab_comm,
      SUM(CASE WHEN cr.rev>0 THEN f2a.rev/cr.rev*COALESCE(s.lf,0) ELSE 0 END)::float AS log_f,
      SUM(CASE WHEN cr.rev>0 THEN f2a.rev/cr.rev*COALESCE(s.lr,0) ELSE 0 END)::float AS log_r,
      SUM(CASE WHEN cr.rev>0 THEN f2a.rev/cr.rev*COALESCE(s.ret,0) ELSE 0 END)::float AS ret,
      SUM(CASE WHEN cr.rev>0 THEN f2a.rev/cr.rev*COALESCE(s.profit,0) ELSE 0 END)::float AS profit
    FROM f2a JOIN cr ON cr.cab_id=f2a.cab_id LEFT JOIN s ON s.cab_id=f2a.cab_id
    GROUP BY f2a.product ORDER BY SUM(f2a.rev) DESC`, params);
    rows.forEach(r => { const nr = (+r.rev||0); r.margin = nr>0 ? +(+r.profit/nr*100).toFixed(2) : 0; r.drr = nr>0 ? +(+r.ads/nr*100).toFixed(2) : 0; });
    res.json(rows);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

const scheduler = require('./scheduler');
app.use('/api/wb', (function() {
  const r = require('express').Router();

  r.get('/scheduler-status', async (_req, res) => {
    try {
      const { rows } = await pool.query(`SELECT key,value FROM app_settings WHERE key IN ('scheduler_last_run','scheduler_last_deep_run')`);
      const s = Object.fromEntries(rows.map(rr => [rr.key, rr.value]));
      res.json({ ...scheduler.getStatus(), settings: s });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.post('/scheduler-run', async (_req, res) => {
    try {
      const result = await scheduler.runImport(pool);
      res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.get('/import-status', async (_req, res) => {
    try {
      const { rows } = await pool.query(`SELECT c.id, c.name, r.status, r.issues->0->>'message' AS issue, r.started_at FROM cabs c LEFT JOIN LATERAL (SELECT * FROM wb_import_runs WHERE cab_id=c.id ORDER BY started_at DESC LIMIT 1) r ON true ORDER BY c.id`);
      res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
  });

  r.get('/import-runs', async (req, res) => {
    try {
      const limit = Math.min(parseInt(req.query.limit)||50, 200);
      const { rows } = await pool.query(`SELECT r.id,r.cab_id,c.name AS cab_name,r.requested_from::text,r.requested_to::text,r.status,r.attempts,r.fetched_rows,r.accepted_rows,r.rejected_rows,r.issues,r.started_at,r.finished_at FROM wb_import_runs r JOIN cabs c ON c.id=r.cab_id ORDER BY r.started_at DESC LIMIT $1`, [limit]);
      res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
  });

  r.get('/order-stats', async (req, res) => {
    try {
      const p = [req.query.dateFrom||'2026-01-01', req.query.dateTo||'2099-12-31'];
      let f = ''; if (req.query.cabId && req.query.cabId!=='all') { p.push(parseInt(req.query.cabId)); f = 'AND os.cab_id=$3'; }
      const { rows } = await pool.query(`SELECT os.cab_id,c.name AS cab_name,SUM(os.ordered_qty)::int AS ordered_qty,SUM(os.ordered_amount)::float AS ordered_amount,SUM(os.cancelled_qty)::int AS cancelled_qty FROM wb_order_stats os JOIN cabs c ON c.id=os.cab_id WHERE os.date BETWEEN $1 AND $2 ${f} GROUP BY os.cab_id,c.name ORDER BY SUM(os.ordered_amount) DESC`, p);
      res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
  });

  r.get('/finance-reports', async (req, res) => {
    try {
      const p = [req.query.dateFrom||'2026-01-01', req.query.dateTo||'2099-12-31'];
      let f = ''; if (req.query.cabId && req.query.cabId!=='all') { p.push(parseInt(req.query.cabId)); f = 'AND fr.cab_id=$3'; }
      const { rows } = await pool.query(`SELECT fr.cab_id, c.name AS cab_name, SUM(fr.retail_amount)::float AS retail, SUM(fr.for_pay)::float AS pay, SUM(fr.delivery_service)::float AS dlv, SUM(fr.paid_storage)::float AS st, SUM(fr.paid_acceptance)::float AS accept, SUM(fr.penalty)::float AS pen, SUM(fr.deduction)::float AS ded, COUNT(*)::int AS cnt FROM wb_finance_reports fr JOIN cabs c ON c.id=fr.cab_id WHERE fr.date_from <= $2 AND fr.date_to >= $1 ${f} GROUP BY fr.cab_id,c.name ORDER BY SUM(fr.retail_amount) DESC`, p);
      res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
  });

  r.post('/sync/:id', async (req, res) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM cabs WHERE id=$1`, [req.params.id]);
      if (!rows[0]) return res.status(404).json({ error: 'Кабинет не найден' });
      const result = await wb.syncCab(pool, rows[0]);
      res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.post('/import/:id', async (req, res) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM cabs WHERE id=$1`, [req.params.id]);
      if (!rows[0]) return res.status(404).json({ error: 'Кабинет не найден' });
      const { dateFrom, dateTo } = req.query;
      const result = await wb.importCabSales(pool, rows[0], dateFrom, dateTo);
      res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.post('/import-all', async (req, res) => {
    try {
      const { dateFrom, dateTo } = req.query;
      const result = await scheduler.runImport(pool, { dateFrom, dateTo });
      res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.post('/reassign-campaigns', async (_req, res) => {
    try {
      const { refreshStoredManagerAssignments } = require('./managerAssignments');
      const result = await refreshStoredManagerAssignments(pool);
      res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.post('/sync-products/:cabId', async (req, res) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM cabs WHERE id=$1`, [req.params.cabId]);
      if (!rows[0]) return res.status(404).json({ error: 'Кабинет не найден' });
      const result = await wb.syncCabProducts(pool, rows[0]);
      res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.post('/seed-demo/:id', async (req, res) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM cabs WHERE id=$1`, [req.params.id]);
      if (!rows[0]) return res.status(404).json({ error: 'Кабинет не найден' });
      const days = parseInt(req.query.days) || 7;
      const result = await wb.seedDemoSales(pool, rows[0], days);
      res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.post('/seed-demo-ads/:id', async (req, res) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM cabs WHERE id=$1`, [req.params.id]);
      if (!rows[0]) return res.status(404).json({ error: 'Кабинет не найден' });
      const days = parseInt(req.query.days) || 7;
      const result = await wb.seedDemoAds(pool, rows[0], days);
      res.json(result);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.get('/adverts/:id', async (req, res) => {
    try {
      const { rows } = await pool.query(`SELECT * FROM cabs WHERE id=$1`, [req.params.id]);
      if (!rows[0]) return res.status(404).json({ error: 'Кабинет не найден' });
      const token = wb.getCabToken(rows[0]);
      if (!token) return res.status(400).json({ error: 'Нет WB токена' });
      const campaigns = await wb.fetchAdverts(token);
      res.json(campaigns);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  r.get('/advert-metrics', async (req, res) => {
    try {
      const { cabId, dateFrom, dateTo } = req.query;
      const p = [dateFrom || '2026-01-01', dateTo || '2099-12-31'];
      let f = '';
      if (cabId && cabId !== 'all') { p.push(parseInt(cabId)); f = 'AND a.cab_id=$3'; }
      const { rows } = await pool.query(
        `SELECT a.cab_id, c.name AS cab_name, a.date, SUM(a.views)::bigint AS views,
                SUM(a.clicks)::bigint AS clicks, SUM(a.orders)::bigint AS orders,
                ROUND(SUM(a.sum)::numeric,2) AS sum
         FROM wb_advert_stats a JOIN cabs c ON c.id=a.cab_id
         WHERE a.date BETWEEN $1 AND $2 ${f}
         GROUP BY a.cab_id, c.name, a.date
         ORDER BY a.date DESC, a.cab_id`, p);
      res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return r;
})());

const PORT = process.env.PORT || 3001;

// Приём данных воронки от локального парсера
app.post('/api/wb/partner-funnel', async (req, res) => {
  try {
    const { days, cabId } = req.body;
    if (!Array.isArray(days) || !days.length) return res.json({ error: 'no days' });
    const resolvedCabId = parseInt(cabId, 10) || 1;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let saved = 0;
      for (const day of days) {
        await client.query(
          `INSERT INTO wb_partner_funnel (cab_id, date, order_count, order_sum, buyout_count, buyout_sum, cancel_count, cancel_sum, raw_data)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           ON CONFLICT (cab_id, date) DO UPDATE SET
             order_count=$3, order_sum=$4, buyout_count=$5, buyout_sum=$6, cancel_count=$7, cancel_sum=$8, raw_data=$9, updated_at=NOW()`,
          [resolvedCabId, day.date, day.orderCount, day.orderSum, day.buyoutCount, day.buyoutSum, day.cancelCount, day.cancelSum, JSON.stringify(day)]
        );
        saved++;
      }
      await client.query('COMMIT');
      res.json({ ok: true, saved: saved, cabId: resolvedCabId });
    } catch(e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } catch(e) {
    console.error('partner-funnel error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/partner-funnel', async (req, res) => {
  try {
    const { cabId } = req.query;
    let sql = `SELECT cab_id, date, order_count, order_sum::float::int AS sum, buyout_count, buyout_sum::float::int AS bsum, cancel_count, cancel_sum::float::int AS csum
               FROM wb_partner_funnel`;
    const params = [];
    if (cabId && cabId !== 'all') {
      params.push(parseInt(cabId, 10));
      sql += ` WHERE cab_id=$1`;
    }
    sql += ` ORDER BY date DESC`;
    const { rows } = await pool.query(sql, params);
    res.json(rows);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});

// Ручной запуск импорта воронки через официальное API WB (категория «Аналитика»).
// Заменяет парсинг WB Partners.
app.post('/api/wb/import-funnel/:cabId', async (req, res) => {
  try {
    const cabId = parseInt(req.params.cabId, 10);
    const { rows } = await pool.query('SELECT id, name, wb_api_key FROM cabs WHERE id=$1', [cabId]);
    if (!rows[0]) return res.status(404).json({ error: 'Кабинет не найден' });
    if (!rows[0].wb_api_key) return res.status(400).json({ error: 'Не задан WB Analytics API ключ' });
    const result = await wbFunnelApi.importFunnelForCab(pool, cabId, rows[0].wb_api_key);
    res.json({ ok: true, cabId, name: rows[0].name, ...result });
  } catch (e) {
    console.error('import-funnel error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/wb/import-funnel-all', async (_req, res) => {
  try {
    const result = await wbFunnelApi.importAllFunnels(pool);
    res.json({ ok: true, ...result });
  } catch (e) {
    console.error('import-funnel-all error:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// Управление кабинетом-источником данных WB Partners
app.get('/api/settings/partner-source-cab', async (_req, res) => {
  try {
    const { rows } = await pool.query(`SELECT value FROM app_settings WHERE key='partner_source_cab_id'`);
    res.json({ cabId: rows[0]?.value || null });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/settings/partner-source-cab', async (req, res) => {
  try {
    const { cabId } = req.body;
    if (!cabId) return res.status(400).json({ error: 'cabId обязателен' });
    await pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('partner_source_cab_id', $1)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
      [String(cabId)]
    );
    res.json({ ok: true, cabId });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Управление токенами WB Partners Analytics API
app.get('/api/settings/partner-tokens', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT key, value FROM app_settings WHERE key IN ('wb_partner_seller_lk', 'wb_partner_authorize_v3')`
    );
    const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
    res.json({
      sellerLk: map.wb_partner_seller_lk || null,
      authV3: map.wb_partner_authorize_v3 ? '***' : null,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/settings/partner-tokens', async (req, res) => {
  try {
    const { sellerLk, authV3 } = req.body;
    if (!sellerLk || !authV3) {
      return res.status(400).json({ error: 'sellerLk и authV3 обязательны' });
    }
    await pool.query('BEGIN');
    await pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('wb_partner_seller_lk', $1)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
      [String(sellerLk)]
    );
    await pool.query(
      `INSERT INTO app_settings (key, value) VALUES ('wb_partner_authorize_v3', $1)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
      [String(authV3)]
    );
    await pool.query('COMMIT');
    res.json({ ok: true });
  } catch (e) {
    await pool.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e.message });
  }
});

// Загрузка сессии WB Partners (wb_session.json) или запроса (funnel_request.json)
// Автоматически определяет тип по структуре JSON.
app.post('/api/settings/partner-session', async (req, res) => {
  try {
    const data = req.body;
    if (!data || typeof data !== 'object') {
      return res.status(400).json({ error: 'JSON обязателен' });
    }

    await pool.query('BEGIN');
    let saved = [];

    // funnel_request.json: { url, method, headers: { 'wb-seller-lk': ..., 'authorizev3': ... } }
    if (data.headers && (data.headers['wb-seller-lk'] || data.headers['authorizev3'])) {
      const sellerLk = data.headers['wb-seller-lk'];
      const authV3 = data.headers['authorizev3'];
      if (sellerLk) {
        await pool.query(
          `INSERT INTO app_settings (key, value) VALUES ('wb_partner_seller_lk', $1)
           ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
          [String(sellerLk)]
        );
        saved.push('wb_partner_seller_lk');
      }
      if (authV3) {
        await pool.query(
          `INSERT INTO app_settings (key, value) VALUES ('wb_partner_authorize_v3', $1)
           ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
          [String(authV3)]
        );
        saved.push('wb_partner_authorize_v3');
      }
    }

    // wb_session.json: { cookies: [...] }
    if (data.cookies && Array.isArray(data.cookies)) {
      await pool.query(
        `INSERT INTO app_settings (key, value) VALUES ('wb_partner_session', $1)
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`,
        [JSON.stringify(data)]
      );
      saved.push('wb_partner_session');
    }

    await pool.query('COMMIT');
    if (!saved.length) {
      return res.status(400).json({ error: 'Не распознан формат. Ожидается wb_session.json или funnel_request.json' });
    }
    res.json({ ok: true, saved });
  } catch (e) {
    await pool.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/settings/partner-session-status', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT key, value FROM app_settings WHERE key IN ('wb_partner_seller_lk', 'wb_partner_authorize_v3', 'wb_partner_session', 'partner_source_cab_id')`
    );
    const map = Object.fromEntries(rows.map(r => [r.key, r.value]));
    let sessionExpiresAt = null;
    try {
      const session = JSON.parse(map.wb_partner_session || '{}');
      const expires = (session.cookies || []).map(c => c.expires || 0).filter(Boolean);
      if (expires.length) sessionExpiresAt = new Date(Math.min(...expires) * 1000).toISOString();
    } catch { /* ignore */ }
    res.json({
      hasTokens: !!(map.wb_partner_seller_lk && map.wb_partner_authorize_v3),
      hasSession: !!map.wb_partner_session,
      cabId: map.partner_source_cab_id || null,
      sessionExpiresAt,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Загрузка токенов для нескольких кабинетов WB Partners (выходной файл discover_all_cabinets.js).
// Принимает JSON вида { "14": { cab_id, wb_seller_lk, authorizev3, session_json }, ... }
app.post('/api/settings/partner-cab-tokens', async (req, res) => {
  const client = await pool.connect();
  try {
    const data = req.body;
    if (!data || typeof data !== 'object') {
      return res.status(400).json({ error: 'Ожидается JSON-объект с токенами по кабинетам' });
    }
    await client.query('BEGIN');
    const saved = [];
    const skipped = [];
    for (const [key, value] of Object.entries(data)) {
      const cabId = parseInt(value && value.cab_id ? value.cab_id : key, 10);
      const sellerLk = value && value.wb_seller_lk ? String(value.wb_seller_lk) : '';
      const authV3 = value && value.authorizev3 ? String(value.authorizev3) : '';
      if (!cabId || !sellerLk || !authV3) {
        skipped.push({ key, reason: 'missing fields' });
        continue;
      }
      const sessionJson = value.session_json || null;
      await client.query(
        `INSERT INTO wb_partner_cab_tokens (cab_id, wb_seller_lk, authorizev3, session_json, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (cab_id) DO UPDATE SET
           wb_seller_lk = EXCLUDED.wb_seller_lk,
           authorizev3 = EXCLUDED.authorizev3,
           session_json = COALESCE(EXCLUDED.session_json, wb_partner_cab_tokens.session_json),
           updated_at = NOW()`,
        [cabId, sellerLk, authV3, sessionJson]
      );
      saved.push(cabId);
    }
    await client.query('COMMIT');
    res.json({ ok: true, saved, skipped, count: saved.length });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.get('/api/settings/partner-cab-tokens', async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT t.cab_id, c.name AS cab_name, t.updated_at,
              LEFT(t.wb_seller_lk, 20) AS seller_lk_preview,
              LEFT(t.authorizev3, 10) AS auth_v3_preview,
              (t.session_json IS NOT NULL AND t.session_json <> '') AS has_session
       FROM wb_partner_cab_tokens t
       JOIN cabs c ON c.id = t.cab_id
       ORDER BY t.cab_id`
    );
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ── Логин в WB Partners через сайт (телефон → СМС-код) ───────────────────────
app.post('/api/wb-partner/login/start', async (req, res) => {
  try {
    const { phone } = req.body;
    const status = await wbPartnerLogin.start(phone);
    res.json(status);
  } catch (e) {
    res.status(500).json({ error: e.message, ...wbPartnerLogin.getStatus() });
  }
});

app.post('/api/wb-partner/login/code', async (req, res) => {
  try {
    const { code } = req.body;
    const status = await wbPartnerLogin.submitCode(pool, code);
    res.json(status);

    // После успешного логина — сразу собираем токены всех кабинетов в фоне
    if (status.status === 'authorized') {
      wbPartnerCollect.collectAllCabinetTokens(pool)
        .then(r => console.log('Авто-сбор токенов после логина:', JSON.stringify({ ok: r.ok, fail: r.fail })))
        .catch(e => console.error('Авто-сбор токенов после логина:', e.message));
    }
  } catch (e) {
    res.status(500).json({ error: e.message, ...wbPartnerLogin.getStatus() });
  }
});

app.get('/api/wb-partner/login/status', async (_req, res) => {
  res.json(wbPartnerLogin.getStatus());
});

// Ручной запуск авто-сбора токенов всех кабинетов
app.post('/api/wb-partner/refresh-tokens', async (_req, res) => {
  try {
    const result = await wbPartnerCollect.collectAllCabinetTokens(pool);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/wb-partner/collect-status', async (_req, res) => {
  res.json(wbPartnerCollect.getCollectStatus());
});

// Live-скриншот браузера логина (чтобы видеть капчу/состояние на сервере)
app.get('/api/wb-partner/login/screenshot', async (_req, res) => {
  try {
    const buf = await wbPartnerLogin.takeScreenshot();
    if (!buf) return res.status(404).json({ error: 'Браузер логина не активен' });
    res.set('Content-Type', 'image/png');
    res.send(buf);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Live-скриншот браузера авто-сбора токенов
app.get('/api/wb-partner/collect/screenshot', async (_req, res) => {
  try {
    const buf = await wbPartnerCollect.takeScreenshot();
    if (!buf) return res.status(404).json({ error: 'Сбор токенов не активен' });
    res.set('Content-Type', 'image/png');
    res.send(buf);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/sales-by-cab', async (req, res) => {
  try {
    const { rows } = await pool.query(
      'SELECT s.cab_id, c.name AS cab_name, s.date, s.rev::float::int AS rev, s.profit::float::int AS profit, s.margin::float AS margin, s.drr::float AS drr FROM wb_sales s JOIN cabs c ON c.id=s.cab_id WHERE s.rev > 0 ORDER BY s.date DESC, s.cab_id'
    );
    res.json(rows);
  } catch(e) {
    res.status(500).json({ error: e.message });
  }
});


app.listen(PORT, () => console.log(`API сервер запущен на http://localhost:${PORT}`));
scheduler.start(pool);
