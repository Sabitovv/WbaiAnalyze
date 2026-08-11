// Автоматический сбор токенов WB Partners для всех кабинетов.
// Открывает headless-браузер с сохранённой сессией, переключает кабинеты
// через переключатель в правом верхнем углу и перехватывает токены
// из запросов sales-funnel/report. Результат upsert'ится в wb_partner_cab_tokens.

const { chromium } = require('playwright');
const fs = require('fs');

const SESSION_FILE = './wb_session.json';

function launchOptions() {
  const opts = {
    // HEADLESS=false — видимый браузер (локальная отладка)
    headless: process.env.HEADLESS !== 'false',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) {
    opts.executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  return opts;
}

function decodeJwt(token) {
  try {
    const payload = token.split('.')[1];
    return JSON.parse(Buffer.from(payload, 'base64').toString());
  } catch { return null; }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Приоритет: app_settings.wb_partner_session → файл wb_session.json.
async function loadSession(pool) {
  try {
    const { rows } = await pool.query(`SELECT value FROM app_settings WHERE key='wb_partner_session'`);
    if (rows[0] && rows[0].value) return rows[0].value;
  } catch (e) {
    console.error('loadSession db error:', e.message);
  }
  if (fs.existsSync(SESSION_FILE)) {
    return fs.readFileSync(SESSION_FILE, 'utf8');
  }
  return null;
}

// ── Переключение кабинетов ────────────────────────────────────────────────────
// UI: в правом верхнем углу название текущего кабинета, при наведении/клике
// появляется выпадающее окно со списком остальных кабинетов.

async function openCabinetSwitcher(page, allCabNames) {
  const inHeader = async (el) => {
    const box = await el.boundingBox().catch(() => null);
    return box && box.y < 150 && box.x > 500;
  };
  const menuAppeared = async () => {
    const menu = await page.$('[role="menu"], [role="listbox"], [class*="popup"], [class*="dropdown"], [class*="tooltip"], [class*="overlay"]');
    return !!(menu && await menu.isVisible().catch(() => false));
  };

  for (const name of allCabNames) {
    if (!name) continue;
    let els = [];
    try { els = await page.$$(`text=/${escapeRegExp(name)}/i`); } catch { continue; }
    for (const el of els) {
      if (!(await inHeader(el))) continue;
      try {
        await el.hover();
        await page.waitForTimeout(1200);
        if (await menuAppeared()) return true;
        await el.click();
        await page.waitForTimeout(1200);
        if (await menuAppeared()) return true;
      } catch { /* next */ }
    }
  }

  const selectors = [
    '[class*="header"] button',
    '[class*="header"] [class*="supplier"]',
    '[class*="header"] [class*="profile"]',
    '[class*="header"] [class*="cabinet"]',
    '[class*="header"] [class*="select"]',
    '[class*="navbar"] button',
    '[class*="user-menu"]',
    '[class*="userMenu"]',
  ];
  for (const sel of selectors) {
    let els = [];
    try { els = await page.$$(sel); } catch { continue; }
    for (const el of els) {
      if (!(await inHeader(el))) continue;
      try {
        await el.hover();
        await page.waitForTimeout(1200);
        if (await menuAppeared()) return true;
      } catch { /* next */ }
    }
  }
  return false;
}

async function selectCabinetByName(page, cabName) {
  const target = cabName.trim().toLowerCase();
  const popups = await page.$$('[role="menu"], [role="listbox"], [class*="popup"], [class*="dropdown"], [class*="tooltip"], [class*="overlay"], [class*="menu"]');
  const menuTexts = [];

  for (const popup of popups) {
    const visible = await popup.isVisible().catch(() => false);
    if (!visible) continue;
    const items = await popup.$$('li, a, button, [role="menuitem"], [role="option"], div, span');
    const candidates = [];
    for (const item of items) {
      const text = (await item.innerText().catch(() => '') || '').trim();
      if (!text || text.length > 80) continue;
      candidates.push({ item, text });
      menuTexts.push(text);
    }
    for (const c of candidates) {
      if (c.text.toLowerCase() === target) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
          c.item.click(),
        ]);
        return true;
      }
    }
    for (const c of candidates) {
      const low = c.text.toLowerCase();
      if (low.includes(target) || target.includes(low)) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
          c.item.click(),
        ]);
        return true;
      }
    }
  }

  if (menuTexts.length) {
    console.log('В выпадающем окне нашлись варианты:', menuTexts.slice(0, 20).join(' | '));
  }
  return false;
}

