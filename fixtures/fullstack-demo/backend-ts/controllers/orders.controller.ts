import { OrderService } from '../services/orders.service';

export function createOrder(req: unknown) {
  return OrderService.save(req);
}
