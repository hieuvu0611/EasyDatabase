//! MCP (Model Context Protocol) server — Dual Transport (HTTP POST /mcp & SSE + JSON-RPC 2.0 over TCP).
//!
//! Listens on `127.0.0.1:{port}` (default 3456) and shares AppState
//! with the Tauri frontend process — no extra IPC or separate binary needed.
//!
//! Dual transport supports:
//! 1. HTTP / SSE (Cursor, Claude Desktop, Streamable HTTP):
//!    - POST /mcp (JSON-RPC payload in body, returns JSON-RPC response with CORS headers)
//!    - GET /sse (SSE event stream endpoint: /mcp)
//!    - OPTIONS * (CORS preflight)
//! 2. Raw TCP line-based JSON-RPC (Netcat, direct sockets):
//!    - Line-delimited JSON-RPC 2.0 requests

pub(crate) mod access;
pub(crate) mod access_commands;
mod access_runtime;
pub(crate) mod approval;
pub mod audit;
pub(crate) mod tools;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;

use crate::state::AppState;

// ── JSON-RPC 2.0 types ────────────────────────────────────────────────────────

#[derive(Deserialize, Clone)]
struct RpcRequest {
    #[allow(dead_code)]
    #[serde(default)]
    jsonrpc: String,
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

#[derive(Serialize)]
struct RpcResponse {
    jsonrpc: &'static str,
    id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<RpcError>,
}

#[derive(Serialize)]
struct RpcError {
    code: i32,
    message: String,
}

impl RpcResponse {
    fn ok(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: Some(result),
            error: None,
        }
    }
    fn err(id: Value, code: i32, msg: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(RpcError {
                code,
                message: msg.into(),
            }),
        }
    }
}

// ── Server entry point ────────────────────────────────────────────────────────

pub async fn serve(state: AppState, port: u16) {
    let addr = format!("127.0.0.1:{port}");
    let listener = match TcpListener::bind(&addr).await {
        Ok(l) => {
            eprintln!("[MCP] Listening on {addr}");
            l
        }
        Err(e) => {
            eprintln!("[MCP] Failed to bind {addr}: {e}");
            return;
        }
    };

    loop {
        match listener.accept().await {
            Ok((stream, peer)) => {
                eprintln!("[MCP] Client connected: {peer}");
                let state = state.clone();
                tokio::spawn(async move {
                    if let Err(e) = handle_connection(stream, state).await {
                        eprintln!("[MCP] Connection error: {e}");
                    }
                });
            }
            Err(e) => eprintln!("[MCP] Accept error: {e}"),
        }
    }
}

// ── Per-connection handler ────────────────────────────────────────────────────

const MAX_LINE_BYTES: usize = 10 * 1024 * 1024;
const MAX_HEADER_LINE_BYTES: usize = 16 * 1024;
const MAX_HEADER_COUNT: usize = 128;

async fn read_bounded_line<R: AsyncBufReadExt + Unpin>(
    reader: &mut R,
    buf: &mut String,
    max_bytes: usize,
) -> std::io::Result<usize> {
    buf.clear();
    let mut bytes = Vec::new();
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            break;
        }
        if let Some(newline_pos) = available.iter().position(|&b| b == b'\n') {
            let to_take = newline_pos + 1;
            if bytes.len() + to_take > max_bytes {
                reader.consume(to_take);
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "Line exceeds maximum allowed length",
                ));
            }
            bytes.extend_from_slice(&available[..to_take]);
            reader.consume(to_take);
            break;
        } else {
            let len = available.len();
            if bytes.len() + len > max_bytes {
                reader.consume(len);
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "Line exceeds maximum allowed length",
                ));
            }
            bytes.extend_from_slice(available);
            reader.consume(len);
        }
    }
    let total = bytes.len();
    if total > 0 {
        *buf = String::from_utf8(bytes)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
    }
    Ok(total)
}

fn has_host_prefix(origin: &str, prefix: &str) -> bool {
    if let Some(rest) = origin.strip_prefix(prefix) {
        rest.is_empty() || rest.starts_with(':') || rest.starts_with('/')
    } else {
        false
    }
}

fn is_allowed_origin(origin: &str) -> bool {
    let o = origin.trim().to_ascii_lowercase();
    has_host_prefix(&o, "http://localhost")
        || has_host_prefix(&o, "https://localhost")
        || has_host_prefix(&o, "http://127.0.0.1")
        || has_host_prefix(&o, "https://127.0.0.1")
        || has_host_prefix(&o, "http://[::1]")
        || has_host_prefix(&o, "https://[::1]")
        || has_host_prefix(&o, "http://tauri.localhost")
        || has_host_prefix(&o, "https://tauri.localhost")
        || o.starts_with("tauri://")
        || o.starts_with("vscode-webview://")
}

