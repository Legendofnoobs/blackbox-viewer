/**
 * HTTP client for triggering card authorization and capture requests.
 */
export async function chargeCard(payload: { orderId: string; amountCents: number }) {
  const res = await fetch('/api/payments', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}
