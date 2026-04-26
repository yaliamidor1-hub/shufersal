# Shufersal Bot Pipeline

## Project Goal
Automated grocery ordering system for Shufersal Online using a 7-bot pipeline.

## Tech Stack
- Node.js
- Playwright (browser automation)
- Anthropic Claude API (@anthropic-ai/sdk)
- dotenv

## Bot Pipeline (in order)
1. Bot 0 - Session Manager: manages session state, attempt counter, history across retries
2. Bot 1 - List Generator: generates random Hebrew grocery list via Claude API
3. Bot 2 - Ordering Bot: uses Playwright to fill cart on shufersal.co.il, stops before payment
4. Bot 2.5 - State Extractor: scrapes cart page into structured JSON, takes screenshots
5. Bot 3 - QA Bot: validates cart against original list, detects 8 error types
6. Bot 4 - Code Fixer: fixes pipeline code based on Bot 3 report, max 5 attempts
7. Bot 5 - Human Escalation: formats final Hebrew report if all 5 attempts fail

## Folder Structure
shufersal-bot/
├── bots/
│   ├── bot0_session_manager.js
│   ├── bot1_list_generator.js
│   ├── bot2_ordering.js
│   ├── bot2_5_state_extractor.js
│   ├── bot3_qa.js
│   ├── bot4_code_fixer.js
│   └── bot5_escalation.js
├── pipeline/
│   └── runner.js
├── prompts/
│   ├── bot1.txt
│   ├── bot2.txt
│   ├── bot2_5.txt
│   ├── bot3.txt
│   ├── bot4.txt
│   └── bot5.txt
├── screenshots/
├── .env
├── .gitignore
└── package.json

## Build Order
Build and test each bot independently before connecting to pipeline.
Start with Bot 0, then Bot 1. Do not build all bots at once.

## Key Rules
- Never proceed to payment in Shufersal
- Always run Playwright in headful mode during development
- All bot outputs must be valid JSON (except Bot 5 which outputs Hebrew markdown)
- Screenshot every cart state and save to /screenshots
- Max 5 retry attempts before escalating to Bot 5
