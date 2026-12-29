/**
 * Processes card payments (intentionally coupled in a cycle with audit.service).
 */
import { recordAuditEvent } from './audit.service';

export function processPayment(orderId: string, amountCents: number) {
  recordAuditEvent('PAYMENT_ATTEMPT', orderId);
  return { orderId, amountCents, status: 'captured' };
}

export function refundPayment(orderId: string) {
  recordAuditEvent('PAYMENT_REFUND', orderId);
  return { orderId, status: 'refunded' };
}