async fn handle_connection(
    stream: tokio::net::TcpStream,
    state: AppState,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (reader, mut writer) = stream.into_split();
    let mut reader = BufReader::new(reader);
    handle_stream(&mut reader, &mut writer, &state).await?;
    eprintln!("[MCP] Client disconnected");
    Ok(())
}

async fn handle_stream<R: AsyncBufReadExt + AsyncReadExt + Unpin, W: AsyncWriteExt + Unpin>(
    reader: &mut R,
    writer: &mut W,
    state: &AppState,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut line = String::new();

    loop {
        let bytes_read = read_bounded_line(reader, &mut line, MAX_LINE_BYTES).await?;
        if bytes_read == 0 {
            break;
        }

        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if trimmed.starts_with("POST ")
            || trimmed.starts_with("GET ")
            || trimmed.starts_with("OPTIONS ")
            || trimmed.starts_with("HEAD ")
            || trimmed.starts_with("PUT ")
            || trimmed.starts_with("DELETE ")
            || trimmed.starts_with("PATCH ")
        {
            let keep_alive = handle_http_request(trimmed, reader, writer, state).await?;
            if !keep_alive {
                break;
            }
        } else {
            handle_raw_jsonrpc_line(trimmed, writer, state).await?;
        }
    }

    Ok(())
}

async fn handle_raw_jsonrpc_line<W: AsyncWriteExt + Unpin>(
    line: &str,
    writer: &mut W,
    state: &AppState,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let response_str = match serde_json::from_str::<RpcRequest>(line) {
        Err(e) => {
            let resp = RpcResponse::err(Value::Null, -32700, format!("Parse error: {e}"));
            serde_json::to_string(&resp)?
        }
        Ok(req) => {
            // Notifications have no id — no response required
            if req.id.is_none() {
                return Ok(());
            }

            let id = req.id.clone().unwrap_or(Value::Null);
            let resp = match dispatch(req, state).await {
                Ok(result) => RpcResponse::ok(id, result),
                Err((code, msg)) => RpcResponse::err(id, code, msg),
            };
            serde_json::to_string(&resp)?
        }
    };

    writer.write_all(response_str.as_bytes()).await?;
    writer.write_all(b"\n").await?;
    writer.flush().await?;
    Ok(())
}

async fn handle_http_request<
    R: AsyncBufReadExt + AsyncReadExt + Unpin,
    W: AsyncWriteExt + Unpin,
