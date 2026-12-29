export class OrderService {
  static save(order: unknown) {
    return { ok: true, order };
  }
}
