import { submitOrder } from '../api/orders';

export function CheckoutButton() {
  const handleClick = async () => {
    await submitOrder({ itemId: 'sku-1', qty: 2 });
  };
  return <button onClick={handleClick}>Complete Checkout</button>;
}