>(
    request_line: &str,
    reader: &mut R,
    writer: &mut W,
    state: &AppState,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let uri = parts.next().unwrap_or("/");

    let mut content_length = 0;
    let mut origin_header: Option<String> = None;
    let mut header_line = String::new();
    let mut header_count = 0usize;

    loop {
        let n = read_bounded_line(&mut *reader, &mut header_line, MAX_HEADER_LINE_BYTES).await?;
        if n == 0 {
            break;
        }
        let trimmed = header_line.trim();
        if trimmed.is_empty() {
            break;
        }
        header_count += 1;
        if header_count > MAX_HEADER_COUNT {
            let resp = "HTTP/1.1 431 Request Header Fields Too Large\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
            writer.write_all(resp.as_bytes()).await?;
            writer.flush().await?;
            return Ok(false);
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim();
            if key.eq_ignore_ascii_case("content-length") {
                if let Ok(len) = v.trim().parse::<usize>() {
                    content_length = len;
                }
            } else if key.eq_ignore_ascii_case("origin") {
                origin_header = Some(v.trim().to_string());
            }
        }
    }

    let cors_origin = match origin_header {
        Some(ref origin) if !is_allowed_origin(origin) => {
            let resp = "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
            writer.write_all(resp.as_bytes()).await?;
            writer.flush().await?;
            return Ok(false);
        }
        Some(origin) => origin,
        None => "http://localhost".to_string(),
    };

    if method == "OPTIONS" {
        let resp = format!(
            "HTTP/1.1 204 No Content\r\n\
             Access-Control-Allow-Origin: {}\r\n\
             Access-Control-Allow-Methods: POST, GET, OPTIONS\r\n\
             Access-Control-Allow-Headers: Content-Type, Authorization, x-session-id\r\n\
             Access-Control-Max-Age: 86400\r\n\
             Content-Length: 0\r\n\r\n",
            cors_origin
        );
        writer.write_all(resp.as_bytes()).await?;
        writer.flush().await?;
        return Ok(true);
    }

    if method == "GET" {
        if uri.starts_with("/sse") {
            let resp = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: text/event-stream\r\n\
                 Cache-Control: no-cache\r\n\
                 Connection: keep-alive\r\n\
                 Access-Control-Allow-Origin: {}\r\n\r\n\
                 event: endpoint\r\ndata: /mcp\r\n\r\n",
                cors_origin
            );
            writer.write_all(resp.as_bytes()).await?;
            writer.flush().await?;
            return Ok(true);
        }

        let body = serde_json::to_string(&json!({
            "status": "ok",
            "server": "easydatabase",
            "protocolVersion": "2024-11-05"
        }))?;
        let resp = format!(
            "HTTP/1.1 200 OK\r\n\
             Content-Type: application/json\r\n\
             Access-Control-Allow-Origin: {}\r\n\
             Content-Length: {}\r\n\r\n\
             {}",
            cors_origin,
            body.len(),
            body
        );
        writer.write_all(resp.as_bytes()).await?;
        writer.flush().await?;
        return Ok(true);
    }

    if method == "POST" {
        if content_length > 10 * 1024 * 1024 {
            let resp =
                "HTTP/1.1 413 Payload Too Large\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
            writer.write_all(resp.as_bytes()).await?;
            writer.flush().await?;
            return Ok(false);
        }

        let mut body_bytes = vec![0u8; content_length];
        reader.read_exact(&mut body_bytes).await?;

        let body_str = String::from_utf8_lossy(&body_bytes);
        let resp_json = match serde_json::from_str::<RpcRequest>(&body_str) {
            Err(e) => {
                let err_resp = RpcResponse::err(Value::Null, -32700, format!("Parse error: {e}"));
                serde_json::to_string(&err_resp)?
            }
            Ok(req) => {
                if req.id.is_none()
                    || req.method == "notifications/initialized"
                    || req.method == "initialized"
                {
                    let http_resp = format!(
                        "HTTP/1.1 202 Accepted\r\n\
                         Access-Control-Allow-Origin: {}\r\n\
                         Access-Control-Allow-Headers: Content-Type, Authorization, x-session-id\r\n\
                         Content-Length: 0\r\n\r\n",
                        cors_origin
                    );
                    writer.write_all(http_resp.as_bytes()).await?;
                    writer.flush().await?;
                    return Ok(true);
                }

                let id = req.id.clone().unwrap_or(Value::Null);
                let resp = match dispatch(req, state).await {
                    Ok(result) => RpcResponse::ok(id, result),
                    Err((code, msg)) => RpcResponse::err(id, code, msg),
                };
                serde_json::to_string(&resp)?
            }
        };

        let http_resp = format!(
            "HTTP/1.1 200 OK\r\n\
             Content-Type: application/json\r\n\
             Access-Control-Allow-Origin: {}\r\n\
             Access-Control-Allow-Headers: Content-Type, Authorization, x-session-id\r\n\
             Content-Length: {}\r\n\r\n\
             {}",
            cors_origin,
            resp_json.len(),
            resp_json
        );
        writer.write_all(http_resp.as_bytes()).await?;
        writer.flush().await?;
        return Ok(true);
    }

    let resp = "HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
    writer.write_all(resp.as_bytes()).await?;
    writer.flush().await?;
    Ok(false)
}

// ── JSON-RPC dispatcher ───────────────────────────────────────────────────────

