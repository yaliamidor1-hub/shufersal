import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: false, slowMo: 80 });
const page = await browser.newPage();

const shufersalCalls = [];

// Capture ONLY shufersal.co.il API calls
page.on('request', req => {
  const url = req.url();
  if (url.includes('shufersal.co.il') && !url.includes('img') && !url.includes('.svg') && !url.includes('.gif')) {
    shufersalCalls.push({
      method: req.method(),
      url: url,
      postData: req.postData()
    });
    console.log('SHUFERSAL REQUEST:', req.method(), url);
    if (req.postData()) console.log('POST DATA:', req.postData());
  }
});

page.on('response', async res => {
  const url = res.url();
  if (url.includes('shufersal.co.il') && !url.includes('img') && !url.includes('.svg')) {
    console.log('SHUFERSAL RESPONSE:', res.status(), url);
    try {
      const text = await res.text();
      if (text.length < 2000 && (text.includes('cart') || text.includes('product'))) {
        console.log('RESPONSE BODY:', text.substring(0, 500));
      }
    } catch {}
  }
});

await page.goto('https://www.shufersal.co.il/online/he/search?q=אבוקדו&pageSize=20',
  { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3000);

// Dismiss DY modal if present
try {
  await page.waitForSelector('.dy-modal-container', { timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
} catch {}

console.log('\n--- Now clicking הוספה button ---\n');
// Click the first הוספה button
await page.locator('button.js-add-to-cart.miglog-btn-add').first().click({ force: true });
await page.waitForTimeout(5000);

console.log('\n--- All Shufersal API calls:', shufersalCalls.length, '---');
await browser.close();
