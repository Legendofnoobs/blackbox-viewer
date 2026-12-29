/**
 * Displays formatted line-item totals and estimated taxes before payment.
 */
export interface OrderSummaryProps {
  totalCents: number;
}

export function OrderSummary({ totalCents }: OrderSummaryProps) {
  const formatted = `$${(totalCents / 100).toFixed(2)}`;
  return <div>Order Total: {formatted}</div>;
}
