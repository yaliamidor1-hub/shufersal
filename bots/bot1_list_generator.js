import Anthropic from '@anthropic-ai/sdk';
import dotenv from 'dotenv';
import { readFileSync } from 'fs';

dotenv.config();

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
const systemPrompt = readFileSync('./prompts/bot1.txt', 'utf-8');

export async function generateList(session) {
  let response;
  try {
    response = await client.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 1024,
      system: systemPrompt,
      messages: [{ role: 'user', content: `Generate the grocery list now. For each product, randomly assign a quantity between 1 and 5. Make sure quantities vary - not all products should have quantity 1. Some products should have 2, 3, 4, or 5 units. Current timestamp for randomization: ${Date.now()}` }],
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
  const parsed = JSON.parse(cleaned);
  session.original_list = parsed.list;
  return parsed;
}
