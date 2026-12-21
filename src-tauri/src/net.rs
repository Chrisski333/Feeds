//! CORS-free network bridge.
//!
//! Web pages may only read responses from foreign servers that explicitly
//! allow it (CORS). Many RSS feeds, web pages used for link previews and
//! smaller Fediverse servers do not send the required headers, so the
//! interface routes every cross-origin `fetch()` through this module instead
//! (see `installNativeFetch()` in `src/lib/native.ts`).
//!
//! # Wire format
//!
//! To avoid the cost of encoding binary bodies (images, videos for upload) as
//! JSON arrays, request and response travel as raw bytes over Tauri's IPC
//! channel, framed like this:
//!
//! ```text
//! ┌──────────────────────┬─────────────────────────┬──────────────────────┐
//! │ u32, big endian: n   │ n bytes of JSON metadata │ body bytes (the rest) │
//! └──────────────────────┴─────────────────────────┴──────────────────────┘
//! ```
//!
//! Request metadata is [`FetchRequest`], response metadata [`FetchResponse`].

use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::ipc::{InvokeBody, Request, Response};

/// Upper limit for a single response body. Protects against endless streams
/// and accidental downloads of huge files into memory.
const MAX_RESPONSE_BYTES: usize = 80 * 1024 * 1024;

/// Default time limit for a whole request (connect, send, receive).
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

/// Shared HTTP client. One instance keeps connections (and cookies) alive
/// across requests, just like a browser session.
pub struct HttpClient(pub reqwest::Client);

impl HttpClient {
    /// Builds the client with a descriptive User-Agent, a cookie jar and the
    /// platform-appropriate certificate verification.
    pub fn new() -> Self {
        let builder = reqwest::Client::builder()
            .user_agent(user_agent())
            .cookie_store(true)
            .connect_timeout(Duration::from_secs(20))
            .redirect(reqwest::redirect::Policy::limited(10));
        let client = configure_tls(builder)
            .build()
            .expect("the HTTP client configuration is static and always valid");
        Self(client)
    }
}

/// The User-Agent sent with every request unless the interface sets its own.
/// Server operators can recognise the app and find the project page.
pub fn user_agent() -> String {
    format!(
        "AUTEVICOMediaverseFeeds/{} (+https://github.com/Chrisski333/Feeds)",
        env!("CARGO_PKG_VERSION")
    )
}

/// Desktop and iOS: verify certificates with the operating system's trust
/// store (respects company root certificates and user-installed CAs).
#[cfg(not(target_os = "android"))]
fn configure_tls(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    builder.tls_backend_rustls()
}

/// Android: the platform verifier would need additional Java glue code, so
/// the Mozilla root certificate bundle compiled into the app is used instead.
#[cfg(target_os = "android")]
fn configure_tls(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    let roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    let mut config = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    // A preconfigured TLS setup must announce HTTP/2 support itself.
    config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    builder.tls_backend_preconfigured(config)
}

/// Metadata of a request coming from the interface.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FetchRequest {
    /// Absolute http(s) URL.
    url: String,
    /// HTTP method, `GET` if missing.
    method: Option<String>,
    /// Request headers as name/value pairs (order and duplicates preserved).
    #[serde(default)]
    headers: Vec<(String, String)>,
    /// Optional time limit in milliseconds.
    timeout_ms: Option<u64>,
}

/// Metadata of the response sent back to the interface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct FetchResponse {
    status: u16,
    status_text: String,
    /// Final URL after following redirects.
    url: String,
    headers: Vec<(String, String)>,
}

