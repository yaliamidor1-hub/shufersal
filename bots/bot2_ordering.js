import { chromium } from 'playwright';
import dotenv from 'dotenv';

dotenv.config();

const SHUFERSAL_URL = 'https://www.shufersal.co.il/online/he/A';
const CART_URL = 'https://www.shufersal.co.il/online/he/cart';
const SEARCH_BASE = 'https://www.shufersal.co.il/online/he/search?q=';

async function safeScreenshot(page, path) {
  try { await page.screenshot({ path }); } catch (_) {}
}

async function dismissDyModal(page) {
  const modal = page.locator('.dy-modal-container').first();
  if (!await modal.isVisible({ timeout: 5000 }).catch(() => false)) return;

  const closeBtn = modal.locator('[aria-label="close"], [aria-label="Close"], [class*="close"]').first();
  if (await closeBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
    await closeBtn.click().catch(() => {});
    await page.waitForTimeout(1000);
    return;
  }

  await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
  if (await modal.isVisible({ timeout: 500 }).catch(() => false)) {
    await page.mouse.click(10, 10);
    await page.waitForTimeout(1000);
  }
}

// Returns the current cart item count shown in the header
async function cartCount(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.miglog-cart-summary-itemnum, [class*="cart-count"], [class*="cartCount"]');
    return el ? parseInt(el.innerText) || 0 : 0;
  });
}

// Navigate directly to search results URL — avoids race condition from search bar
// Falls back to first-word-only query if no tiles found or all scores are zero
async function navigateToSearch(page, name) {
  const url = SEARCH_BASE + encodeURIComponent(name) + '&pageSize=20';
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  let tileCount = 0;
  try {
    await page.waitForSelector('.tile', { timeout: 10000 });
    tileCount = await page.locator('.tile').count();
  } catch {}

  if (tileCount === 0) {
    const shortQuery = name.split(' ')[0];
    console.log(`No tiles for "${name}", retrying with "${shortQuery}"`);
    const fallbackUrl = SEARCH_BASE + encodeURIComponent(shortQuery) + '&pageSize=20';
    await page.goto(fallbackUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);
    await page.waitForSelector('.tile', { timeout: 10000 });
    return;
  }

  // Check if all tiles score zero against the full name — retry with first word
  const bestScore = await page.evaluate((n) => {
    const words = n.split(' ').filter(w => w.length > 1);
    let top = 0;
    document.querySelectorAll('.tile').forEach(tile => {
      const text = tile.innerText || '';
      const matches = words.filter(w => text.includes(w)).length;
      const score = words.length > 0 ? matches / words.length : 0;
      if (score > top) top = score;
    });
    return top;
  }, name);

  if (bestScore === 0) {
    const shortQuery = name.split(' ')[0];
    console.log(`All tiles scored 0 for "${name}", retrying with "${shortQuery}"`);
    const fallbackUrl = SEARCH_BASE + encodeURIComponent(shortQuery) + '&pageSize=20';
    await page.goto(fallbackUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2000);
    await page.waitForSelector('.tile', { timeout: 10000 });
  }
}

