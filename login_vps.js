const { chromium } = require('playwright');
const readline = require('readline');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

(async () => {
  const phone = process.argv[2];
  if (!phone) { console.log('Usage: node login_vps.js +77071234567'); process.exit(1); }

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'ru-RU' });
  const page = await context.newPage();

  await page.goto('https://seller.wildberries.ru', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(3000);

  // Вводим телефон
  const phoneInput = await page.$('input[type=tel], input[type=text]');
  if (phoneInput) {
    await phoneInput.fill(phone);
    console.log('Телефон введён:', phone);
    
    // Жмём "Получить код"
    const submitBtn = await page.$('button[type=submit], button');
    if (submitBtn) await submitBtn.click();
    console.log('Кнопка нажата. Жду SMS...');
  }

  // Ждём код от пользователя
  const code = await new Promise(resolve => {
    rl.question('Введи код из SMS: ', resolve);
  });

  // Вводим код
  const codeInput = await page.$('input[type=text], input[type=tel]');
  if (codeInput) {
    await codeInput.fill(code);
    // Жмём подтвердить
    const confirmBtn = await page.$('button[type=submit], button');
    if (confirmBtn) await confirmBtn.click();
  }

  console.log('Жду загрузки...');
  await page.waitForTimeout(5000);

  // Сохраняем сессию
  await context.storageState({ path: './wb_session_vps.json' });
  console.log('Сессия сохранена в wb_session_vps.json');

  await browser.close();
  rl.close();
})();
