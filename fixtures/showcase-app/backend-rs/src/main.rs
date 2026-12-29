//! Axum order router demonstrating Rust cross-boundary route tracing.

use axum::{routing::{get, post}, Router};

pub async fn create_order_rs() {}
pub async fn get_order_rs() {}

pub fn app() -> Router {
    Router::new()
        .route("/api/orders", post(create_order_rs))
        .route("/api/orders/:id", get(get_order_rs))
}
