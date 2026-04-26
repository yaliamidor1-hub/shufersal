import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: false, slowMo: 80 });
const page = await browser.newPage();
await page.goto('https://www.shufersal.co.il/online/he/A');
await page.waitForLoadState('networkidle');

// dismiss DY modal if present
try {
  await page.waitForSelector('.dy-modal-container', { timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
} catch {}

// search for עגבניות
await page.fill('#js-site-search-input', 'עגבניות');
await page.keyboard.press('Enter');
await page.waitForTimeout(3000);

// print all classes of elements on the page
const classes = await page.evaluate(() => {
  const elements = document.querySelectorAll('[class]');
  const classSet = new Set();
  elements.forEach(el => {
    el.className.split(' ').forEach(c => {
      if (c.includes('product') || c.includes('tile') ||
          c.includes('item') || c.includes('card') ||
          c.includes('grid') || c.includes('Product')) {
        classSet.add(c);
      }
    });
  });
  return [...classSet];
});

console.log('Found product-related classes:');
console.log(JSON.stringify(classes, null, 2));

await browser.close();
