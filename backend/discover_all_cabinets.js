const { chromium } = require('playwright');
const fs = require('fs');
const readline = require('readline');
const pool = require('./db');

const SESSION_FILE = './wb_session.json';
const OUTPUT_FILE = './wb_partner_cab_tokens.json';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
function ask(q) { return new Promise(r => rl.question(q, r)); }

function decodeJwt(token) {
  try {
    const payload = token.split('.')[1];
    return JSON.parse(Buffer.from(payload, 'base64').toString());
  } catch { return null; }
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function saveTokens(tokensByCab) {
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(tokensByCab, null, 2));
  console.log('Файл обновлён:', OUTPUT_FILE);
}

// ── Переключение кабинетов ────────────────────────────────────────────────────
// По описанию UI: в правом верхнем углу название текущего кабинета,
// при наведении появляется выпадающее окно со списком остальных кабинетов.

// Найти элемент переключателя в правом верхнем углу и открыть выпадающее окно.
async function openCabinetSwitcher(page, allCabNames) {
  const inHeader = async (el) => {
    const box = await el.boundingBox().catch(() => null);
    return box && box.y < 150 && box.x > 500;
  };

  const menuAppeared = async () => {
    const menu = await page.$('[role="menu"], [role="listbox"], [class*="popup"], [class*="dropdown"], [class*="tooltip"], [class*="overlay"]');
    if (menu && await menu.isVisible().catch(() => false)) return true;
    return false;
  };

  // Стратегия 1: элемент с именем любого известного кабинета в шапке справа.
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
        // Иногда нужен клик вместо hover
        await el.click();
        await page.waitForTimeout(1200);
        if (await menuAppeared()) return true;
      } catch { /* next */ }
    }
  }

  // Стратегия 2: типичные селекторы переключателя в шапке.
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

// Выбрать кабинет по имени в открытом выпадающем окне.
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
    // Точное совпадение
    for (const c of candidates) {
      if (c.text.toLowerCase() === target) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}),
          c.item.click(),
        ]);
        return true;
      }
    }
    // Частичное совпадение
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

// Перейти на страницу воронки продаж.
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

// Подождать перехвата sales-funnel/report (lastCaptured — внешняя переменная).
async function waitForCapture(getCaptured, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const c = getCaptured();
    if (c && c.headers['wb-seller-lk']) return c;
    await new Promise(r => setTimeout(r, 500));
  }
  return null;
}

// Собрать токены для одного кабинета.
async function captureCabinetTokens(page, context, cab, tokensByCab, allCabNames, getCaptured, resetCaptured) {
  console.log(`\nПереключаюсь на кабинет: ${cab.name} (id=${cab.id})`);

  const opened = await openCabinetSwitcher(page, allCabNames);
  if (!opened) {
    console.log('⚠️ Не удалось открыть переключатель кабинетов');
    await page.screenshot({ path: `wb_debug_switch_${cab.id}.png` }).catch(() => {});
    return false;
  }

  const selected = await selectCabinetByName(page, cab.name);
  if (!selected) {
    console.log('⚠️ Не удалось выбрать кабинет по имени:', cab.name);
    await page.screenshot({ path: `wb_debug_select_${cab.id}.png` }).catch(() => {});
    return false;
  }

  await page.waitForTimeout(3000);
  resetCaptured();
  await gotoFunnel(page);

  const captured = await waitForCapture(getCaptured);
  if (!captured) {
    console.log('⚠️ Не пойман sales-funnel/report для', cab.name);
    await page.screenshot({ path: `wb_debug_funnel_${cab.id}.png` }).catch(() => {});
    return false;
  }

  const sellerToken = await page.evaluate(() => localStorage.getItem('wb-eu-portal.seller-token') || '').catch(() => '');
  if (sellerToken) captured.headers['wb-seller-lk'] = sellerToken;

  const state = await context.storageState();
  const decoded = decodeJwt(captured.headers['wb-seller-lk']);

  tokensByCab[String(cab.id)] = {
    cab_id: String(cab.id),
    cab_name: cab.name,
    wb_seller_lk: captured.headers['wb-seller-lk'],
    authorizev3: captured.headers['authorizev3'],
    session_json: JSON.stringify(state),
    decoded_payload: decoded,
    captured_at: captured.at,
  };

  console.log('✅ Сохранено. supplier:', decoded?.data?.['Z-Sfid'] || 'n/a');
  await saveTokens(tokensByCab);
  return true;
}

