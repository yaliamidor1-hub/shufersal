import express from 'express';
import cors from 'cors';
import { randomUUID } from 'crypto';
import { runPipeline } from './pipeline/runner.js';
import supabase from './lib/supabase.js';

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 8787;

app.get('/health', (_req, res) => res.json({ ok: true }));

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

app.post('/build-full-cart', async (req, res) => {
  const { items, city, address, supabaseOrderId, userId } = req.body;

  if (!items || !city || !address || !supabaseOrderId) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  const jobId = randomUUID();
  res.json({ jobId });

  await supabase
    .from('order_log')
    .update({ status: 'processing' })
    .eq('id', supabaseOrderId);

  const groceryList = items.map(item => ({
    name: item.searchTerm,
    quantity: item.amount,
    unit: 'יחידות',
  }));

  const onProgress = (entry) => pushProgress(supabaseOrderId, entry);

  try {
    const { orderResult, qaResult } = await runPipeline(groceryList, city, address, supabaseOrderId, onProgress);

    const added = [];
    const substituted = [];
    const failed = [];

    for (const p of orderResult.products_log || []) {
      if (p.status === 'success') {
        added.push({ name: p.product_selected || p.product_requested, original: p.product_requested });
      } else if (p.status === 'replaced' || p.status === 'substituted') {
        substituted.push({ name: p.product_selected, original: p.product_requested });
      } else {
        failed.push({ name: p.product_requested, reason: p.status });
      }
    }

    if (qaResult?.issues?.length) {
      for (const issue of qaResult.issues) {
        const name = issue.product_requested || issue.product;
        if (name && !failed.some(f => f.name === name)) {
          failed.push({ name, reason: issue.type });
        }
      }
    }

    console.log(`✅ Pipeline done — added:${added.length} substituted:${substituted.length} failed:${failed.length}`);
    console.log('📤 Updating Supabase to done...');
    const { error: updateErr } = await supabase
      .from('order_log')
      .update({ status: 'done', result: { added, substituted, failed } })
      .eq('id', supabaseOrderId);
    if (updateErr) {
      console.error('❌ Supabase done update failed:', updateErr.message);
    } else {
      console.log('✅ Supabase updated to done');
    }
  } catch (err) {
    console.error('Pipeline error:', err);
    const { error: errUpdateErr } = await supabase
      .from('order_log')
      .update({ status: 'error', result: { error: err.message } })
      .eq('id', supabaseOrderId);
    if (errUpdateErr) console.error('❌ Supabase error update failed:', errUpdateErr.message);
  }
});

app.listen(PORT, () => {
  console.log(`Shufersal bot server listening on port ${PORT}`);
});
