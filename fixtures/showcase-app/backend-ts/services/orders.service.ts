/**
 * Core order domain service orchestrating persistence and payment capture.
 */
import { OrderSchema } from '../models/order.schema';
import { processPayment } from './payments.service';

export class OrderService {
  static create(raw: unknown, totalCents: number) {
    const record = OrderSchema.parse(raw, totalCents);
    processPayment(record.id, record.totalCents);
    return record;
  }

  static findById(orderId: string) {
    return OrderSchema.empty(orderId);
  }
}
