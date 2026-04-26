export async function extractCartState(page) {
  // Don't navigate - read from current page's cart panel
  await page.waitForTimeout(1000);

  const cartItems = await page.evaluate(() => {
    const items = [];
    const cartPanel = document.querySelector('.my-cart');
    if (!cartPanel) return items;

    // Find all product rows in cart panel
    const rows = cartPanel.querySelectorAll('[class*="cart-item"], [class*="CartItem"], li');
    rows.forEach(row => {
      const nameEl = row.querySelector('[class*="name"], [class*="title"], a');
      const qtyInput = row.querySelector('input');
      if (nameEl && qtyInput) {
        items.push({
          name: nameEl.textContent?.trim() || '',
          quantity: parseInt(qtyInput.value) || 1
        });
      }
    });
    return items;
  });

  console.log('🛒 Actual cart contents:');
  if (cartItems.length === 0) {
    console.log('   (Could not read cart panel)');
  }
  cartItems.forEach(item => {
    console.log(`   - ${item.name}: ${item.quantity} יח'`);
  });

  return cartItems;
}
