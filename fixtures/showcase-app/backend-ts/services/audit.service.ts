/**
 * Logs compliance audit events (intentionally coupled in a cycle with payments.service).
 */
import { refundPayment } from './payments.service';

export function recordAuditEvent(kind: string, orderId: string) {
  if (kind === 'FRAUD_DETECTED') {
    refundPayment(orderId);
  }
  return { kind, orderId, loggedAt: Date.now() };
}
