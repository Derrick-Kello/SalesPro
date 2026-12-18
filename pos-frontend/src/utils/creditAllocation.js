// Copy of backend/src/utils/creditAllocation.js for the till preview. The server decides; keep the two in step.
// Partial checkout: money only pays for items it covers in full.
// Picks the whole units that use up as much of the money as possible, so the
// rest stays on credit with the leftover held as a deposit.

// shortcut: exact search is capped at this many steps, past that a greedy pick
// (dearest first) is used. Raise it if huge carts on credit are common.
const MAX_STEPS = 20_000_000;

/**
 * @param {{ price: number, quantity: number }[]} lines unit price after the sale's discount, tax and shipping
 * @param {number} amount money paid
 * @returns {number[]} units covered per line, same order as `lines`
 */
export function pickCoveredUnits(lines, amount) {
  const budget = Math.floor(Math.round(amount * 1000) / 10); // pesewas, never rounding up
  const units = [];
  lines.forEach((l, line) => {
    const cents = Math.round(l.price * 100);
    for (let k = 0; k < l.quantity; k++) units.push({ line, cents });
  });
  const covered = lines.map(() => 0);
  const total = units.reduce((s, u) => s + u.cents, 0);
  if (total <= budget) {
    lines.forEach((l, i) => { covered[i] = l.quantity; });
    return covered;
  }
  if (budget <= 0) {
    units.forEach((u) => { if (u.cents === 0) covered[u.line] += 1; });
    return covered;
  }

  if (budget * units.length > MAX_STEPS) {
    let left = budget;
    for (const u of [...units].sort((a, b) => b.cents - a.cents)) {
      if (u.cents <= left) { left -= u.cents; covered[u.line] += 1; }
    }
    return covered;
  }

  // 0/1 subset sum: from[s] is the unit that first reached sum s (-1 = unreached).
  const from = new Int32Array(budget + 1).fill(-1);
  from[0] = units.length;
  units.forEach((u, i) => {
    if (u.cents === 0) return;
    for (let s = budget; s >= u.cents; s--) {
      if (from[s] === -1 && from[s - u.cents] !== -1) from[s] = i;
    }
  });
  let s = budget;
  while (from[s] === -1) s--;
  while (s > 0) {
    const u = units[from[s]];
    covered[u.line] += 1;
    s -= u.cents;
  }
  // Free items cost nothing, so they are always covered.
  units.forEach((u) => { if (u.cents === 0) covered[u.line] += 1; });
  return covered;
}
