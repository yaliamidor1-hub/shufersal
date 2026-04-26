import Anthropic from '@anthropic-ai/sdk';
import dotenv from 'dotenv';
import fs from 'fs';
import { execSync } from 'child_process';

dotenv.config();

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

function identifyRecurringIssues(history) {
  if (history.length < 2) return [];
  const last = history.at(-1);
  const prev = history.at(-2);
  if (!last?.issues || !prev?.issues) return [];
  const lastTypes = new Set(last.issues.map(i => i.type));
  return prev.issues.filter(i => lastTypes.has(i.type)).map(i => i.type);
}

async function applyFix(fix, attemptNumber) {
  try {
    const fileContent = fs.readFileSync(fix.file, 'utf8');

    let response;
    try {
      response = await client.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 4000,
        system: `You are a code editor. You will receive a JavaScript file and a fix to apply.
Return ONLY the complete updated file content with the fix applied.
No explanation, no markdown fences, no comments about what changed.
Just the raw JavaScript code.`,
        messages: [{
          role: 'user',
          content: `FILE: ${fix.file}

CURRENT CONTENT:
${fileContent}

FIX TO APPLY:
Issue: ${fix.root_cause}
Solution: ${fix.fix_description}
Code change: ${fix.code_change}

Return the complete updated file with this fix applied.`,
        }],
      });
    } catch (e) {
      if (e.status === 429 || e.message?.includes('rate_limit')) {
        console.log('Rate limit reached - stopping pipeline gracefully');
        process.exit(0);
      }
      throw e;
    }

    let updatedContent = response.content[0].text
      .replace(/^```javascript\n?/m, '')
      .replace(/^```js\n?/m, '')
      .replace(/^```\n?/m, '')
      .replace(/```$/m, '')
      .trim();

    // Check 1: Line count guard (prevents truncated rewrites)
    const originalLines = fileContent.split('\n').length;
    const updatedLines = updatedContent.split('\n').length;
    if (updatedLines < originalLines * 0.5) {
      console.log(`Fix rejected: too few lines (${updatedLines} vs ${originalLines} original)`);
      return false;
    }

    // Check 2: Balanced brackets
    const opens = (updatedContent.match(/\{/g) || []).length;
    const closes = (updatedContent.match(/\}/g) || []).length;
    if (Math.abs(opens - closes) > 2) {
      console.log('Fix rejected: unbalanced brackets');
      return false;
    }

    // Check 3: Syntax validation via temp file (.mjs so Node treats it as ES module)
    const tempFile = fix.file + '.temp.mjs';
    fs.writeFileSync(tempFile, updatedContent);
    try {
      execSync(`node --check ${tempFile}`, { stdio: 'pipe' });
      fs.unlinkSync(tempFile);
    } catch (e) {
      fs.unlinkSync(tempFile);
      console.log('Fix rejected: syntax error detected');
      return false;
    }

    // All checks passed — backup original then write
    fs.mkdirSync('logs/backups', { recursive: true });
    fs.writeFileSync(
      `logs/backups/bot2_attempt${attemptNumber}_${Date.now()}.js`,
      fileContent
    );

    fs.writeFileSync(fix.file, updatedContent);
    console.log(`Applied fix to ${fix.file} (${fileContent.split('\n').length} → ${updatedContent.split('\n').length} lines)`);
    return true;
  } catch (e) {
    console.error(`Failed to apply fix: ${e.message}`);
    return false;
  }
}

