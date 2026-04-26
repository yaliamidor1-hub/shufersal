import { chromium } from 'playwright';
import fs from 'fs';

const browser = await chromium.launch({ headless: false, slowMo: 50 });
const context = await browser.newContext();
const page = await context.newPage();

await page.goto('https://www.shufersal.co.il/online/he/login');
console.log('⏳ Please login manually. You have 60 seconds...');
await page.waitForTimeout(60000);

fs.mkdirSync('session', { recursive: true });
const cookies = await context.cookies();
fs.writeFileSync('session/cookies.json', JSON.stringify(cookies, null, 2));
console.log('✅ Session saved to session/cookies.json');

await browser.close();
