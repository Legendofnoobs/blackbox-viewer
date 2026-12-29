use axum::{routing::post, Router};

pub async fn create_order_rs() {}

pub fn app() -> Router {
    Router::new().route("/api/orders", post(create_order_rs))
}
