/**
 * Handles payment capture requests and invokes payment domain service.
 */
import { processPayment } from '../services/payments.service';

export function handleCharge(payload: { orderId: string; amountCents: number }) {
  return processPayment(payload.orderId, payload.amountCents);
}