async function findBestTile(page, productName) {
  return await page.evaluate((name) => {
    const tiles = document.querySelectorAll('.tile');
    const searchWords = name.split(' ').filter(w => w.length > 1);

    const scored = [];

    tiles.forEach((tile, i) => {
      const text = tile.innerText || '';
      const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 1);

      // Calculate name match score
      const tileText = lines.join(' ');
      const nameWords = tileText.split(' ').filter(w => w.length > 1);
      const matches = searchWords.filter(sw =>
        nameWords.some(nw =>
          nw.includes(sw) || sw.includes(nw) ||
          (sw.length > 3 && nw.includes(sw.slice(0, -2))) ||
          (nw.length > 3 && sw.includes(nw.slice(0, -2)))
        )
      ).length;
      const nameScore = searchWords.length > 0 ? matches / searchWords.length : 0;

      // Skip tiles with no name match
      if (nameScore === 0) return;

      // Extract price
      let price = Infinity;
      for (const line of lines) {
        const priceMatch = line.match(/(\d+\.?\d*)\s*₪/) ||
                           line.match(/₪\s*(\d+\.?\d*)/);
        if (priceMatch) {
          const p = parseFloat(priceMatch[1]);
          if (p > 0 && p < price) price = p;
        }
      }

      // Combined score: name match is primary, price is secondary
      // Normalize price (lower is better) - use 1/price so higher score = cheaper
      const priceScore = price === Infinity ? 0 : 1 / price;

      // Weight: 70% name match, 30% price
      const totalScore = (nameScore * 0.7) + (priceScore * 0.3);

      const tileName = lines.find(l =>
        !/^[\d.,₪%+\-*\s]+$/.test(l) && l.length > 2
      ) || lines[0] || '';

      scored.push({ index: i, name: tileName, score: totalScore });
    });

    scored.sort((a, b) => b.score - a.score);
    const best = scored[0] || { index: 0, score: -1 };
    return { index: best.index, score: best.score, topTiles: scored };
  }, productName);
}

async function findNextBestTile(page, productName, skipIndex) {
  return await page.evaluate((name, skip) => {
    const tiles = document.querySelectorAll('.tile');
    const searchWords = name.split(' ').filter(w => w.length > 1);

    let bestIndex = null;
    let bestScore = -1;

    tiles.forEach((tile, i) => {
      if (i === skip) return;
      const text = tile.innerText || '';
      const lines = text.split('\n').map(l => l.trim()).filter(l => l.length > 1);
      const tileText = lines.join(' ');
      const nameWords = tileText.split(' ').filter(w => w.length > 1);
      const matches = searchWords.filter(sw =>
        nameWords.some(nw =>
          nw.includes(sw) || sw.includes(nw) ||
          (sw.length > 3 && nw.includes(sw.slice(0, -2))) ||
          (nw.length > 3 && sw.includes(nw.slice(0, -2)))
        )
      ).length;
      const nameScore = searchWords.length > 0 ? matches / searchWords.length : 0;
      if (nameScore === 0) return;

      let price = Infinity;
      for (const line of lines) {
        const priceMatch = line.match(/(\d+\.?\d*)\s*₪/) || line.match(/₪\s*(\d+\.?\d*)/);
        if (priceMatch) {
          const p = parseFloat(priceMatch[1]);
          if (p > 0 && p < price) price = p;
        }
      }
      const priceScore = price === Infinity ? 0 : 1 / price;
      const totalScore = (nameScore * 0.7) + (priceScore * 0.3);

      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestIndex = i;
      }
    });

    return bestIndex !== null ? { index: bestIndex, score: bestScore } : null;
  }, productName, skipIndex);
}

