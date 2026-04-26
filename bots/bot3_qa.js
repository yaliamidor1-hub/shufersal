function wordOverlap(requested, selected) {
  if (!requested || !selected) return 0;
  const words = requested.split(/\s+/).filter(w => w.length > 1);
  if (words.length === 0) return 1;
  const selLower = selected.toLowerCase();
  const matched = words.filter(w => selLower.includes(w.toLowerCase()));
  return matched.length / words.length;
}

export async function runQA(session) {
  const originalList = session.original_list || [];
  const productsLog = session.ordering_result?.products_log || [];
  const issues = [];

  // CHECK 8: FIRST_PRODUCT_MISSING
  if (originalList.length > 0) {
    const firstRequested = originalList[0].name;
    const foundInLog = productsLog.some(
      e => e.product_requested === firstRequested || wordOverlap(firstRequested, e.product_requested) >= 0.5
    );
    if (!foundInLog) {
      issues.push({
        type: 'FIRST_PRODUCT_MISSING',
        product_requested: firstRequested,
        product_selected: null,
        expected: 'present in products_log',
        actual: 'not logged',
        severity: 'MEDIUM',
        notes: 'First product may have been consumed by address popup flow without being logged',
      });
    }
  }

  // CHECK 5: DUPLICATE_PRODUCT
  const requestedCounts = {};
  for (const entry of productsLog) {
    const key = entry.product_requested;
    requestedCounts[key] = (requestedCounts[key] || 0) + 1;
  }
  for (const [name, count] of Object.entries(requestedCounts)) {
    if (count > 1) {
      issues.push({
        type: 'DUPLICATE_PRODUCT',
        product_requested: name,
        product_selected: null,
        expected: '1 entry',
        actual: `${count} entries`,
        severity: 'MEDIUM',
        notes: `Product appears ${count} times in products_log`,
      });
    }
  }

  // Per-entry checks
  for (const entry of productsLog) {
    const { product_requested, product_selected, quantity_requested, quantity_set, status } = entry;

    // CHECK 6: NOT_FOUND_STATUS
    if (status === 'not_found') {
      issues.push({
        type: 'NOT_FOUND_STATUS',
        product_requested,
        product_selected: product_selected ?? null,
        expected: 'success',
        actual: 'not_found',
        severity: 'HIGH',
        notes: 'Bot could not find this product after 2 attempts',
      });
      continue;
    }

    // CHECK 7: OUT_OF_STOCK
    if (status === 'out_of_stock') {
      issues.push({
        type: 'OUT_OF_STOCK',
        product_requested,
        product_selected: product_selected ?? null,
        expected: 'in stock',
        actual: 'out_of_stock',
        severity: 'MEDIUM',
        notes: 'Product was found but reported as out of stock',
      });
      continue;
    }

    // CHECK 4: ZERO_QUANTITY
    if (quantity_set === 0) {
      issues.push({
        type: 'ZERO_QUANTITY',
        product_requested,
        product_selected: product_selected ?? null,
        expected: `quantity ${quantity_requested}`,
        actual: '0',
        severity: 'HIGH',
        notes: 'Product was logged but quantity_set is 0',
      });
    }

    // CHECK 2: WRONG_QUANTITY (quantity_set comes from bot2 log - may not reflect actual cart quantity)
    if (quantity_set !== quantity_requested && quantity_set !== 0) {
      issues.push({
        type: 'WRONG_QUANTITY',
        product_requested,
        product_selected: product_selected ?? null,
        expected: String(quantity_requested),
        actual: String(quantity_set),
        severity: 'HIGH',
        notes: quantity_set === 1
          ? `Expected ${quantity_requested} units but only 1 was set - plus button may not be working`
          : `Requested ${quantity_requested}, added ${quantity_set}`,
      });
    }

    // CHECK 3: POOR_MATCH
    if (product_selected) {
      const overlap = wordOverlap(product_requested, product_selected);
      if (overlap === 0) {
        issues.push({
          type: 'POOR_MATCH',
          product_requested,
          product_selected,
          expected: `at least one word from "${product_requested}" in selected`,
          actual: `0% overlap`,
          severity: 'HIGH',
          notes: 'No word from requested product appears in selected product name',
        });
      }
    }
  }

  // CHECK 1: MISSING_PRODUCT
  for (const item of originalList) {
    const found = productsLog.some(
      e => e.product_requested === item.name || wordOverlap(item.name, e.product_requested) >= 0.5
    );
    if (!found) {
      issues.push({
        type: 'MISSING_PRODUCT',
        product_requested: item.name,
        product_selected: null,
        expected: 'present in products_log',
        actual: 'absent',
        severity: 'HIGH',
        notes: 'Product from original list has no matching entry in products_log',
      });
    }
  }

  const highCount = issues.filter(i => i.severity === 'HIGH').length;
  const mediumCount = issues.filter(i => i.severity === 'MEDIUM').length;
  const quantityIssueCount = issues.filter(i => i.type === 'WRONG_QUANTITY').length;

  return {
    session_id: session.session_id,
    attempt: session.attempt_number,
    passed: issues.length === 0,
    total_requested: originalList.length,
    total_logged: productsLog.length,
    issues,
    summary: `${issues.length} issues found: ${highCount} high, ${mediumCount} medium. Quantity issues: ${quantityIssueCount} products ordered with wrong quantity`,
  };
}