async function gotoFunnel(page) {
  try {
    await page.goto('https://seller.wildberries.ru/analytics/sales-funnel', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(4000);
    return;
  } catch { /* fallback через меню */ }
  try {
    const analytics = await page.$('text=/аналитика/i');
    if (analytics) { await analytics.click(); await page.waitForTimeout(1500); }
    const funnel = await page.$('text=/воронка продаж/i');
    if (funnel) {
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
        funnel.click(),
      ]);
      await page.waitForTimeout(4000);
    }
  } catch (e) {
    console.error('Не удалось перейти на воронку:', e.message);
  }
}

async function waitForCapture(getCaptured, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const c = getCaptured();
    if (c && c.headers['wb-seller-lk']) return c;
    await new Promise(r => setTimeout(r, 500));
  }
  return null;
}

async function captureCabinetTokens(page, context, cab, results, allCabNames, getCaptured, resetCaptured, debug) {
  console.log(`Переключаюсь на кабинет: ${cab.name} (id=${cab.id})`);

  const opened = await openCabinetSwitcher(page, allCabNames);
  if (!opened) {
    console.log('⚠️ Не удалось открыть переключатель кабинетов');
    if (debug) await page.screenshot({ path: `wb_debug_switch_${cab.id}.png` }).catch(() => {});
    return null;
  }

  const selected = await selectCabinetByName(page, cab.name);
  if (!selected) {
    console.log('⚠️ Не удалось выбрать кабинет по имени:', cab.name);
    if (debug) await page.screenshot({ path: `wb_debug_select_${cab.id}.png` }).catch(() => {});
    return null;
  }

  await page.waitForTimeout(3000);
  resetCaptured();
  await gotoFunnel(page);

  const captured = await waitForCapture(getCaptured);
  if (!captured) {
    console.log('⚠️ Не пойман sales-funnel/report для', cab.name);
    if (debug) await page.screenshot({ path: `wb_debug_funnel_${cab.id}.png` }).catch(() => {});
    return null;
  }

  const sellerToken = await page.evaluate(() => localStorage.getItem('wb-eu-portal.seller-token') || '').catch(() => '');
  if (sellerToken) captured.headers['wb-seller-lk'] = sellerToken;

  const state = await context.storageState();
  const decoded = decodeJwt(captured.headers['wb-seller-lk']);
  console.log('✅ Токены получены. supplier:', decoded?.data?.['Z-Sfid'] || 'n/a');

  return {
    cab_id: cab.id,
    cab_name: cab.name,
    wb_seller_lk: captured.headers['wb-seller-lk'],
    authorizev3: captured.headers['authorizev3'],
    session_json: JSON.stringify(state),
    captured_at: captured.at,
  };
}

// Проверка: истекает ли какой-либо токен в ближайшие marginHours часов.
function tokensNeedRefresh(rows, marginHours = 2) {
  if (!rows || !rows.length) return true;
  const nowSec = Date.now() / 1000;
  for (const row of rows) {
    const decoded = decodeJwt(row.wb_seller_lk);
    const exp = decoded && decoded.exp;
    if (!exp) return true;
    if (exp - nowSec < marginHours * 3600) return true;
  }
  return false;
}

let isCollecting = false;
let lastCollectResult = null;
let activePage = null;

// Live-скриншот текущей страницы сбора (для наблюдения за headless-браузером).
async function takeScreenshot() {
  if (!activePage) return null;
  try {
    return await activePage.screenshot({ type: 'png' });
  } catch { return null; }
}