async function getCardName(tile, searchTerm = '') {
  return await tile.evaluate((el, term) => {
    const allText = el.innerText || '';
    const lines = allText.split('\n').map(l => l.trim()).filter(l => l.length > 1);
    const searchWords = term.split(' ').filter(w => w.length > 1);

    let bestLine = '';
    let bestScore = -1;

    for (const line of lines) {
      if (/^[\d.,₪%+\-*\s]+$/.test(line)) continue;
      if (/^\d+\s*(גרם|מל|ק"ג|יחידות|יח'|ליטר|ק״ג)/i.test(line)) continue;
      if (/^מחיר/.test(line)) continue;
      if (/^כ-/.test(line)) continue;
      if (/^תוסיפו/.test(line)) continue;
      if (/^ויגן/.test(line)) continue;
      if (line.includes('₪')) continue;
      if (line.startsWith('ב-')) continue;
      if (/^\d/.test(line)) continue;
      if (line.includes("יח'")) continue;
      if (line.includes('מבצע')) continue;

      const matches = searchWords.filter(w => line.includes(w)).length;
      const score = searchWords.length > 0 ? matches / searchWords.length : 0.01;

      if (score > bestScore) {
        bestScore = score;
        bestLine = line;
      }
    }

    return bestLine || lines[0] || '';
  }, searchTerm);
}


async function setQuantity(page, tile, quantity) {
  if (quantity <= 1) return;

  try {
    await tile.scrollIntoViewIfNeeded();
    await tile.hover();
    await page.waitForTimeout(300);

    // Use Playwright's keyboard to type quantity
    const input = tile.locator('input.spinContainer').first();
    await input.click({ clickCount: 3 }); // triple click to select all
    await page.keyboard.type(String(quantity));
    await page.waitForTimeout(300);

    const val = await input.inputValue();
    console.log(`Input value set to: ${val}`);
  } catch (e) {
    console.log(`setQuantity error: ${e.message}`);
  }
}

async function claudePickReplacement(productName, productPrice, replacements) {
  const options = replacements.map((r, i) =>
    `${i}: ${r.name} | מחיר: ${r.price}`
  ).join('\n');

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 50,
      messages: [{
        role: 'user',
        content: `המוצר "${productName}" חסר במלאי.
מחיר מקורי: ${productPrice}

תחליפים זמינים:
${options}

כללים:
1. בחר תחליף קרוב בשם ובסוג המוצר
2. העדף מחיר קרוב למקורי
3. אם אין תחליף ראוי — ענה "none"

ענה ONLY עם מספר האינדקס או "none".`
      }]
    })
  });

  const data = await response.json();
  const answer = data.content[0].text.trim();
  if (answer.toLowerCase().includes('none')) return null;
  const idx = parseInt(answer.replace(/\D/g, ''));
  return isNaN(idx) ? null : idx;
}

async function claudePickBestTile(productName, tiles) {
  const options = tiles.slice(0, 8).map((t, i) => ({
    index: t.index ?? i,
    name: t.name,
    price: t.priceNum
  }));

  console.log(`Asking Claude to pick from ${tiles.length} tiles for "${productName}"`);
  tiles.slice(0, 8).forEach((t, i) => console.log(`  ${t.index ?? i}: ${t.name} | ${t.priceNum}`));

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 50,
      messages: [{
        role: 'user',
        content: `המוצר המבוקש: "${productName}"

אפשרויות זמינות בסופרמרקט:
${options.map(o => `${o.index}: ${o.name} | מחיר: ${o.price}`).join('\n')}

כללים:
1. בחר את המוצר הכי קרוב לבקשה מבחינת סוג ואיכות
2. אם יש שני מוצרים דומים באותה רמה — בחר את הזול יותר
3. אם אין שום התאמה הגיונית — ענה "none"

ענה ONLY עם מספר האינדקס (0-7) או "none".`
      }]
    })
  });

  const data = await response.json();
  const answer = data.content[0].text.trim();
  if (answer.toLowerCase().includes('none')) return null;
  const idx = parseInt(answer.replace(/\D/g, ''));
  console.log(`Claude answered: "${answer}" → index ${idx}`);
  return isNaN(idx) ? null : idx;
}

async function login(page) {
  console.log('Navigating to login page...');
  await page.goto('https://www.shufersal.co.il/online/he/login',
    { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);

  // Fill email - confirmed selector: #j_username
  await page.fill('#j_username', process.env.SHUFERSAL_EMAIL);
  await page.waitForTimeout(300);

  // Fill password - confirmed selector: #j_password
  await page.fill('#j_password', process.env.SHUFERSAL_PASSWORD);
  await page.waitForTimeout(300);

  // Click login button
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')]
      .find(b => b.textContent?.trim().includes('כניסה'));
    if (btn) btn.click();
  });

  await page.waitForTimeout(4000);
  console.log('✅ Logged in');
}

