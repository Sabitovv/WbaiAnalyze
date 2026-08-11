// Логин в WB Partners на сервере: телефон → СМС-код → сохранённая сессия.
// Браузер живёт в памяти между HTTP-запросами (start → submitCode).
// Капчу программно не обходим: если WB её покажет, статус станет 'captcha'.

const { chromium } = require('playwright');
const fs = require('fs');

const SESSION_FILE = './wb_session.json';

const state = {
  status: 'idle', // idle | waiting_code | captcha | authorized | error
  phone: null,
  error: null,
  browser: null,
  context: null,
  page: null,
  startedAt: null,
};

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

async function cleanup() {
  try { if (state.browser) await state.browser.close(); } catch { /* ignore */ }
  state.browser = null;
  state.context = null;
  state.page = null;
}

async function setStatus(status, error = null) {
  state.status = status;
  state.error = error;
  console.log(`WB Partners login: ${status}${error ? ' — ' + error : ''}`);
}

// Найти первый видимый элемент из списка селекторов.
async function firstVisible(page, selectors) {
  for (const sel of selectors) {
    let els = [];
    try { els = await page.$$(sel); } catch { continue; }
    for (const el of els) {
      if (await el.isVisible().catch(() => false)) return el;
    }
  }
  return null;
}

async function detectCaptcha(page) {
  const el = await firstVisible(page, [
    'iframe[src*="captcha" i]',
    '[class*="captcha" i]',
    '[id*="captcha" i]',
    'img[src*="captcha" i]',
    'text=/я не робот/i',
  ]);
  return !!el;
}

