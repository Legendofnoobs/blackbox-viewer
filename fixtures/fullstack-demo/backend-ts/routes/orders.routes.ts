import { createOrder } from '../controllers/orders.controller';

const router = { post: (_path: string, _handler: unknown) => {} };

router.post('/api/orders', createOrder);
