/**
 * Express route definitions mapping HTTP verbs onto order controller actions.
 */
import { handleCreateOrder, handleGetOrder } from '../controllers/orders.controller';
import { handleCharge } from '../controllers/payments.controller';

const router = {
  post: (_path: string, _handler: unknown) => {},
  get: (_path: string, _handler: unknown) => {},
};

router.post('/api/orders', handleCreateOrder);
router.get('/api/orders/:id', handleGetOrder);
router.post('/api/payments', handleCharge);
