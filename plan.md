# Shufersal Bot — Cloud Express Server Integration Plan

**Goal:** Turn `shufersal-bot` into a deployable Express server that the `foodinner-onboarding-glow`
frontend can call from anywhere. The button "בצע הזמנה" triggers the advanced pipeline
(Claude product selection, QA, self-healing) in the cloud. No local process required.

---

## Architecture Overview

```
[foodinner React app]
      │
      │  POST /build-full-cart
      │  { items, city, address, supabaseOrderId, userId }
      ▼
[shufersal-bot — Railway cloud server]
      │
      ├── Bot 2: Playwright headless → shufersal.co.il
      │         Claude picks best product tile
      │         Fills cart, sets quantities
      │
      ├── Bot 2.5: Extract actual cart state
      ├── Bot 3: QA — 8 validation checks
      ├── Bot 4: Code fixer (within-run self-healing)
      │
      └── Supabase order_log ← realtime updates
               │
               ▼
      [frontend modal shows live progress]
```

**Frontend contract (already implemented, zero changes needed):**
- Sends `POST /build-full-cart` → receives `{ jobId }` immediately
- Listens on `supabase.channel('order_log:<id>')` for realtime progress
- Expects `order_log.progress` = `ProgressEntry[]`
- Expects `order_log.status` = `'processing' | 'done' | 'error'`
- Expects `order_log.result` = `{ added[], substituted[], failed[] }`

---

## Files to Create / Modify

| File | Action | Summary |
|------|--------|---------|
| `server.js` | **Create** | Express entry point |
| `lib/supabase.js` | **Create** | Supabase admin client |
| `pipeline/runner.js` | **Modify** | Export function, skip Bot 1 & Bot 4, write Supabase progress |
| `bots/bot2_ordering.js` | **Modify** | Headless launch, accept params, progress callback |
| `package.json` | **Modify** | Add deps + start script |
| `railway.json` | **Create** | Deploy config |
| `foodinner/.env.local` | **Modify** | Point to Railway URL |

---

## Step 1 — `lib/supabase.js` (new file)

Thin wrapper. Used by both `server.js` and `pipeline/runner.js`.

```js
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
dotenv.config();

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

export default supabase;
```

**Env vars required:**
- `SUPABASE_URL` — from Supabase project settings
- `SUPABASE_SERVICE_KEY` — service role key (bypasses RLS)

---

## Step 2 — `server.js` (new file)

Express server. Mirrors the pattern in `foodinner/automation/server.mjs`
but calls the advanced pipeline instead of the simple bot.

### Responsibilities
- Parse and validate the request body
- Create a `jobId` (UUID)
- Immediately return `{ jobId }` to the client
- Fire off `runPipeline()` in the background (no `await`)
- Mark `order_log.status = 'processing'` on start
- On pipeline completion: write `order_log.status = 'done'` + `order_log.result`
- On pipeline error: write `order_log.status = 'error'`

### Endpoint

```
POST /build-full-cart
Content-Type: application/json

{
  "items": [
    { "searchTerm": "חלב", "amount": 2 },
    { "searchTerm": "לחם", "amount": 1 }
  ],
  "city": "תל אביב",
  "address": "הרצל 10",
  "supabaseOrderId": "uuid",
  "userId": "uuid"
}

→ 200 { "jobId": "uuid" }
```

### `pushProgress` helper

After each product the bot processes, call this to append to `order_log.progress`:

```js
async function pushProgress(supabaseOrderId, entry) {
  const { data } = await supabase
    .from('order_log')
    .select('progress')
    .eq('id', supabaseOrderId)
    .single();

  const current = Array.isArray(data?.progress) ? data.progress : [];
  await supabase
    .from('order_log')
    .update({
      status: 'processing',
      progress: [...current, { ...entry, timestamp: new Date().toISOString() }],
    })
    .eq('id', supabaseOrderId);
}
```

`entry` shape (matches `ShufersalOrderModal.tsx` `ProgressEntry` type):
```js
{
  product_name: string,       // what was requested
  status: 'searching' | 'found' | 'substituted' | 'failed',
  message: string,            // human-readable Hebrew description
  chosen_name?: string,       // only when status = 'substituted'
  sku?: string
}
```

### Result mapping

After the pipeline finishes, map `products_log` from bot2 to the frontend `OrderResult`:

| bot2 `status` | → frontend `OrderResult` bucket |
|---|---|
| `'success'` | `added[]` |
| `'replaced'` / `'substituted'` | `substituted[]` |
| `'not_found'` / `'out_of_stock'` | `failed[]` |

