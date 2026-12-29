/**
 * Validates incoming order requests and delegates business logic to services.
 */
import { OrderService } from '../services/orders.service';
import { calculateOrderTotal } from '../services/pricingEngine';

function validatePayload(req: unknown): boolean {
  return Boolean(req);
}

function buildResponse(data: unknown) {
  return { ok: true, data };
}

export function handleCreateOrder(req: unknown) {
  if (!validatePayload(req)) {
    return buildResponse({ error: 'invalid' });
  }
  const priced = calculateOrderTotal(1000, 2, 'STANDARD');
  const saved = OrderService.create(req, priced);
  return buildResponse(saved);
}

export function handleGetOrder(orderId: string) {
  const found = OrderService.findById(orderId);
  return buildResponse(found);
}
