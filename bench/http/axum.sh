#!/usr/bin/env bash
set -eu
mkdir -p axum/src
sed 's/axum = "0.8"/axum = {version = "0.8", features = ["multipart"]}/' rust/axum/Cargo.toml >axum/Cargo.toml
cat >>axum/Cargo.toml <<'TOML'

serde = {version = "1", features = ["derive"]}
serde_json = "1"
sha2 = "0.10"
TOML
sed -e '/^pub fn routes/,$d' -e 's/laravel::axum/axum/g' -e '/use laravel::prelude::Router/d' rust/laravel/src/routes/web.rs >axum/src/main.rs
cat >>axum/src/main.rs <<'RS'
use axum::{Router,routing::{get,post}};

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let router = Router::new()
        .route("/", get(|| async {}))
        .route("/user", post(|| async {}))
        .route("/user/{id}", get(user_by_id))
        .route("/serialization", get(serialization))
        .route("/deserialization", post(deserialization))
        .route("/upload", post(upload));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:3000").await.unwrap();
    axum::serve(listener, router).await.unwrap();
}
RS