---

## Step 3 — `pipeline/runner.js` (modify)

### Current problem
`runner.js` calls `runPipeline()` directly at the bottom and uses Bot 1 to generate a
random grocery list via Claude. In the new flow, the list comes from the frontend.

### Changes

**1. Export instead of auto-run**

Remove:
```js
runPipeline().catch(console.error);
```

Add:
```js
export { runPipeline };
```

**2. Accept parameters**

Change signature:
```js
async function runPipeline(groceryList, city, address, supabaseOrderId, onProgress)
```

- `groceryList` — array of `{ name, quantity }` from the frontend items
- `city`, `address` — delivery details
- `supabaseOrderId` — for Supabase updates
- `onProgress(entry)` — callback called after each product; server.js provides this

**3. Skip Bot 1**

Remove the entire Bot 1 block:
```js
// REMOVE THIS:
if (session.attempt_number === 1) {
  const listResult = await generateList(session);
  ...
}
```

Replace with:
```js
session.original_list = groceryList; // already provided
session.address = { city, address };
```

**4. Pass `onProgress` into bot2**

When calling `runOrdering`, pass the callback so bot2 can fire progress events
after each product is found/failed/substituted.

**5. Send initial "searching" progress events**

At the start of the pipeline, push a `searching` entry for each item so the
frontend shows them immediately while the bot works:

```js
for (const item of groceryList) {
  await onProgress({
    product_name: item.name,
    status: 'searching',
    message: 'מחפש...',
  });
}
```

---

## Step 4 — `bots/bot2_ordering.js` (modify)

### Change 1: Headless launch (remove CDP dependency)

Remove:
```js
browser = await chromium.connectOverCDP('http://localhost:9222');
```

Replace with:
```js
browser = await chromium.launch({
  headless: true,
  args: ['--no-sandbox', '--disable-setuid-sandbox'], // required on Railway/Linux
});
```

The `--no-sandbox` args are required in cloud environments where Chrome
cannot run with kernel sandboxing.

### Change 2: Accept city/address as parameters

Remove the hardcoded address:
```js
// REMOVE hardcoded city and address values
```

Accept them via the session object (already flows through `session.address`).

### Change 3: Accept and call `onProgress` callback

After each product is successfully added, substituted, or failed, call:

```js
await session.onProgress({
  product_name: item.searchTerm,
  status: 'found' | 'substituted' | 'failed',
  message: '...Hebrew description...',
  chosen_name: '...',  // if substituted
});
```

Store `onProgress` on the session object so bot2 can access it:
```js
session.onProgress = onProgress; // set in runner.js before calling runOrdering
```

### Change 4: Login every run

Since there's no persistent Chrome session in headless cloud mode, the bot
logs in fresh every time. The existing login code in bot2 already handles this —
no change needed. Credentials come from env vars:
- `SHUFERSAL_EMAIL`
- `SHUFERSAL_PASSWORD`

### Note on Bot 4 (self-healing) — disabled for cloud

Bot 4 rewrites `bot2_ordering.js` on disk, but Node.js ES module caching means
the updated file is never loaded within the same process. The fix is written but
never executed. Keeping Bot 4 active would be misleading.

**Decision: skip Bot 4 entirely in the cloud version.**

In `runner.js`, remove the Bot 4 block and the retry loop. The pipeline runs
exactly once per order:

```
Bot 2 → Bot 2.5 → Bot 3 (report issues) → done
```

Bot 3 still validates and its report is included in `order_log.result.failed[]`
so the user can see what wasn't found. The `MAX_ATTEMPTS` constant becomes
irrelevant and can be removed.

The `while` loop in `runner.js` becomes a simple sequential call:

```js
export async function runPipeline(groceryList, city, address, supabaseOrderId, onProgress) {
  const session = initSession();
  session.original_list = groceryList;
  session.address = { city, address };
  session.onProgress = onProgress;

  const orderRaw = await runOrdering(session, true);
  const { page, browser, ...orderResult } = orderRaw;
  session.ordering_result = orderResult;

  const actualCart = await extractCartState(page);
  session.actual_cart = actualCart;
  await browser.close();

  const qaResult = await runQA(session);
  // qaResult.issues surfaced to user via failed[] in result
  return { orderResult, qaResult };
}
```

---

## Step 5 — `package.json` (modify)

