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
async function navigateToSearch(page, name) {
  const url = SEARCH_BASE + encodeURIComponent(name) + '&pageSize=20';
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(2000);
  await page.waitForSelector('.tile', { timeout: 10000 });
}

// Score tiles by word overlap with product name+unit, return best { name, index }
async function findBestTile(page, productName, productUnit) {
  return page.evaluate(({ name, unit }) => {
    const tiles = document.querySelectorAll('.tile');
    let bestIndex = 0;
    let bestScore = 0;
    tiles.forEach((tile, i) => {
      const text = tile.innerText.toLowerCase();
      const words = (name + ' ' + (unit || '')).toLowerCase().split(/\s+/);
      const score = words.filter(w => w.length > 1 && text.includes(w)).length;
      if (score > bestScore) { bestScore = score; bestIndex = i; }
    });
    const best = tiles[bestIndex];
    const nameEl = best && best.querySelector('[class*="name"], [class*="desc"], h2, h3, span');
    return {
      name: nameEl ? nameEl.innerText.trim() : '',
      index: bestIndex,
    };
  }, { name: productName, unit: productUnit || '' });
}

// Force-click הוספה button on tile — cart count check must happen AFTER address popup for first product
async function addProductFromTile(page, tileIndex) {
  const tile = page.locator('.tile').nth(tileIndex);
  await tile.scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);

  // Close #productModal if it intercepted a previous click
  const modalOpen = await page.$('#productModal.in');
  if (modalOpen) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  }

  await tile.locator('button.js-add-to-cart.miglog-btn-add').first().click({ force: true });
  await page.waitForTimeout(3000);

  await page.screenshot({ path: 'screenshots/debug_popup.png', fullPage: true });
  console.log('Screenshot saved');

  const state = await page.evaluate(() => {
    return [...document.querySelectorAll('[id*="delivery"],[id*="modal"],[id*="Modal"]')]
      .map(el => ({ id: el.id, visible: el.offsetParent !== null }));
  });
  console.log('Modal state:', JSON.stringify(state));

  // Get product name from tile — evaluate scoped to el (the tile element)
  const name = await tile.evaluate(el => {
    const selectors = [
      '.miglog-prod-name',
      '[class*="prodName"]',
      '[class*="prod-name"]',
      '[class*="product-name"]',
      '[class*="productName"]',
      '[class*="item-name"]',
      '[class*="name-wrapper"]',
      'a[class*="name"]',
      'h2', 'h3', 'h4',
    ];

    for (const sel of selectors) {
      const found = el.querySelector(sel);
      if (found) {
        const text = found.innerText?.trim();
        if (text && text.length > 1 && !/^\d+[\s\d.,]*$/.test(text)) {
          return text;
        }
      }
    }

    // Fallback: scan text lines, skip numbers/weights/prices
    const lines = (el.innerText || '').split('\n')
      .map(l => l.trim())
      .filter(l => l.length > 1);

    for (const line of lines) {
      if (!/^[\d\s.,₪%+\-*]+$/.test(line) &&
          !/^\d+\s*(גרם|מל|ק"ג|יחידות|יח'|ליטר|ק״ג)$/i.test(line) &&
          !/^מחיר/.test(line) &&
          !/^כ-/.test(line)) {
        return line;
      }
    }

    return lines[0] || '';
  });
  return name?.trim() ?? null;
}

// Click + (quantity-1) times scoped to the specific tile
async function setQuantityOnTile(page, tileIndex, targetQuantity) {
  if (targetQuantity <= 1) return 1;
  const tile = page.locator('.tile').nth(tileIndex);
  const plusBtn = tile.locator(
    'button.miglog-btn-update, button[aria-label*="הגדל"], [class*="add-item-drop-down"]'
  ).first();
  for (let i = 1; i < targetQuantity; i++) {
    if (!await plusBtn.isVisible({ timeout: 1000 }).catch(() => false)) break;
    await plusBtn.click();
    await page.waitForTimeout(350);
  }
  return targetQuantity;
}

