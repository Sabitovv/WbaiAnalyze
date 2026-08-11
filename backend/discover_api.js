const { chromium } = require('playwright');
const fs = require('fs');

(async () => {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    viewport: { width: 1400, height: 900 },
    locale: 'ru-RU',
    storageState: fs.existsSync('./wb_session.json') ? './wb_session.json' : undefined,
  });
  const page = await context.newPage();

  let funnelRequest = null;
  let funnelResponse = null;

  page.on('request', (req) => {
    if (req.url().includes('sales-funnel/report')) {
      funnelRequest = {
        url: req.url(),
        method: req.method(),
        headers: req.headers(),
        postData: req.postData(),
      };
    }
  });

  page.on('response', async (resp) => {
    if (resp.url().includes('sales-funnel/report')) {
      const json = await resp.json();
      funnelResponse = json;
      console.log('CAPTURED sales-funnel/report!');
    }
  });

  await page.goto('https://seller.wildberries.ru', { waitUntil: 'domcontentloaded', timeout: 30000 });

  console.log('1. Залогинься если нужно');
  console.log('2. Аналитика → Воронка продаж');
  console.log('3. Выбери кабинет Томми Арико');
  console.log('4. Период 24.07-31.07');
  console.log('5. Нажми Enter когда данные загрузятся');

  await new Promise(r => process.stdin.once('data', r));

  fs.writeFileSync('./funnel_request.json', JSON.stringify(funnelRequest, null, 2));
  fs.writeFileSync('./funnel_response.json', JSON.stringify(funnelResponse, null, 2));
  await context.storageState({ path: './wb_session.json' });

  console.log('Готово: funnel_request.json + funnel_response.json');
  await browser.close();
})();