Add dependencies:
```json
{
  "dependencies": {
    "@anthropic-ai/sdk": "^0.90.0",
    "@supabase/supabase-js": "^2.0.0",
    "cors": "^2.8.5",
    "dotenv": "^17.4.2",
    "express": "^4.18.0",
    "playwright": "^1.59.1"
  },
  "scripts": {
    "start": "node server.js",
    "install:browsers": "npx playwright install chromium --with-deps"
  }
}
```

---

## Step 6 — `railway.json` (new file)

```json
{
  "$schema": "https://railway.app/railway-schema.json",
  "build": {
    "builder": "NIXPACKS",
    "buildCommand": "npm install && npm run install:browsers"
  },
  "deploy": {
    "startCommand": "npm start",
    "healthcheckPath": "/health",
    "restartPolicyType": "ON_FAILURE"
  }
}
```

The `buildCommand` runs `npx playwright install chromium --with-deps` during
the build phase so Chromium is available at runtime.

### Environment variables to set in Railway dashboard

| Variable | Value |
|----------|-------|
| `ANTHROPIC_API_KEY` | Your Anthropic key |
| `SHUFERSAL_EMAIL` | Your Shufersal login email |
| `SHUFERSAL_PASSWORD` | Your Shufersal login password |
| `SUPABASE_URL` | From Supabase → Project Settings → API |
| `SUPABASE_SERVICE_KEY` | Service role key (not anon key) |
| `PORT` | Set automatically by Railway — read with `process.env.PORT` |

Update `server.js` to use Railway's dynamic port:
```js
const PORT = process.env.PORT || 8787;
```

---

## Step 7 — Deploy to Railway

1. Push `shufersal-bot/` to a GitHub repository (can be a subfolder with a root `package.json`)
2. Go to [railway.app](https://railway.app) → New Project → Deploy from GitHub repo
3. Select the repo / root directory
4. Add all environment variables from the table above
5. Railway auto-builds and deploys. Copy the generated URL (e.g. `https://shufersal-bot-production.up.railway.app`)

### Health check

Add a `/health` endpoint to `server.js`:
```js
app.get('/health', (_req, res) => res.json({ ok: true }));
```

Railway uses this to confirm the server started successfully.

---

## Step 8 — Update `foodinner-onboarding-glow`

One change only — `.env.local`:

```
VITE_SHUFERSAL_SERVER_URL=https://shufersal-bot-production.up.railway.app
```

No changes to `ShufersalOrderModal.tsx` or any other frontend file.

---

## Data Flow (end-to-end)

```
1. User reviews items in modal → clicks "בצע הזמנה"

2. ShufersalOrderModal.tsx:
   a. Creates order_log row in Supabase (status: 'pending')
   b. Subscribes to realtime on that row
   c. POSTs to Railway /build-full-cart

3. Railway server.js:
   a. Returns { jobId } immediately (frontend moves to "progress" step)
   b. Updates order_log status → 'processing'
   c. Fires runPipeline() in background

4. pipeline/runner.js:
   a. Pushes 'searching' entries for all items (frontend shows them instantly)
   b. Calls bot2 (headless Playwright, logs in, fills cart)
   c. After each item → onProgress() → pushProgress() → Supabase update
   d. Calls bot2.5 → extracts actual cart state
   e. Calls bot3 → QA validation (issues surface in failed[])
   f. order_log.status = 'done', order_log.result = { added, substituted, failed }
   g. On exception → order_log.status = 'error'

5. ShufersalOrderModal.tsx Supabase realtime listener:
   - Receives each progress update → renders live product list
   - On status = 'done' → shows final summary (added / substituted / failed)
   - On status = 'error' → shows error toast, returns to review step
```

---

## Known Limitations (v1)

| Limitation | Impact | Mitigation |
|-----------|--------|-----------|
| Bot 4 disabled | No self-healing between attempts | Bot 3 still validates and surfaces failures to user |
| Login on every order | +5-10 seconds per order | Acceptable; no session persistence in cloud |
| Railway free tier sleeps after inactivity | Cold start adds ~10s to first order | Add `/health` ping or upgrade to paid tier |
| Single concurrent order | Two users ordering at once could conflict | Add a job queue (e.g. `p-queue`) in v2 |

---

## Build Order

Build and test each piece independently before connecting them:

1. `lib/supabase.js` — verify it connects (test with a simple select)
2. `server.js` skeleton — `/health` endpoint, verify Railway deploys
3. `pipeline/runner.js` export — verify it accepts params without running bot2
4. `bots/bot2_ordering.js` headless — test locally with `node test_bot2.js`
5. Wire together — full end-to-end with real items
6. Update foodinner `.env.local` — verify button works from the browser