async function start(phone) {
  if (state.status === 'waiting_code' || state.status === 'authorized') {
    throw new Error('Логин уже запущен. Сначала введите код или дождитесь таймаута.');
  }
  if (!phone || !/^[+\d][\d\s()\-]{9,}$/.test(String(phone).trim())) {
    throw new Error('Неверный формат телефона');
  }

  await cleanup();
  state.phone = String(phone).trim();
  state.startedAt = new Date().toISOString();

  const browser = await chromium.launch(launchOptions());
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    locale: 'ru-RU',
  });
  const page = await context.newPage();
  state.browser = browser;
  state.context = context;
  state.page = page;

  await page.goto('https://seller.wildberries.ru', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(3000);

  // Уже залогинены (вряд ли без сессии, но проверим)
  const sellerToken = await page.evaluate(() => localStorage.getItem('wb-eu-portal.seller-token') || '').catch(() => '');
  if (sellerToken) {
    await saveSession(context);
    await setStatus('authorized');
    await cleanup();
    return getStatus();
  }

  // Поле телефона
  const phoneSelectors = [
    'input[type="tel"]',
    'input[autocomplete="tel"]',
    'input[name*="phone" i]',
    'input[placeholder*="телефон" i]',
    'input[placeholder*="phone" i]',
    'input[placeholder*="999"]',
    'input[inputmode="tel"]',
    'input[inputmode="numeric"]',
  ];
  let phoneInput = await firstVisible(page, phoneSelectors);

  // Мы на лендинге — сначала жмём «Войти» / «Sign In»
  if (!phoneInput) {
    const signInBtn = await firstVisible(page, [
      'button:has-text("Войти")',
      'a:has-text("Войти")',
      'button:has-text("Sign In")',
      'a:has-text("Sign In")',
      'button:has-text("Sign in")',
      'a:has-text("Sign in")',
    ]);
    if (signInBtn) {
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {}),
        signInBtn.click(),
      ]);
      await page.waitForTimeout(4000);
      phoneInput = await firstVisible(page, phoneSelectors);
    }
  }

  // Последний fallback: любое видимое текстовое поле на странице логина
  if (!phoneInput) {
    phoneInput = await firstVisible(page, [
      'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="submit"]):not([type="button"])',
    ]);
  }

  if (!phoneInput) {
    await page.screenshot({ path: 'wb_login_debug.png' }).catch(() => {});
    await setStatus('error', 'Не найдено поле ввода телефона (см. wb_login_debug.png)');
    await cleanup();
    return getStatus();
  }

  // Нормализуем телефон: только цифры, без кода страны (маска уже содержит +7)
  let digits = state.phone.replace(/\D/g, '');
  if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) {
    digits = digits.slice(1);
  }

  // Казахстанский номер (нац. часть начинается с 7) — переключаем флаг страны,
  // иначе WB валидирует как российский и пишет «Invalid phone number».
  if (digits.startsWith('7')) {
    let flagBtn = await firstVisible(page, [
      '[class*="flag" i]',
      '[class*="country" i]',
      '[class*="prefix" i]',
      '[class*="PhoneSelect" i]',
    ]);
    if (!flagBtn) {
      // Fallback: клик по левой части поля ввода (там флаг и стрелка)
      try {
        const box = await phoneInput.boundingBox();
        if (box) {
          await page.mouse.click(box.x + 25, box.y + box.height / 2);
          flagBtn = true;
        }
      } catch { /* ignore */ }
    } else {
      await flagBtn.click().catch(() => {});
    }
    if (flagBtn) {
      await page.waitForTimeout(1500);
      const kzOption = await firstVisible(page, [
        'text=/Казахстан/i',
        'text=/Kazakhstan/i',
        'text=/Qazaqstan/i',
        'text=/\\bKZ\\b/',
      ]);
      if (kzOption) {
        await kzOption.click().catch(() => {});
        await page.waitForTimeout(1000);
      }
    }
  }

  await phoneInput.click();
  await phoneInput.fill(digits);
  await page.waitForTimeout(1500);

  // Кнопка «Получить код» / «Войти» / «Далее» — может появиться после ввода номера
  const submitSelectors = [
    'button:has-text("Получить код")',
    'button:has-text("Войти")',
    'button:has-text("Далее")',
    'button:has-text("Отправить")',
    'button:has-text("Get code")',
    'button:has-text("Continue")',
    'button:has-text("Next")',
    'button:has-text("Sign in")',
    'button[type="submit"]',
  ];
  let submitBtn = null;
  const btnWaitStart = Date.now();
  while (Date.now() - btnWaitStart < 10000 && !submitBtn) {
    submitBtn = await firstVisible(page, submitSelectors);
    if (!submitBtn) await page.waitForTimeout(500);
  }
  if (!submitBtn) {
    // Многие формы отправляются по Enter
    await phoneInput.press('Enter').catch(() => {});
    await page.waitForTimeout(4000);
  } else {
    await submitBtn.click();
    await page.waitForTimeout(4000);
  }

  // Проверяем, что WB не отклонил номер
  const invalidMsg = await firstVisible(page, [
    'text=/invalid phone/i',
    'text=/неверный номер/i',
    'text=/некорректн/i',
    'text=/invalid number/i',
  ]);
  if (invalidMsg) {
    await page.screenshot({ path: 'wb_login_debug.png' }).catch(() => {});
    await setStatus('error', 'WB отклонил номер как невалидный (проверь страну/номер)');
    await cleanup();
    return getStatus();
  }

  if (await detectCaptcha(page)) {
    await page.screenshot({ path: 'wb_login_captcha.png' }).catch(() => {});
    if (!launchOptions().headless) {
      // Видимый браузер: пользователь решает капчу вручную в окне
      await setStatus('captcha_manual', 'Решите капчу в открытом окне браузера');
      return getStatus();
    }
    await setStatus('captcha', 'WB показал капчу. Повторите попытку позже или войдите вручную.');
    await cleanup();
    return getStatus();
  }

  await page.screenshot({ path: 'wb_login_code.png' }).catch(() => {});
  await setStatus('waiting_code');
  return getStatus();
}