async fn dispatch(req: RpcRequest, state: &AppState) -> Result<Value, (i32, String)> {
    match req.method.as_str() {
        "initialize" => Ok(json!({
            "protocolVersion": "2024-11-05",
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": { "name": "easydatabase", "version": "0.1.0" }
        })),

        "notifications/initialized" | "initialized" => Ok(json!({})),

        "tools/list" => Ok(json!({ "tools": tools::tool_definitions() })),

        "tools/call" => {
            let name = req.params["name"]
                .as_str()
                .ok_or_else(|| (-32602i32, "Missing 'name' in params".to_string()))?
                .to_string();
            let args = req.params.get("arguments").cloned().unwrap_or(json!({}));
            tools::call_tool(&name, args, state)
                .await
                .map_err(|e| (-32603i32, e))
        }

        "ping" => Ok(json!({})),

        // -32601 = Method not found (JSON-RPC 2.0 §5.1)
        m => Err((-32601, format!("Method not found: {m}"))),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_dispatch_initialize() {
        let state = AppState::new();
        let req = RpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!(1)),
            method: "initialize".into(),
            params: json!({}),
        };
        let res = dispatch(req, &state).await.unwrap();
        assert_eq!(res["protocolVersion"], "2024-11-05");
        assert_eq!(res["serverInfo"]["name"], "easydatabase");
    }

    #[tokio::test]
    async fn test_dispatch_ping() {
        let state = AppState::new();
        let req = RpcRequest {
            jsonrpc: "2.0".into(),
            id: Some(json!("ping-1")),
            method: "ping".into(),
            params: json!({}),
        };
        let res = dispatch(req, &state).await.unwrap();
        assert_eq!(res, json!({}));
    }

    #[tokio::test]
    async fn test_http_request_get_sse() {
        let state = AppState::new();
        let mut input = std::io::Cursor::new(b"Host: 127.0.0.1\r\n\r\n".to_vec());
        let mut output = Vec::new();

        handle_http_request("GET /sse HTTP/1.1", &mut input, &mut output, &state)
            .await
            .unwrap();

        let out_str = String::from_utf8(output).unwrap();
        assert!(out_str.starts_with("HTTP/1.1 200 OK"));
        assert!(out_str.contains("text/event-stream"));
        assert!(out_str.contains("event: endpoint"));
        assert!(out_str.contains("data: /mcp"));
    }

    #[tokio::test]
    async fn test_http_request_options_cors() {
        let state = AppState::new();
        let mut input = std::io::Cursor::new(b"Host: 127.0.0.1\r\n\r\n".to_vec());
        let mut output = Vec::new();

        handle_http_request("OPTIONS /mcp HTTP/1.1", &mut input, &mut output, &state)
            .await
            .unwrap();

        let out_str = String::from_utf8(output).unwrap();
        assert!(out_str.starts_with("HTTP/1.1 204 No Content"));
        assert!(out_str.contains("Access-Control-Allow-Origin: http://localhost"));
    }

    #[tokio::test]
    async fn test_http_request_rejects_foreign_origin() {
        let state = AppState::new();
        let body = "{\"jsonrpc\":\"2.0\",\"id\":99,\"method\":\"ping\",\"params\":{}}\n";
        let raw_stream = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://evil.example.com\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        );
        let mut input = std::io::Cursor::new(raw_stream.into_bytes());
        let mut output = Vec::new();

        handle_stream(&mut input, &mut output, &state)
            .await
            .unwrap();

        let out_str = String::from_utf8(output).unwrap();
        assert!(out_str.starts_with("HTTP/1.1 403 Forbidden"));
        assert!(!out_str.contains("\"id\":99"));
        assert!(!out_str.contains("\"jsonrpc\""));
    }

    #[tokio::test]
    async fn opaque_and_file_origins_cannot_access_mcp() {
        for origin in ["null", "file://"] {
            let state = AppState::new();
            let body = r#"{"jsonrpc":"2.0","id":99,"method":"ping"}"#;
            let req = format!(
                "Host: 127.0.0.1\r\nOrigin: {origin}\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            let mut input = std::io::Cursor::new(req.into_bytes());
            let mut output = Vec::new();
            handle_http_request("POST /mcp HTTP/1.1", &mut input, &mut output, &state)
                .await
                .unwrap();
            let response = String::from_utf8(output).unwrap();
            assert!(
                response.starts_with("HTTP/1.1 403 Forbidden"),
                "origin {origin}: {response}"
            );
            assert!(!response.contains("\"id\":99"));
        }
    }

    #[tokio::test]
    async fn test_http_request_notification_accepted() {
        let state = AppState::new();
        let body = r#"{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}"#;
        let req = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
        let mut input = std::io::Cursor::new(req.into_bytes());
        let mut output = Vec::new();

        let keep_alive = handle_http_request("POST /mcp HTTP/1.1", &mut input, &mut output, &state)
            .await
            .unwrap();
        assert!(keep_alive);

        let out_str = String::from_utf8(output).unwrap();
        assert!(out_str.starts_with("HTTP/1.1 202 Accepted"));
    }

    #[tokio::test]
    async fn test_read_bounded_line_rejects_oversized_line() {
        let data = vec![b'a'; 128];
        let mut cursor = std::io::Cursor::new(data);
        let mut buf = String::new();
        let res = read_bounded_line(&mut cursor, &mut buf, 64).await;
        assert!(res.is_err());
    }

    #[tokio::test]
    async fn test_http_request_post_mcp() {
        let state = AppState::new();
        let body = r#"{"jsonrpc":"2.0","id":42,"method":"ping","params":{}}"#;
        let req = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
        let mut input = std::io::Cursor::new(req.into_bytes());
        let mut output = Vec::new();

        handle_http_request("POST /mcp HTTP/1.1", &mut input, &mut output, &state)
            .await
            .unwrap();

        let out_str = String::from_utf8(output).unwrap();
        assert!(out_str.starts_with("HTTP/1.1 200 OK"));
        assert!(out_str.contains("application/json"));
        assert!(out_str.contains("\"id\":42"));
        assert!(out_str.contains("\"result\":{}"));
    }
}