// Handle address popup: city → street → number → close delivery time
async function handleAddressPopup(page, address) {
  // Wait for popup to render — no visibility check needed
  await page.waitForTimeout(3000);

  // Check if cityInput exists and interact directly
  const cityInputExists = await page.$('#cityInput');
  if (!cityInputExists) {
    console.log('No city input found - popup may not have opened');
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

export async function runOrdering(session) {
  const browser = await chromium.launch({ headless: false, slowMo: 80, timeout: 60000 });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);

  try {
    // Step 1: Navigate to home and dismiss DY modal
    await page.goto(SHUFERSAL_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);
    await dismissDyModal(page);

    // Step 2: Search first product, open detail page, add to cart
    const first = session.original_list[0];
    await navigateToSearch(page, first.name);
    const firstTileCount = await page.locator('.tile').count();
    console.log(`Found ${firstTileCount} tiles for "${first.name}"`);

    const firstTile = await findBestTile(page, first.name, first.unit);
    const firstName = await addProductFromTile(page, firstTile.index);

    // Step 3: Address popup appears immediately after click — handle it BEFORE checking cart
    const addressUsed = { city: 'תל אביב', street: 'הרצל', number: 10 };
    await handleAddressPopup(page, addressUsed);

    // Step 6: NOW check cart count — should be 1 after popup was handled
    const countAfterFirst = await cartCount(page);
    console.log(`Cart count after address popup: ${countAfterFirst}`);

    // Set quantity on the tile (still on search results page after popup closes)
    const firstQtySet = await setQuantityOnTile(page, firstTile.index, first.quantity);

    const productsLog = [];
    productsLog.push({
      product_requested: first.name,
      product_selected: firstName ?? firstTile.name,
      quantity_requested: first.quantity,
      quantity_set: firstQtySet,
      status: 'success',
    });

    // Step 4: Add remaining products — no more popups expected
    for (let i = 1; i < session.original_list.length; i++) {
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
          const tile = await findBestTile(page, product.name, product.unit);
          entry.product_selected = await addProductFromTile(page, tile.index);
          await page.waitForTimeout(2000);
          const count = await cartCount(page);
          console.log(`Cart count after adding "${product.name}": ${count}`);
          entry.quantity_set = await setQuantityOnTile(page, tile.index, product.quantity);
          entry.status = 'success';
          succeeded = true;
        } catch (_) {
          if (attempt === 1) {
            await safeScreenshot(page, `screenshots/not_found_${session.session_id}_${i}.png`);
          }
        }
      }

      productsLog.push(entry);
      await page.waitForTimeout(1500);
    }

    // Step 5: Cart screenshot — STOP before payment
    await page.goto(CART_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(3000);
    const screenshotPath = `screenshots/cart_${session.session_id}.png`;
    await safeScreenshot(page, screenshotPath);

    await browser.close();

    return {
      session_id: session.session_id,
      attempt: session.attempt_number,
      address_used: { city: addressUsed.city, street: addressUsed.street, number: '10' },
      products_log: productsLog,
      screenshot_path: screenshotPath,
      status: 'completed',
    };
  } catch (err) {
    await safeScreenshot(page, `screenshots/error_${session.session_id}.png`);
    console.log('ERROR:', err.message);
    await page.waitForTimeout(10000);
    await browser.close();

    return {
      session_id: session.session_id,
      attempt: session.attempt_number,
      address_used: { city: 'unknown', street: 'unknown', number: '10' },
      products_log: [],
      screenshot_path: `screenshots/error_${session.session_id}.png`,
      status: 'failed',
      error: err.message,
    };
  }
}

// Auto-fix applied:
const { chromium } = require('playwright');

async function runBot() {
  const browser = await chromium.launch({ headless: false });
  const page = await browser.newPage();
  
  // Navigate to Shufersal
  await page.goto('https://www.shufersal.co.il/online/he', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);

  // Sample shopping list
  const shoppingList = [
    { name: 'חלב', quantity: 2 },
    { name: 'לחם', quantity: 1 },
    { name: 'ביצים', quantity: 1 }
  ];

  for (const item of shoppingList) {
    await searchAndAddProduct(page, item.name, item.quantity);
    await page.waitForTimeout(2000);
  }

  console.log('Shopping completed!');
  await browser.close();
}

async function getProductName(page, productCard) {
  // Try multiple selectors for the product title in order of preference
  const titleSelectors = [
    '.ProductCard__name',
    '.product-name',
    '[data-testid="product-name"]',
    '.card-title',
    'h3',
    'h2',
    '.title',
    '[class*="productName"]',
    '[class*="product_name"]',
    '[class*="ProductName"]'
  ];
  
  for (const selector of titleSelectors) {
    try {
      const nameEl = await productCard.$(selector);
      if (nameEl) {
        const text = (await nameEl.textContent()).trim();
        // Skip if it looks like a weight/quantity/variant (not a real product name)
        if (text && !text.match(/^[\d.,]+\s*(גרם|ק"ג|מל|יחידות|ליטר|יח'|יח\.)?$/) && text.length > 3) {
          return text;
        }
      }
    } catch (e) { /* continue */ }
  }
  return null;
}

async function searchAndAddProduct(page, productName, quantity) {
  // Navigate to search
  await page.goto(`https://www.shufersal.co.il/online/he/search?q=${encodeURIComponent(productName)}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  
  // Get all product cards
  const productCards = await page.$$('.ProductCard, [data-testid="product-card"], .product-card, .grid-item');
  
  if (productCards.length === 0) {
    console.log(`No products found for: ${productName}`);
    return false;
  }
  
  // Find best matching product
  let bestCard = null;
  let bestScore = -1;
  
  for (const card of productCards) {
    const cardName = await getProductName(page, card);
    if (!cardName) continue;
    
    const score = calculateMatchScore(productName, cardName);
    console.log(`Product: "${cardName}" Score: ${score} for query: "${productName}"`);
    
    if (score > bestScore) {
      bestScore = score;
      bestCard = card;
    }
  }
  
  if (bestCard && bestScore > 0) {
    // Log the actual product name for verification
    const selectedName = await getProductName(page, bestCard);
    console.log(`Selected: "${selectedName}" for requested: "${productName}"`);
    
    // Click add to cart button on the best matching card
    const addBtn = await bestCard.$('button[data-testid="add-to-cart"], .add-to-cart, [aria-label*="הוסף"], button[class*="AddToCart"]');
    if (addBtn) {
      await addBtn.click();
      await page.waitForTimeout(1000);