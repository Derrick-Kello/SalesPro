/** List/catalog unit price stored on the line (or product fallback for legacy rows). */
export function catalogUnitPriceForLine(item) {
  if (item?.catalogUnitPrice != null && Number.isFinite(Number(item.catalogUnitPrice))) {
    return Number(item.catalogUnitPrice)
  }
  return Number(item?.product?.price ?? item?.unitPrice ?? 0)
}

export function saleLineHasMarkup(item) {
  const catalog = catalogUnitPriceForLine(item)
  const sold = Number(item?.unitPrice ?? 0)
  return sold > catalog + 0.009
}

export function saleLineHasDiscount(item) {
  const catalog = catalogUnitPriceForLine(item)
  const sold = Number(item?.unitPrice ?? 0)
  return sold < catalog - 0.009
}

export function saleHasMarkup(sale) {
  return (sale?.saleItems || []).some(saleLineHasMarkup)
}

/**
 * Calculates total cost and profit given selling price, cost price, and cost price expenses (CPE).
 * Formula:
 *   Total Cost = Cost Price (CP) + Cost Price Expenses (CPE)
 *   Profit (P) = Selling Price (SP) - Total Cost = SP - (CP + CPE)
 */
export function calculateProductProfit(sellingPrice, costPrice, costPriceExpenses = 0) {
  const sp = Number(sellingPrice) || 0
  const cp = Number(costPrice) || 0
  const cpe = Number(costPriceExpenses) || 0
  const totalCost = cp + cpe
  const profit = sp - totalCost
  return {
    sellingPrice: sp,
    costPrice: cp,
    costPriceExpenses: cpe,
    totalCost,
    profit,
  }
}