// Автоматический режим: перебираем все кабинеты из БД.
async function autoCollect(page, context, tokensByCab, getCaptured, resetCaptured) {
  const client = await pool.connect();
  let cabs = [];
  try {
    const { rows } = await client.query(`SELECT id, name FROM cabs ORDER BY id`);
    cabs = rows;
  } finally {
    client.release();
  }

  if (!cabs.length) {
    console.log('В БД нет кабинетов. Добавь кабинеты в админке сначала.');
    return;
  }

  const allCabNames = cabs.map(c => c.name);
  console.log(`Найдено кабинетов в БД: ${cabs.length}`);
  let ok = 0, fail = 0;

  for (const cab of cabs) {
    try {
      const success = await captureCabinetTokens(page, context, cab, tokensByCab, allCabNames, getCaptured, resetCaptured);
      if (success) ok++; else fail++;
    } catch (e) {
      console.error(`Ошибка на кабинете ${cab.name}:`, e.message);
      fail++;
    }
    await page.waitForTimeout(2000);
  }

  console.log(`\nГотово: ${ok} успешно, ${fail} с ошибками`);
}

// Ручной режим: пользователь переключает кабинеты сам.
async function manualCollect(page, context, tokensByCab, getCaptured) {
  console.log('1. Залогинься в WB Partners, если нужно');
  console.log('2. Перейди: Аналитика → Воронка продаж');
  console.log('3. Для каждого кабинета:');
  console.log('   - введи cab_id из нашего приложения');
  console.log('   - переключи кабинет в WB Partners (правый верхний угол)');
  console.log('   - дождись загрузки воронки и нажми Enter');
  console.log('Пустой cab_id — завершить.\n');

  while (true) {
    const cabId = await ask('cab_id (или Enter для выхода): ');
    if (!cabId.trim()) break;
    console.log('Жду, пока ты переключишь кабинет и загрузишь воронку...');
    await ask('Нажми Enter после загрузки воронки: ');

    const lastCaptured = getCaptured();
    if (!lastCaptured || !lastCaptured.headers['wb-seller-lk']) {
      console.log('⚠️ Токен не пойман. Попробуй ещё раз.');
      continue;
    }

    const sellerToken = await page.evaluate(() => localStorage.getItem('wb-eu-portal.seller-token') || '').catch(() => '');
    if (sellerToken) lastCaptured.headers['wb-seller-lk'] = sellerToken;

    const state = await context.storageState();
    const decoded = decodeJwt(lastCaptured.headers['wb-seller-lk']);
    tokensByCab[cabId.trim()] = {
      cab_id: cabId.trim(),
      wb_seller_lk: lastCaptured.headers['wb-seller-lk'],
      authorizev3: lastCaptured.headers['authorizev3'],
      session_json: JSON.stringify(state),
      decoded_payload: decoded,
      captured_at: lastCaptured.at,
    };
    console.log('✅ Сохранено. supplier:', decoded?.data?.['Z-Sfid'] || 'n/a');
    await saveTokens(tokensByCab);
  }
}

// Отправка результата в API, если задан UPLOAD_API_URL (например http://localhost:3001).
async function uploadToApi(tokensByCab) {
  const url = process.env.UPLOAD_API_URL;
  if (!url || !Object.keys(tokensByCab).length) return;
  try {
    const res = await fetch(`${url}/api/settings/partner-cab-tokens`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tokensByCab),
    });
    const data = await res.json();
    console.log('Загрузка в API:', res.status, JSON.stringify(data));
  } catch (e) {
    console.error('Не удалось загрузить токены в API:', e.message);
  }
}

(async () => {
  const tokensByCab = {};
  let lastCaptured = null;
  const getCaptured = () => lastCaptured;
  const resetCaptured = () => { lastCaptured = null; };

  const headless = process.env.HEADLESS !== 'false';
  // На сервере (headless) пробуем автоматическое переключение.
  // Локально с открытым браузером — ручной режим по умолчанию.
  const auto = process.env.AUTO !== undefined
    ? process.env.AUTO !== 'false'
    : headless;

  const browser = await chromium.launch({ headless });
  const contextOptions = {
    viewport: { width: 1400, height: 900 },
    locale: 'ru-RU',
  };
  if (fs.existsSync(SESSION_FILE)) {
    contextOptions.storageState = SESSION_FILE;
    console.log('Использую сохранённую сессию:', SESSION_FILE);
  }
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();

  // Единый перехватчик запросов воронки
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
  await page.screenshot({ path: 'wb_partners_debug.png' }).catch(() => {});

  if (auto) {
    console.log('Автоматический режим: пробую переключить кабинеты сам...');
    await autoCollect(page, context, tokensByCab, getCaptured, resetCaptured);
  } else {
    await manualCollect(page, context, tokensByCab, getCaptured);
  }

  await context.storageState({ path: SESSION_FILE });
  await browser.close();
  rl.close();

  await uploadToApi(tokensByCab);
  await pool.end();
  console.log('Готово. Токены сохранены в', OUTPUT_FILE);
  console.log('Сессия сохранена в', SESSION_FILE);
})();
