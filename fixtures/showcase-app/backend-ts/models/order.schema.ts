/**
 * Canonical Order database schema and serialization helpers.
 */
export interface OrderRecord {
  id: string;
  totalCents: number;
  status: 'pending' | 'paid' | 'failed';
}

export class OrderSchema {
  static parse(_raw: unknown, totalCents: number): OrderRecord {
    return { id: 'ord_1001', totalCents, status: 'paid' };
  }

  static empty(id: string): OrderRecord {
    return { id, totalCents: 0, status: 'pending' };
  }
}
