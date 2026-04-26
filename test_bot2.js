import { initSession, updateSession } from './bots/bot0_session_manager.js';
import { generateList } from './bots/bot1_list_generator.js';
import { runOrdering } from './bots/bot2_ordering.js';
import { runQA } from './bots/bot3_qa.js';
import { runCodeFixer } from './bots/bot4_code_fixer.js';

let session = initSession();
const list = await generateList(session);
session.original_list = list.list;

console.log('📋 List generated:');
console.log(JSON.stringify(session.original_list, null, 2));
console.log('\n🚀 Starting Bot 2...');

const result = await runOrdering(session);
session.ordering_result = result;
console.log('\n✅ Bot 2 result:');
console.log(JSON.stringify(result, null, 2));

const qaResult = await runQA(session);
session.qa_result = qaResult;
console.log('\n🔍 Bot 3 QA Result:');
console.log(JSON.stringify(qaResult, null, 2));

if (!qaResult.passed) {
  const fixes = await runCodeFixer(session);
  console.log('\n🔧 Bot 4 Fixes:');
  console.log(JSON.stringify(fixes, null, 2));

  if (fixes.ready_for_rerun && session.attempt_number < 5) {
    console.log('\n🔄 Re-running pipeline after fixes...');
    session = updateSession(session, { issues: qaResult.issues, fixes: fixes.fixes });

    const result2 = await runOrdering(session);
    session.ordering_result = result2;
    console.log('\n✅ Bot 2 result (attempt 2):');
    console.log(JSON.stringify(result2, null, 2));

    const qaResult2 = await runQA(session);
    session.qa_result = qaResult2;
    console.log('\n🔍 Bot 3 QA Result (attempt 2):');
    console.log(JSON.stringify(qaResult2, null, 2));
  }
} else {
  console.log('\n✅ All checks passed - no fixes needed');
}
