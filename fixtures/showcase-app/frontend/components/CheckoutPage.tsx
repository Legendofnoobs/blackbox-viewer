/**
 * Primary checkout page guiding customers from cart review to order submission.
 */
import { OrderSummary } from './OrderSummary';
import { createOrder, fetchOrderById } from '../api/ordersClient';
import { chargeCard } from '../api/paymentsClient';

export interface CheckoutPageProps {
  cartId: string;
  totalCents: number;
}

export function CheckoutPage({ cartId, totalCents }: CheckoutPageProps) {
  const handleCheckout = async () => {
    const order = await createOrder({ cartId, totalCents });
    await chargeCard({ orderId: order.id, amountCents: totalCents });
    return fetchOrderById(order.id);
  };

  return (
    <section>
      <OrderSummary totalCents={totalCents} />
      <button onClick={handleCheckout}>Complete Checkout</button>
    </section>
  );
}