export async function runCodeFixer(session) {
  const qaResult = session.qa_result;

  if (qaResult?.passed) {
    return { fixes: [], ready_for_rerun: false, attempt_number: session.attempt_number, note: 'No fixes needed — QA passed' };
  }

  const recurringIssues = session.recurring_issues?.length
    ? session.recurring_issues
    : identifyRecurringIssues(session.history);

  const userMessage = `
Current attempt: ${session.attempt_number} of ${session.max_attempts}

QA Issues found (${qaResult.issues.length} total):
${JSON.stringify(qaResult.issues, null, 2)}

Recurring issue types (appeared in 2+ consecutive attempts):
${recurringIssues.length > 0 ? recurringIssues.join(', ') : 'None'}

Summary: ${qaResult.summary}
Total requested: ${qaResult.total_requested}, Total logged: ${qaResult.total_logged}

IMPORTANT CONTEXT about Shufersal product cards:
- Product tiles use class: .tile
- There are NO classes like .product-name, .miglog-prod-name, data-testid on this site
- The ONLY working approach is to use tile.evaluate() with innerText parsing
- The confirmed working code from test_getname.js is:
  const allText = el.innerText || '';
  const lines = allText.split('\n').map(l => l.trim()).filter(l => l.length > 1);
  for (const line of lines) {
    if (!/^[\d\s.,₪%+\-*]+$/.test(line) &&
        !/^\d+\s*(גרם|מל|ק"ג|יחידות|יח'|ליטר|ק״ג)$/i.test(line) &&
        !/^מחיר/.test(line) &&
        !/^כ-/.test(line) &&
        !/^תוסיפו/.test(line)) {
      return line;
    }
  }
- Do NOT suggest class-based selectors - they don't exist on this site

RECURRING ISSUES ANALYSIS:
${session.history.length > 0 ? `
This issue has appeared in ${session.history.length} previous attempts.
Previous fix attempts that FAILED:
${session.history.map((h, i) =>
  `Attempt ${h.attempt}: ${h.fixes?.map(f => f.fix_description).join(', ') || 'no fixes'}`
).join('\n')}

RULES FOR RECURRING ISSUES:
1. Do NOT repeat a fix approach that was already tried
2. Analyze WHY the previous fix failed
3. Try a completely different approach
4. If the fix was rejected due to syntax - simplify the code
5. If the fix was applied but issue persists - the root cause was wrong, dig deeper
` : 'First attempt - try the most straightforward fix.'}

KNOWN RECURRING ISSUES FROM PREVIOUS RUNS:
${session.known_issues && Object.keys(session.known_issues).length > 0
  ? Object.entries(session.known_issues).map(([type, data]) => `- ${type}: failed ${data.count} time(s), last seen ${data.last_seen}`).join('\n')
  : 'None'}
If an issue has failed to fix before, try a completely different approach.
If an issue has failed 3+ times across runs, respond with ready_for_rerun: false and explain why automatic fixing is not possible.

Analyze the root causes of each issue and provide specific code fixes for the Playwright automation pipeline.
Focus on the most impactful fixes first. Recurring issues must be fixed.
${session.attempt_number >= 5 ? 'This is the FINAL attempt. Also provide a final_report_hebrew field summarizing what failed in Hebrew.' : ''}

Return ONLY valid JSON matching this structure exactly:
{
  "fixes": [
    {
      "issue_type": "ISSUE_TYPE",
      "root_cause": "explanation of why this happens in the code",
      "fix_description": "what to change",
      "file": "bots/bot2_ordering.js",
      "code_change": "exact code snippet to add or modify"
    }
  ],
  "ready_for_rerun": true,
  "attempt_number": ${session.attempt_number}
}`.trim();

  let response;
  try {
    response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      system: 'You are a code fix generator. You MUST respond with ONLY a valid JSON object.\nNo text before or after the JSON. No markdown. No explanation.\nStart your response with { and end with }.\nIf you cannot generate a fix, return: {"fixes": [], "ready_for_rerun": false}',
      messages: [{ role: 'user', content: userMessage }],
    });
  } catch (e) {
    if (e.status === 429 || e.message?.includes('rate_limit')) {
      console.log('Rate limit reached - stopping pipeline gracefully');
      process.exit(0);
    }
    throw e;
  }

  const raw = response.content[0].text;
  const cleaned = raw.replace(/```json/g, '').replace(/```/g, '').trim();
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    console.log('Raw API response:', cleaned.substring(0, 200));
    return { fixes: [], ready_for_rerun: false, attempt_number: session.attempt_number };
  }
  const fixes = parsed;

  if (session.attempt_number >= 5) {
    fixes.ready_for_rerun = false;
    if (!fixes.final_report_hebrew) {
      fixes.final_report_hebrew = `ניסיון ${session.attempt_number} מתוך ${session.max_attempts} נכשל. בעיות שנמצאו: ${qaResult.summary}`;
    }
  }

  fixes.attempt_number = session.attempt_number;

  console.log(`\nBot 4 — ${fixes.fixes.length} fix(es) generated for attempt ${session.attempt_number}:`);
  for (const fix of fixes.fixes) {
    console.log(`  [${fix.issue_type}] ${fix.fix_description} → ${fix.file}`);
  }

  // Apply each fix to the relevant file
  let appliedCount = 0;
  for (const fix of fixes.fixes) {
    const success = await applyFix(fix, fixes.attempt_number);
    if (success) appliedCount++;
  }
  console.log(`\n${appliedCount}/${fixes.fixes.length} fix(es) applied successfully`);

  // Save fix log to logs/
  fs.mkdirSync('logs', { recursive: true });
  const logPath = `logs/fix_attempt_${session.attempt_number}.json`;
  fs.writeFileSync(logPath, JSON.stringify(fixes, null, 2), 'utf8');
  console.log(`Fix log saved to ${logPath}`);

  return fixes;
}