/// Performs one HTTP request on behalf of the interface.
///
/// Errors are returned as German, user-presentable messages; the interface
/// turns them into a rejected `fetch()` promise (`TypeError`-like failure).
#[tauri::command]
pub async fn net_fetch(
    client: State<'_, HttpClient>,
    request: Request<'_>,
) -> Result<Response, String> {
    let InvokeBody::Raw(raw) = request.body() else {
        return Err("Ungültige Anfrage an die Netzwerkbrücke.".into());
    };
    let (meta, body) = split_frame(raw)?;
    let meta: FetchRequest =
        serde_json::from_slice(meta).map_err(|e| format!("Ungültige Anfragedaten: {e}"))?;

    let url = url::Url::parse(&meta.url).map_err(|e| format!("Ungültige Adresse: {e}"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Nur http- und https-Adressen sind erlaubt.".into());
    }
    let method_name = meta.method.as_deref().unwrap_or("GET").to_ascii_uppercase();
    let method = reqwest::Method::from_bytes(method_name.as_bytes())
        .map_err(|_| format!("Unbekannte Methode {method_name}"))?;

    let mut req = client.0.request(method.clone(), url.clone()).timeout(
        meta.timeout_ms
            .map(Duration::from_millis)
            .unwrap_or(DEFAULT_TIMEOUT),
    );

    for (name, value) in &meta.headers {
        // The web view's own origin (tauri://localhost …) means nothing to
        // the target server and makes some of them reject the request. A
        // `Host` or length header must come from the HTTP stack itself.
        if is_dropped_request_header(name) {
            continue;
        }
        // Skip header values a real browser could not have sent either.
        if let (Ok(n), Ok(v)) = (
            reqwest::header::HeaderName::from_bytes(name.as_bytes()),
            reqwest::header::HeaderValue::from_str(value),
        ) {
            req = req.header(n, v);
        }
    }
    if !body.is_empty() && method != reqwest::Method::GET && method != reqwest::Method::HEAD {
        req = req.body(body.to_vec());
    }

    let mut res = req.send().await.map_err(describe_error)?;

    if res
        .content_length()
        .is_some_and(|len| len as usize > MAX_RESPONSE_BYTES)
    {
        return Err("Antwort zu groß.".into());
    }
    let status = res.status();
    let response_meta = FetchResponse {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().to_string(),
        url: res.url().to_string(),
        headers: res
            .headers()
            .iter()
            .filter_map(|(k, v)| Some((k.as_str().to_string(), v.to_str().ok()?.to_string())))
            .collect(),
    };

    // Read the body chunk by chunk to enforce the size limit even when the
    // server does not announce a Content-Length.
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(describe_error)? {
        if data.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err("Antwort zu groß.".into());
        }
        data.extend_from_slice(&chunk);
    }

    let meta_json = serde_json::to_vec(&response_meta).map_err(|e| e.to_string())?;
    Ok(Response::new(join_frame(&meta_json, &data)))
}

/// Headers that are never forwarded to the target server.
fn is_dropped_request_header(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "origin" | "host" | "content-length" | "connection" | "transfer-encoding"
    )
}

/// Splits an incoming frame into metadata and body (see module docs).
fn split_frame(raw: &[u8]) -> Result<(&[u8], &[u8]), String> {
    let header: [u8; 4] = raw
        .get(..4)
        .and_then(|b| b.try_into().ok())
        .ok_or("Anfrage unvollständig.")?;
    let len = u32::from_be_bytes(header) as usize;
    let end = 4usize
        .checked_add(len)
        .filter(|end| *end <= raw.len())
        .ok_or("Anfrage unvollständig.")?;
    Ok((&raw[4..end], &raw[end..]))
}

/// Builds an outgoing frame from metadata and body (see module docs).
fn join_frame(meta: &[u8], body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(4 + meta.len() + body.len());
    out.extend_from_slice(&(meta.len() as u32).to_be_bytes());
    out.extend_from_slice(meta);
    out.extend_from_slice(body);
    out
}

/// Turns a transport error into a short German message for the interface.
fn describe_error(e: reqwest::Error) -> String {
    if e.is_timeout() {
        "Zeitüberschreitung – der Server antwortet nicht.".into()
    } else if e.is_connect() {
        format!("Verbindung fehlgeschlagen: {e}")
    } else if e.is_redirect() {
        "Zu viele Weiterleitungen.".into()
    } else {
        format!("Netzwerkfehler: {e}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let frame = join_frame(b"{\"a\":1}", b"hello");
        let (meta, body) = split_frame(&frame).unwrap();
        assert_eq!(meta, b"{\"a\":1}");
        assert_eq!(body, b"hello");
    }

    #[test]
    fn truncated_frames_are_rejected() {
        assert!(split_frame(&[0, 0]).is_err());
        assert!(split_frame(&[0, 0, 0, 9, b'{']).is_err());
    }

    #[test]
    fn origin_is_never_forwarded() {
        assert!(is_dropped_request_header("Origin"));
        assert!(!is_dropped_request_header("Authorization"));
    }
}
