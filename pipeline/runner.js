import fs from 'fs';
import { initSession, updateSession } from '../bots/bot0_session_manager.js';

const MAX_ATTEMPTS = 2;
import { generateList } from '../bots/bot1_list_generator.js';
import { runOrdering } from '../bots/bot2_ordering.js';
import { extractCartState } from '../bots/bot2_5_state_extractor.js';
import { runQA } from '../bots/bot3_qa.js';
import { runCodeFixer } from '../bots/bot4_code_fixer.js';

async function runPipeline() {
  let session = initSession();
  session.max_attempts = MAX_ATTEMPTS;
  console.log(`\n🚀 Pipeline started — session ${session.session_id}\n`);

  fs.mkdirSync('logs', { recursive: true });
  const knownIssuesPath = 'logs/known_issues.json';
  let knownIssues = {};
  if (fs.existsSync(knownIssuesPath)) {
    try {
      knownIssues = JSON.parse(fs.readFileSync(knownIssuesPath, 'utf8'));
      console.log(`📚 Loaded ${Object.keys(knownIssues).length} known issue(s) from previous runs`);
    } catch (_) {}
  }
  session.known_issues = knownIssues;

  while (session.attempt_number <= session.max_attempts) {
    console.log(`\n━━━ Attempt ${session.attempt_number}/${session.max_attempts} ━━━\n`);

    // Bot 1 — generate list (only on first attempt)
    if (session.attempt_number === 1) {
      const listResult = await generateList(session);
      session.original_list = listResult.list;
      session.address = listResult.address;
      console.log(`📋 List: ${session.original_list.length} products`);
      console.log('📋 Products:');
      session.original_list.forEach(p => {
        console.log(`   - ${p.name}: ${p.quantity} ${p.unit}`);
      });
    }

    // Bot 2 — order
    console.log('🛒 Bot 2: Ordering...');
    const orderRaw = await runOrdering(session, true);
    const { page, browser, ...orderResult } = orderRaw;
    session.ordering_result = orderResult;

    if (orderResult.status === 'failed') {
      console.log('❌ Bot 2 failed — passing to Bot 4');
    }

    // Bot 2.5 — extract actual cart state
    console.log('🔎 Bot 2.5: Extracting cart state...');
    const actualCart = await extractCartState(page);
    session.actual_cart = actualCart;
    await browser.close();

    // Compare with original list
    console.log('\n📊 Quantity comparison:');
    session.original_list.forEach(item => {
      const found = actualCart.find(c =>
        c.name.includes(item.name.split(' ')[0])
      );
      if (found) {
        const match = found.quantity === item.quantity ? '✅' : '❌';
        console.log(`${match} ${item.name}: requested ${item.quantity}, actual ${found.quantity}`);
      } else {
        console.log(`❓ ${item.name}: not found in cart`);
      }
    });

    // Bot 3 — QA
    console.log('🔍 Bot 3: Validating...');
    const qaResult = await runQA(session);
    session.qa_result = qaResult;
    console.log(`   ${qaResult.summary}`);

    if (qaResult.passed) {
      console.log('\n✅ All checks passed! Pipeline complete.');
      console.log(`   Products in cart: ${orderResult.products_log.length}`);
      console.log(`   Screenshot: ${orderResult.screenshot_path}`);
      console.log('\n📋 רשימת ההזמנה המקורית:');
      session.original_list.forEach(p => {
        console.log(`   - ${p.name}: ${p.quantity} ${p.unit}`);
      });

      const missingProducts = session.ordering_result?.products_log?.filter(
        p => p.status === 'not_found' || p.status === 'out_of_stock'
      ) || [];

      if (missingProducts.length > 0) {
        console.log('\n⚠️  מוצרים שלא נכנסו לעגלה:');
        missingProducts.forEach(p => {
          const reason = p.status === 'out_of_stock' ? 'חסר במלאי' : 'לא נמצא תואם';
          console.log(`   ❌ ${p.product_requested} — ${reason}`);
        });
      } else {
        console.log('✅ כל המוצרים הוזמנו בהצלחה');
      }
      break;
    }

    // Bot 4 — fix code
    console.log('🔧 Bot 4: Fixing code...');
    let fixes = null;
    try {
      fixes = await runCodeFixer(session);

      if (!fixes.ready_for_rerun) {
        console.log('⛔ הבוט לא הצליח לתקן אוטומטית לאחר 2 ניסיונות.');
        console.log('📋 בעיות שדורשות התערבות ידנית:');
        qaResult.issues.forEach(issue => {
          console.log(`   ❌ ${issue.type}: ${issue.notes || ''}`);
        });
        console.log('\n📋 רשימת ההזמנה המקורית:');
        session.original_list.forEach(p => {
          console.log(`   - ${p.name}: ${p.quantity} ${p.unit}`);
        });

        const missing = session.ordering_result?.products_log?.filter(
          p => p.status === 'not_found' || p.status === 'out_of_stock'
        ) || [];

        if (missing.length > 0) {
          console.log('\n⚠️  מוצרים שלא נכנסו לעגלה:');
          missing.forEach(p => {
            const reason = p.status === 'out_of_stock' ? 'חסר במלאי' : 'לא נמצא תואם';
            console.log(`   ❌ ${p.product_requested} — ${reason}`);
          });
        }
        break;
      }
    } catch (e) {
      console.log('Bot 4 error:', e.message);
    }

    // Update session for next attempt
    session = updateSession(session, {
      issues: qaResult.issues,
      fixes: fixes?.fixes || [],
      outcome: 'failed',
    });

    // Persist issue failure counts to known_issues.json
    for (const issue of qaResult.issues) {
      if (!knownIssues[issue.type]) {
        knownIssues[issue.type] = { count: 0, last_seen: null };
      }
      knownIssues[issue.type].count += 1;
      knownIssues[issue.type].last_seen = new Date().toISOString();
    }
    session.known_issues = knownIssues;
    fs.writeFileSync(knownIssuesPath, JSON.stringify(knownIssues, null, 2), 'utf8');
    console.log(`💾 Known issues updated: ${Object.keys(knownIssues).length} tracked`);

    console.log(`\n🔄 Retrying with attempt ${session.attempt_number}...\n`);
  }
}

runPipeline().catch(console.error);
