from fastapi import APIRouter

router = APIRouter()

@router.post("/api/orders")
async def create_order_py(payload: dict):
    return {"ok": True, "payload": payload}