// После ручного решения капчи (видимый режим): ждём появления поля кода.
async function continueAfterCaptcha() {
  if (state.status !== 'captcha_manual' || !state.page) {
    throw new Error('Нет активной капчи для продолжения');
  }
  const page = state.page;
  const startWait = Date.now();
  while (Date.now() - startWait < 180000) {
    // Если капча исчезла и появилось поле кода — продолжаем
    const codeInput = await firstVisible(page, [
      'input[autocomplete="one-time-code"]',
      'input[placeholder*="код" i]',
      'input[name*="code" i]',
      'input[inputmode="numeric"]',
      'input[maxlength="1"]',
    ]);
    if (codeInput) {
      await setStatus('waiting_code');
      return getStatus();
    }
    // Возможно, капча была последним шагом и мы уже авторизованы
    const sellerToken = await page.evaluate(() => localStorage.getItem('wb-eu-portal.seller-token') || '').catch(() => '');
    if (sellerToken) {
      await saveSession(state.context);
      await setStatus('authorized');
      await cleanup();
      return getStatus();
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  await setStatus('error', 'Таймаут ожидания поля кода после капчи');
  await cleanup();
  return getStatus();
}

async function submitCode(pool, code) {
  if (state.status !== 'waiting_code' || !state.page) {
    throw new Error('Сначала запустите логин (start)');
  }
  const page = state.page;

  // Пользователь мог ввести код вручную в видимом браузере — проверяем авторизацию первым делом
  const alreadyToken = await page.evaluate(() => localStorage.getItem('wb-eu-portal.seller-token') || '').catch(() => '');
  if (alreadyToken) {
    await saveSession(state.context);
    await setStatus('authorized');
    await cleanup();
    return getStatus();
  }

  const digits = String(code || '').replace(/\D/g, '');
  if (digits.length < 4) throw new Error('Код должен содержать минимум 4 цифры');

  // OTP-поля: несколько односимвольных инпутов
  let filled = false;
  try {
    const inputs = await page.$$('input[maxlength="1"]');
    const visible = [];
    for (const i of inputs) {
      if (await i.isVisible().catch(() => false)) visible.push(i);
    }
    if (visible.length >= digits.length) {
      for (let i = 0; i < digits.length; i++) {
        await visible[i].fill(digits[i]);
      }
      filled = true;
    }
  } catch { /* fallback */ }

  if (!filled) {
    const codeInput = await firstVisible(page, [
      'input[autocomplete="one-time-code"]',
      'input[placeholder*="код" i]',
      'input[name*="code" i]',
      'input[inputmode="numeric"]',
      'input[type="number"]',
    ]);
    if (!codeInput) {
      await page.screenshot({ path: 'wb_login_debug.png' }).catch(() => {});
      await setStatus('error', 'Не найдено поле ввода кода (см. wb_login_debug.png)');
      return getStatus();
    }
    await codeInput.click();
    await codeInput.fill(digits);
  }

  // Кнопка подтверждения (может отсутствовать — код отправляется сам)
  const confirmBtn = await firstVisible(page, [
    'button:has-text("Войти")',
    'button:has-text("Подтвердить")',
    'button:has-text("Далее")',
    'button[type="submit"]',
  ]);
  if (confirmBtn) await confirmBtn.click().catch(() => {});

  // Ждём авторизацию: seller-token в localStorage или уход со страницы логина
  const startWait = Date.now();
  while (Date.now() - startWait < 60000) {
    const sellerToken = await page.evaluate(() => localStorage.getItem('wb-eu-portal.seller-token') || '').catch(() => '');
    if (sellerToken) {
      await saveSession(state.context);
      await setStatus('authorized');
      const context = state.context;
      await cleanup();
      // Закрываем браузер после сохранения сессии
      try { if (context) await context.close(); } catch { /* ignore */ }
      return getStatus();
    }
    if (await detectCaptcha(state.page)) {
      await setStatus('captcha', 'WB показал капчу после ввода кода');
      await cleanup();
      return getStatus();
    }
    await new Promise(r => setTimeout(r, 1500));
  }

  await page.screenshot({ path: 'wb_login_debug.png' }).catch(() => {});
  await setStatus('error', 'Таймаут ожидания авторизации (60с). Возможно, неверный код.');
  await cleanup();
  return getStatus();
}

async function saveSession(context) {
  const storageState = await context.storageState();
  const json = JSON.stringify(storageState);
  fs.writeFileSync(SESSION_FILE, json);

  // Сохраняем в app_settings, чтобы collect/парсер брали оттуда
  if (saveSession.pool) {
    try {
      await saveSession.pool.query(
        `INSERT INTO app_settings (key, value) VALUES ('wb_partner_session', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [json]
      );
    } catch (e) {
      console.error('Не удалось сохранить сессию в app_settings:', e.message);
    }
  }
}

function attachPool(pool) {
  saveSession.pool = pool;
}

function getStatus() {
  return {
    status: state.status,
    phone: state.phone,
    error: state.error,
    startedAt: state.startedAt,
  };
}

// Live-скриншот текущей страницы логина (для наблюдения за headless-браузером).
async function takeScreenshot() {
  if (!state.page) return null;
  try {
    return await state.page.screenshot({ type: 'png' });
  } catch { return null; }
}

module.exports = { start, submitCode, continueAfterCaptcha, getStatus, takeScreenshot, attachPool };
