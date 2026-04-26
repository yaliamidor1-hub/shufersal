import { chromium } from 'playwright';
import fs from 'fs';

const browser = await chromium.launch({ headless: false });
const context = await browser.newContext();

const cookies = JSON.parse(fs.readFileSync('session/cookies.json'));
await context.addCookies(cookies);

const page = await context.newPage();
await page.goto('https://www.shufersal.co.il/online/he/cart',
  { waitUntil: 'domcontentloaded' });

console.log('🛒 Cart opened - complete your purchase and press Enter to close');
await new Promise(resolve => process.stdin.once('data', resolve));
await browser.close();
