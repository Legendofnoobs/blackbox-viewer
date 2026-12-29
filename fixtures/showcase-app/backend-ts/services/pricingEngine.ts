/**
 * Multi-tier pricing engine designed to demo in-card scrolling and Fold mode.
 */
export type ShippingTier = 'STANDARD' | 'EXPRESS' | 'OVERNIGHT';

export interface LineItem {
  sku: string;
  unitCents: number;
  quantity: number;
  taxable: boolean;
}

export function computeSubtotal(items: LineItem[]): number {
  let sum = 0;
  for (const item of items) {
    sum += item.unitCents * item.quantity;
  }
  return sum;
}

export function computeDiscount(subtotalCents: number, coupon?: string): number {
  if (!coupon) {
    return 0;
  }
  const normalized = coupon.trim().toUpperCase();
  if (normalized === 'SAVE10') {
    return Math.round(subtotalCents * 0.1);
  }
  if (normalized === 'SAVE20') {
    return Math.round(subtotalCents * 0.2);
  }
  if (normalized === 'FLAT5') {
    return Math.min(subtotalCents, 500);
  }
  return 0;
}

export function computeShipping(tier: ShippingTier, subtotalCents: number): number {
  if (tier === 'STANDARD' && subtotalCents >= 10000) {
    return 0;
  }
  if (tier === 'STANDARD') {
    return 799;
  }
  if (tier === 'EXPRESS') {
    return 1999;
  }
  return 3499;
}

export function computeTax(taxableCents: number, rate = 0.0825): number {
  return Math.round(taxableCents * rate);
}

export function applyRounding(totalCents: number): number {
  return Math.max(0, Math.round(totalCents));
}

export function calculateOrderTotal(
  unitCents: number,
  quantity: number,
  tier: ShippingTier,
  coupon?: string
): number {
  const items: LineItem[] = [{ sku: 'default', unitCents, quantity, taxable: true }];
  const subtotal = computeSubtotal(items);
  const discount = computeDiscount(subtotal, coupon);
  const shipping = computeShipping(tier, subtotal);
  const tax = computeTax(subtotal - discount);
  return applyRounding(subtotal - discount + shipping + tax);
}
