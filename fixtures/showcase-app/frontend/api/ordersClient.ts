/**
 * Typed HTTP client for creating and retrieving customer orders.
 */
export async function createOrder(payload: { cartId: string; totalCents: number }) {
  const res = await fetch('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

export async function fetchOrderById(orderId: string) {
  const res = await fetch(`/api/orders/${orderId}`, {
    method: 'GET',
  });
  return res.json();
}