// Главная функция: собрать токены для всех кабинетов и сохранить в БД.
async function collectAllCabinetTokens(pool, opts = {}) {
  if (isCollecting) {
    return { skipped: true, reason: 'already_collecting' };
  }
  isCollecting = true;
  const debug = opts.debug !== false;
  const results = [];

  try {
    const sessionJson = await loadSession(pool);
    if (!sessionJson) {
      lastCollectResult = { error: 'no_session' };
      return lastCollectResult;
    }

    const { rows: cabs } = await pool.query(`SELECT id, name FROM cabs ORDER BY id`);
    if (!cabs.length) {
      lastCollectResult = { error: 'no_cabs' };
      return lastCollectResult;
    }

    const browser = await chromium.launch(launchOptions());
    let context;
    try {
      context = await browser.newContext({
        viewport: { width: 1400, height: 900 },
        locale: 'ru-RU',
        storageState: JSON.parse(sessionJson),
      });
      const page = await context.newPage();
      activePage = page;

      let lastCaptured = null;
      const getCaptured = () => lastCaptured;
      const resetCaptured = () => { lastCaptured = null; };
      page.on('request', (req) => {
        if (req.url().includes('sales-funnel/report') && req.method() === 'POST') {
          const h = req.headers();
          lastCaptured = {
            url: req.url(),
            headers: {
              'wb-seller-lk': h['wb-seller-lk'] || '',
              'authorizev3': h['authorizev3'] || '',
            },
            at: new Date().toISOString(),
          };
        }
      });

      await page.goto('https://seller.wildberries.ru', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3000);

      // Проверяем, что сессия жива
      const sellerToken = await page.evaluate(() => localStorage.getItem('wb-eu-portal.seller-token') || '').catch(() => '');
      if (!sellerToken) {
        if (debug) await page.screenshot({ path: 'wb_collect_session_expired.png' }).catch(() => {});
        lastCollectResult = { error: 'session_expired' };
        return lastCollectResult;
      }

      const allCabNames = cabs.map(c => c.name);

      for (const cab of cabs) {
        try {
          const tokens = await captureCabinetTokens(page, context, cab, results, allCabNames, getCaptured, resetCaptured, debug);
          if (tokens) {
            await pool.query(
              `INSERT INTO wb_partner_cab_tokens (cab_id, wb_seller_lk, authorizev3, session_json, updated_at)
               VALUES ($1, $2, $3, $4, NOW())
               ON CONFLICT (cab_id) DO UPDATE SET
                 wb_seller_lk = EXCLUDED.wb_seller_lk,
                 authorizev3 = EXCLUDED.authorizev3,
                 session_json = COALESCE(EXCLUDED.session_json, wb_partner_cab_tokens.session_json),
                 updated_at = NOW()`,
              [tokens.cab_id, tokens.wb_seller_lk, tokens.authorizev3, tokens.session_json]
            );
            results.push({ cabId: cab.id, name: cab.name, ok: true });
          } else {
            results.push({ cabId: cab.id, name: cab.name, ok: false });
          }
        } catch (e) {
          console.error(`Ошибка на кабинете ${cab.name}:`, e.message);
          results.push({ cabId: cab.id, name: cab.name, ok: false, error: e.message });
        }
        await page.waitForTimeout(2000);
      }

      // Обновляем файл сессии свежими cookies
      try {
        const freshState = await context.storageState();
        fs.writeFileSync(SESSION_FILE, JSON.stringify(freshState));
        await pool.query(
          `INSERT INTO app_settings (key, value) VALUES ('wb_partner_session', $1)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [JSON.stringify(freshState)]
        );
      } catch { /* ignore */ }
    } finally {
      activePage = null;
      await browser.close().catch(() => {});
    }

    const okCount = results.filter(r => r.ok).length;
    lastCollectResult = { ok: okCount, fail: results.length - okCount, results, at: new Date().toISOString() };
    console.log(`Сбор токенов завершён: ${okCount} ок, ${results.length - okCount} ошибок`);
    return lastCollectResult;
  } finally {
    isCollecting = false;
  }
}

// Обновить токены, если они истекают. Вызывается из шедулера.
async function maybeRefreshPartnerTokens(pool) {
  const { rows } = await pool.query(`SELECT cab_id, wb_seller_lk FROM wb_partner_cab_tokens`);
  if (!tokensNeedRefresh(rows)) {
    return { refreshed: false, reason: 'tokens_fresh' };
  }
  console.log('WB Partners: токены истекают или отсутствуют, запускаю авто-сбор...');
  const result = await collectAllCabinetTokens(pool);
  return { refreshed: true, result };
}

function getCollectStatus() {
  return { collecting: isCollecting, lastResult: lastCollectResult };
}

module.exports = {
  collectAllCabinetTokens,
  maybeRefreshPartnerTokens,
  tokensNeedRefresh,
  getCollectStatus,
  takeScreenshot,
  loadSession,
  decodeJwt,
};
