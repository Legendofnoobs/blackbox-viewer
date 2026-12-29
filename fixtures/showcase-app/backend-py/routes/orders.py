"""FastAPI order endpoints demonstrating cross-language route tracing."""
from fastapi import APIRouter

router = APIRouter()


@router.post("/api/orders")
async def create_order_py(payload: dict):
    return {"ok": True, "order": payload}


@router.get("/api/orders/{order_id}")
async def get_order_py(order_id: str):
    return {"id": order_id, "status": "paid"}