// Handle address popup: city → street → number → close delivery time
async function handleAddressPopup(page, address) {
  // Wait a bit for popup to potentially appear
  await page.waitForTimeout(2000);

  // Check if cityInput is visible
  const cityInputVisible = await page.evaluate(() => {
    const el = document.querySelector('#cityInput');
    return el && el.offsetParent !== null;
  });

  console.log('Address popup visible:', cityInputVisible);

  if (!cityInputVisible) {
    console.log('No address popup — already logged in with saved address, skipping');
    return;
  }

  console.log('City input found, filling...');

  // Click directly on the input
  await page.click('#cityInput');
  await page.waitForTimeout(500);

  // Type city name character by character
  await page.keyboard.type(address.city, { delay: 200 });
  await page.waitForTimeout(2000);

  // Check if dropdown appeared
  const dropdown = await page.$('.vs__dropdown-menu');
  console.log('Dropdown appeared:', !!dropdown);

  if (dropdown) {
    await page.click('.vs__dropdown-menu li:first-child, .vs__dropdown-option:first-child');
    await page.waitForTimeout(1000);
  } else {
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(300);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1000);
  }

  // Click להמשך button (city screen)
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('להמשך'));
    if (btn) btn.click();
  });
  console.log('Clicked להמשך');
  await page.waitForTimeout(2000);

  // Debug: log all inputs on screen
  await page.waitForTimeout(1000);
  const allInputsDebug = await page.evaluate(() => {
    return [...document.querySelectorAll('input')].map(el => ({
      id: el.id,
      type: el.type,
      placeholder: el.placeholder,
      disabled: el.disabled,
      className: el.className.substring(0, 50),
      visible: el.offsetParent !== null
    }));
  });
  console.log('All inputs after city step:', JSON.stringify(allInputsDebug, null, 2));

  // Street - same pattern as #cityInput
  await page.waitForTimeout(500);
  const streetInputExists = await page.$('#streetInput');
  console.log('Street input found:', !!streetInputExists);

  if (streetInputExists) {
    await page.click('#streetInput');
    await page.waitForTimeout(500);
    await page.keyboard.type(address.street, { delay: 200 });
    await page.waitForTimeout(2000);

    const streetDropdown = await page.$('.vs__dropdown-menu');
    console.log('Street dropdown appeared:', !!streetDropdown);

    if (streetDropdown) {
      await page.click('.vs__dropdown-menu li:first-child, .vs__dropdown-option:first-child');
      console.log('Selected street option');
    } else {
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(300);
      await page.keyboard.press('Enter');
    }
    await page.waitForTimeout(500);
  }

  // Number - type="text" input with placeholder מספר
  await page.fill('input[placeholder="מספר"]', String(address.number));
  console.log('Filled number:', address.number);
  await page.waitForTimeout(500);

  await page.waitForTimeout(1000);

  // Click final להמשך (street screen)
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('להמשך'));
    if (btn) btn.click();
  });
  console.log('Clicked final להמשך');

  // Close delivery time popup
  await page.waitForTimeout(2000);
  await page.keyboard.press('Escape');
}

