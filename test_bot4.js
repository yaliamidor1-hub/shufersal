import { initSession } from './bots/bot0_session_manager.js';
import { runCodeFixer } from './bots/bot4_code_fixer.js';

const session = initSession();

// Simulate a known QA result with the POOR_MATCH issue we already know about
session.qa_result = {
  session_id: session.session_id,
  attempt: 1,
  passed: false,
  total_requested: 3,
  total_logged: 3,
  issues: [
    {
      type: 'POOR_MATCH',
      product_requested: 'אבוקדו',
      product_selected: 'כ--2-3 יחידות',
      expected: '≥50% word overlap with "אבוקדו"',
      actual: '0% overlap',
      severity: 'HIGH',
      notes: 'getCardName returns weight/quantity instead of product name',
    },
  ],
  summary: '1 issue found: 1 high',
};

session.ordering_result = { products_log: [] };
session.history = [];

console.log('🔧 Testing Bot 4 in isolation...');
const fixes = await runCodeFixer(session);
console.log('\n🔧 Bot 4 result:');
console.log(JSON.stringify(fixes, null, 2));
