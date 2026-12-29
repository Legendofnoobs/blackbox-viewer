#!/usr/bin/env bash
set -euo pipefail

echo "Sending POST /api/orders (201, 38ms)..."
curl -s -X POST http://127.0.0.1:4319/event \
  -H 'Content-Type: application/json' \
  -d '{"method":"POST","path":"/api/orders","status":201,"durationMs":38}'
echo ""
sleep 2

echo "Sending GET /api/orders/42 (200, 12ms)..."
curl -s -X POST http://127.0.0.1:4319/event \
  -H 'Content-Type: application/json' \
  -d '{"method":"GET","path":"/api/orders/42","status":200,"durationMs":12}'
echo ""
sleep 2

echo "Sending POST /api/payments (500, 210ms — error flash)..."
curl -s -X POST http://127.0.0.1:4319/event \
  -H 'Content-Type: application/json' \
  -d '{"method":"POST","path":"/api/payments","status":500,"durationMs":210}'
echo ""
echo "Done!"