export async function runOrdering(session, keepOpen = false) {
  let browser, context, page;
  browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--disable-features=IsolateOrigins,site-per-process',
    ],
  });
  context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 800 },
  });
  page = await context.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });
  console.log('✅ Browser launched');
  page.setDefaultTimeout(30000);

  try {
    // Intercept network requests to confirm cart adds reach the server
    page.on('request', req => {
      const url = req.url();
      if (url.includes('cart') || url.includes('Cart') || url.includes('entry') || url.includes('basket')) {
        console.log('🌐 Cart request:', req.method(), url.slice(0, 120));
      }
    });

    // Login fresh each run (headless cloud — no saved session)
    await login(page);

    // Step 2: Clear cart via side panel
    // Click cart icon to open side panel
    await page.goto('https://www.shufersal.co.il/online/he/A',
      { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(2000);

    // Open cart side panel
    await page.evaluate(() => {
      const cartIcon = document.querySelector('.js-cart-btn, .miglog-cart, [class*="cart-btn"]');
      if (cartIcon) cartIcon.click();
    });
    await page.waitForTimeout(1000);

    // Click ניקוי הסל - confirmed selector: a.miglog-text3 in div.deleteCartContainer
    const cleared = await page.evaluate(() => {
      const container = document.querySelector('.deleteCartContainer');
      if (container) {
        const btn = container.querySelector('a.miglog-text3');
        if (btn) { btn.click(); return true; }
      }
      return false;
    });

    if (cleared) {
      await page.waitForTimeout(1500);

      // Click confirm button - confirmed selector from DevTools
      const confirmed = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('button.btn-radius.outline, button[data-miglog-role]')];
        const confirmBtn = btns.find(b =>
          b.textContent?.includes('כן, רוקנו') ||
          b.textContent?.includes('רוקנו את הסל')
        );
        if (confirmBtn) { confirmBtn.click(); return true; }
        return false;
      });

      await page.waitForTimeout(1500);
      console.log('🗑️ Cart cleared, confirmed:', confirmed);
    } else {
      console.log('🗑️ Cart already empty');
    }

    // Step 3: Navigate to home and dismiss DY modal
    await page.goto(SHUFERSAL_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);
    await dismissDyModal(page);

    // Trigger address popup with a dummy search before starting product loop
    const addrParts = (session.address?.address || '').trim().split(/\s+/);
    const addressUsed = {
      city: session.address?.city || 'תל אביב',
      street: addrParts.slice(0, -1).join(' ') || 'הרצל',
      number: addrParts[addrParts.length - 1] || '10',
    };
    await navigateToSearch(page, 'חלב');
    await handleAddressPopup(page, addressUsed);

    // Step 4: Add all products
    const productsLog = [];
    for (let i = 0; i < session.original_list.length; i++) {
      const product = session.original_list[i];
      const entry = {
        product_requested: product.name,
        product_selected: null,
        quantity_requested: product.quantity,
        quantity_set: 0,
        status: 'not_found',
      };

      let succeeded = false;
      for (let attempt = 0; attempt < 2 && !succeeded; attempt++) {
        try {
          await navigateToSearch(page, product.name);
          const tileCount = await page.locator('.tile').count();
          console.log(`Found ${tileCount} tiles for "${product.name}"`);
          let bestTile = await findBestTile(page, product.name);
          console.log(`Top tiles for "${product.name}":`);
          (bestTile.topTiles || []).slice(0, 3).forEach((t, i) =>
            console.log(`  ${i}: "${t.name}" score=${t.score.toFixed(3)}`)
          );
          console.log(`Best score: ${bestTile.score}`);

          if (bestTile.score === 0) {
            console.log(`No match for "${product.name}", retrying with first word...`);
            const shortName = product.name.split(' ')[0];
            await page.goto(
              `https://www.shufersal.co.il/online/he/search?q=${encodeURIComponent(shortName)}&pageSize=20`,
              { waitUntil: 'domcontentloaded', timeout: 15000 }
            );
            await page.waitForTimeout(2000);
            bestTile = await findBestTile(page, product.name);
            console.log(`Top tiles for "${product.name}" (retry):`);
            (bestTile.topTiles || []).slice(0, 3).forEach((t, i) =>
              console.log(`  ${i}: "${t.name}" score=${t.score.toFixed(3)}`)
            );
            console.log(`Best score after retry: ${bestTile.score}`);
          }

          console.log(`⚡ שואל Claude לבחור מוצר עבור "${product.name}"...`);
          const tilesData = await page.evaluate(() =>
            [...document.querySelectorAll('.tile')].slice(0, 8).map((t, i) => ({
              index: i,
              name: t.innerText?.split('\n')
                .map(l => l.trim())
                .filter(l => l.length > 2)
                .filter(l => !l.includes('₪'))
                .filter(l => !l.startsWith('ב-'))
                .filter(l => !l.match(/^\d/))
                .filter(l => !l.includes("יח'"))
                .filter(l => !l.includes('מבצע'))
                [0] || '',
              priceNum: parseFloat(t.innerText?.match(/[\d.]+/)?.[0]) || 0
            }))
          );

          let claudeIdx;
          try {
            claudeIdx = await claudePickBestTile(product.name, tilesData);
          } catch (e) {
            console.log('Claude fallback failed:', e.message);
            claudeIdx = null;
          }
          if (claudeIdx === null) {
            console.log(`❌ Claude: לא נמצאה התאמה עבור "${product.name}"`);
            entry.status = 'not_found';
            succeeded = true;
          } else {
            console.log(`✅ Claude בחר מוצר ${claudeIdx} עבור "${product.name}"`);
            bestTile = { index: claudeIdx, score: 1.0 };
          }

          if (!succeeded) {
            // Check if best tile is out of stock before adding
            const tileHandle = await page.locator('.tile').nth(bestTile.index).elementHandle();
            const isOutOfStock = tileHandle ? await tileHandle.evaluate(el =>
              el.querySelector('.out-of-stock, .miglog-out-of-stock, [class*="out-of-stock"]') !== null ||
              el.textContent?.includes('אזל') ||
              el.textContent?.includes('אין במלאי')
            ) : false;

            if (isOutOfStock) {
              console.log(`⚠️ ${product.name} אזל מהמלאי, מחפש תחליף...`);
              const nextBest = await findNextBestTile(page, product.name, bestTile.index);
              if (nextBest) {
                const subTileLocator = page.locator('.tile').nth(nextBest.index);
                await setQuantity(page, subTileLocator, product.quantity);
                await subTileLocator.scrollIntoViewIfNeeded();
                await subTileLocator.hover();
                await page.waitForTimeout(800);
                const subBtn = subTileLocator.locator('button.js-add-to-cart.miglog-btn-add').first();
                let subAdded = await subBtn.isVisible({ timeout: 2000 }).catch(() => false);
                if (subAdded) {
                  await subBtn.hover();
                  await page.waitForTimeout(300);
                  await subBtn.click({ force: true });
                } else {
                  subAdded = await page.evaluate((idx) => {
                    const tile = document.querySelectorAll('.tile')[idx];
                    const btn = tile?.querySelector('button.js-add-to-cart, button.miglog-btn-add, [data-miglog-role="add-to-cart"]');
                    if (btn) { btn.click(); return true; }
                    return false;
                  }, nextBest.index);
                }
                console.log(`Added ${product.name} x${product.quantity} via button: ${subAdded}`);
                await page.waitForTimeout(3000);
                entry.product_selected = await getCardName(subTileLocator, product.name);
                entry.quantity_set = product.quantity;
                entry.status = 'substituted';
                entry.note = 'original out of stock';
              } else {
                entry.status = 'not_found';
                entry.note = 'out of stock, no substitute found';
              }
              succeeded = true;
            } else {
              const tileLocator = page.locator('.tile').nth(bestTile.index);
              await setQuantity(page, tileLocator, product.quantity);
              await tileLocator.scrollIntoViewIfNeeded();
              await tileLocator.hover();
              await page.waitForTimeout(800);

              const addBtn = tileLocator.locator('button.js-add-to-cart.miglog-btn-add').first();
              let added = await addBtn.isVisible({ timeout: 2000 }).catch(() => false);
              if (added) {
                await addBtn.hover();
                await page.waitForTimeout(300);
                await addBtn.click({ force: true });
              } else {
                // JS fallback — bypass Playwright actionability checks
                added = await page.evaluate((idx) => {
                  const tile = document.querySelectorAll('.tile')[idx];
                  const btn = tile?.querySelector('button.js-add-to-cart, button.miglog-btn-add, [data-miglog-role="add-to-cart"]');
                  if (btn) { btn.click(); return true; }
                  return false;
                }, bestTile.index);
              }
              console.log(`Added ${product.name} x${product.quantity} via button: ${added}`);
              await page.waitForTimeout(3000);
              await page.waitForTimeout(1500);
              const popup = await page.evaluate(() => {
                const modal = document.querySelector('.modal.in');
                if (!modal) return null;
                if (!modal.textContent?.includes('חלופי')) return null;

                const items = [...modal.querySelectorAll('li, [class*="prod"]')].map(el => ({
                  name: el.querySelector('h3, [class*="name"]')?.innerText?.trim() || '',
                  price: el.querySelector('[class*="price"]')?.innerText?.trim() || '',
                  hasBtn: !!el.querySelector('button[class*="switch"], button[class*="החלפה"]')
                })).filter(r => r.name && r.hasBtn);

                return items.length > 0 ? items : null;
              });

              if (popup) {
                console.log(`⚠️ ${product.name} חסר במלאי — ${popup.length} תחליפים זמינים`);

                let chosenIdx;
                try {
                  chosenIdx = await claudePickReplacement(product.name, '', popup);
                } catch (e) {
                  console.log('claudePickReplacement failed:', e.message);
                  chosenIdx = null;
                }

                if (chosenIdx !== null) {
                  await page.evaluate((idx) => {
                    const modal = document.querySelector('.modal.in');
                    const items = [...modal.querySelectorAll('li, [class*="prod"]')]
                      .filter(el => el.querySelector('button[class*="switch"], button[class*="החלפה"]'));
                    items[idx]?.querySelector('button')?.click();
                  }, chosenIdx);
                  console.log(`✅ Claude בחר תחליף ${chosenIdx} עבור "${product.name}"`);
                  entry.product_selected = popup[chosenIdx].name;
                  entry.quantity_set = product.quantity;
                  entry.status = 'replaced';
                } else {
                  await page.evaluate(() => {
                    const btns = [...document.querySelectorAll('button, a')];
                    const dismiss = btns.find(b => b.textContent?.includes('לא רוצה'));
                    if (dismiss) dismiss.click();
                  });
                  console.log(`❌ Claude: אין תחליף ראוי עבור "${product.name}"`);
                  entry.product_selected = null;
                  entry.quantity_set = 0;
                  entry.status = 'out_of_stock';
                }
                succeeded = true;
              } else {
                entry.product_selected = await getCardName(tileLocator, product.name);
                const count = await cartCount(page);
                console.log(`Cart count after adding "${product.name}": ${count}`);
                entry.quantity_set = product.quantity;
                entry.status = 'success';
                succeeded = true;
              }
            }
          }
        } catch (_) {
          if (attempt === 1) {
            await safeScreenshot(page, `screenshots/not_found_${session.session_id}_${i}.png`);
          }
        }
      }

      if (typeof session.onProgress === 'function') {
        const statusMap = { success: 'found', replaced: 'substituted', substituted: 'substituted', not_found: 'failed', out_of_stock: 'failed' };
        await session.onProgress({
          product_name: entry.product_requested,
          status: statusMap[entry.status] || 'failed',
          message: entry.status === 'success'
            ? `נמצא: ${entry.product_selected}`
            : (entry.status === 'replaced' || entry.status === 'substituted')
              ? `הוחלף ב: ${entry.product_selected}`
              : 'לא נמצא',
          chosen_name: (entry.status === 'replaced' || entry.status === 'substituted') ? entry.product_selected : undefined,
        });
      }

      productsLog.push(entry);
      await page.waitForTimeout(1500);
    }

    // Step 5: Cart screenshot — STOP before payment
    await page.goto(CART_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);
    const screenshotPath = `screenshots/cart_${session.session_id}.png`;
    await safeScreenshot(page, screenshotPath);

    if (!keepOpen) await context.close();

    const result = {
      session_id: session.session_id,
      attempt: session.attempt_number,
      address_used: { city: addressUsed.city, street: addressUsed.street, number: '10' },
      products_log: productsLog,
      screenshot_path: screenshotPath,
      status: 'completed',
    };
    return keepOpen ? { ...result, page, browser } : result;
  } catch (err) {
    await safeScreenshot(page, `screenshots/error_${session.session_id}.png`);
    console.log('ERROR:', err.message);
    await page.waitForTimeout(10000);
    if (!keepOpen) await context.close();

    const result = {
      session_id: session.session_id,
      attempt: session.attempt_number,
      address_used: { city: 'unknown', street: 'unknown', number: '10' },
      products_log: [],
      screenshot_path: `screenshots/error_${session.session_id}.png`,
      status: 'failed',
      error: err.message,
    };
    return keepOpen ? { ...result, page, browser } : result;
  }
}