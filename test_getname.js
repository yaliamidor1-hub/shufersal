import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: false, slowMo: 80 });
const page = await browser.newPage();

await page.goto('https://www.shufersal.co.il/online/he/search?q=אבוקדו&pageSize=20',
  { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(3000);

// Dismiss DY modal
try {
  await page.waitForSelector('.dy-modal-container', { timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
} catch {}

// Wait for tiles
await page.waitForSelector('.tile', { timeout: 10000 });

const results = await page.evaluate(() => {
  const tiles = document.querySelectorAll('.tile');
  const searchTerm = 'אבוקדו';
  const searchWords = searchTerm.split(' ').filter(w => w.length > 1);

  return [...tiles].slice(0, 5).map(tile => {
    const allText = tile.innerText || '';
    const lines = allText.split('\n').map(l => l.trim()).filter(l => l.length > 1);

    let bestLine = '';
    let bestScore = -1;

    for (const line of lines) {
      if (/^[\d.,₪%+\-*\s]+$/.test(line)) continue;
      if (/^\d+\s*(גרם|מל|ק"ג|יחידות|יח'|ליטר|ק״ג)/i.test(line)) continue;
      if (/^מחיר/.test(line)) continue;
      if (/^כ-/.test(line)) continue;
      if (/^תוסיפו/.test(line)) continue;
      if (/^ויגן/.test(line)) continue;

      const matches = searchWords.filter(w => line.includes(w)).length;
      const score = searchWords.length > 0 ? matches / searchWords.length : 0.01;

      if (score > bestScore) {
        bestScore = score;
        bestLine = line;
      }
    }

    return { name: bestLine || lines[0] || '', score: bestScore };
  });
});

console.log('Product names found:');
results.forEach((r, i) => console.log(`Tile ${i+1}: "${r.name}" (score: ${r.score})`));

await browser.close();
