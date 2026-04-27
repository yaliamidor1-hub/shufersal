import { initSession } from '../bots/bot0_session_manager.js';
import { runOrdering } from '../bots/bot2_ordering.js';
import { extractCartState } from '../bots/bot2_5_state_extractor.js';
import { runQA } from '../bots/bot3_qa.js';

export async function runPipeline(groceryList, city, address, supabaseOrderId, onProgress) {
  const session = initSession();
  session.original_list = groceryList;
  session.address = { city, address };
  session.onProgress = onProgress;

  console.log(`\n🚀 Pipeline started — session ${session.session_id}\n`);
  console.log(`📋 List: ${groceryList.length} products`);
  groceryList.forEach(p => console.log(`   - ${p.name}: ${p.quantity} ${p.unit}`));

  // Push 'searching' entries for all items so frontend shows them immediately
  for (const item of groceryList) {
    await onProgress({
      product_name: item.name,
      status: 'searching',
      message: 'מחפש...',
    });
  }

  // Bot 2 — order
  console.log('🛒 Bot 2: Ordering...');
  const orderRaw = await runOrdering(session, true);
  const { page, browser, ...orderResult } = orderRaw;
  session.ordering_result = orderResult;

  // Bot 2.5 — extract actual cart state
  console.log('🔎 Bot 2.5: Extracting cart state...');
  const actualCart = await extractCartState(page);
  session.actual_cart = actualCart;
  await browser.close();

  // Bot 3 — QA
  console.log('🔍 Bot 3: Validating...');
  const qaResult = await runQA(session);
  session.qa_result = qaResult;
  console.log(`   ${qaResult.summary}`);

  return { orderResult, qaResult };
}
