// Локальный тестовый прогон логина WB Partners + авто-сбора токенов.
// Запуск:  HEADLESS=false node scripts/partner-login-cli.js "+7 777 123 45 67"
// Код из СМС: записать в /tmp/wb_partner_code.txt (скрипт сам подхватит).
// Статус смотреть в /tmp/wb_partner_flow_status.json.

require('dotenv').config();
const fs = require('fs');
const pool = require('../db');
const login = require('../wb_partner_login');
const { collectAllCabinetTokens } = require('../wb_partner_collect');

const CODE_FILE = '/tmp/wb_partner_code.txt';
const STATUS_FILE = '/tmp/wb_partner_flow_status.json';

function writeStatus(extra = {}) {
  fs.writeFileSync(STATUS_FILE, JSON.stringify({
    ...login.getStatus(),
    ...extra,
    at: new Date().toISOString(),
  }, null, 2));
}

async function waitForCodeFile(timeoutMs = 30 * 60 * 1000) {
  if (fs.existsSync(CODE_FILE)) fs.unlinkSync(CODE_FILE);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(CODE_FILE)) {
      const code = fs.readFileSync(CODE_FILE, 'utf8').trim();
      if (code) return code;
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error('Таймаут ожидания кода в ' + CODE_FILE);
}

(async () => {
  const phone = process.argv[2];
  if (!phone) {
    console.error('Укажи телефон: node scripts/partner-login-cli.js "+7 777 123 45 67"');
    process.exit(1);
  }

  login.attachPool(pool);

  // На всякий случай создаём таблицу токенов (локальная БД может быть без неё)
  await pool.query(`CREATE TABLE IF NOT EXISTS wb_partner_cab_tokens (
    cab_id INTEGER PRIMARY KEY REFERENCES cabs(id) ON DELETE CASCADE,
    wb_seller_lk TEXT NOT NULL,
    authorizev3 TEXT NOT NULL,
    session_json TEXT,
    updated_at TIMESTAMPTZ DEFAULT NOW()
  )`);

  console.log('1. Запускаю логин для', phone, '...');
  let st = await login.start(phone);
  writeStatus();
  console.log('   статус:', st.status, st.error || '');

  if (st.status === 'captcha_manual') {
    console.log('2. КАПЧА! Реши её в окне браузера. Жду появления поля кода...');
    st = await login.continueAfterCaptcha();
    writeStatus();
    console.log('   статус:', st.status, st.error || '');
  }

  if (st.status === 'waiting_code') {
    console.log('3. Жду СМС-код. Запиши его в файл:', CODE_FILE);
    writeStatus({ hint: 'write code to ' + CODE_FILE });
    const code = await waitForCodeFile();
    console.log('   код получен:', code);
    st = await login.submitCode(pool, code);
    writeStatus();
    console.log('   статус:', st.status, st.error || '');
  }

  if (st.status !== 'authorized') {
    console.log('Логин не удался:', st.status, st.error || '');
    writeStatus({ done: true, ok: false });
    await pool.end();
    process.exit(1);
  }

  console.log('4. Авторизовано! Запускаю авто-сбор токенов всех кабинетов...');
  writeStatus({ collecting: true });
  const result = await collectAllCabinetTokens(pool);
  console.log('5. Результат сбора:', JSON.stringify({ ok: result.ok, fail: result.fail, error: result.error }));
  if (result.results) {
    for (const r of result.results) {
      console.log(`   ${r.ok ? '✅' : '❌'} ${r.cabId} ${r.name || ''} ${r.error || ''}`);
    }
  }
  writeStatus({ done: true, ok: true, collect: result });
  await pool.end();
  console.log('Готово.');
  process.exit(0);
})().catch(async (e) => {
  console.error('ОШИБКА:', e.message);
  writeStatus({ done: true, ok: false, fatal: e.message });
  try { await pool.end(); } catch { /* ignore */ }
  process.exit(1);
});
