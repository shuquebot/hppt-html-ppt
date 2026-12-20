//! Phone remote over the local network.
//!
//! The player runs a small HTTP + WebSocket server reachable only from the local network.
//! A phone scans a QR code that encodes `http://<lan-ip>:<port>/r/<token>`, which serves a
//! self-contained remote page. The page connects to `/ws/<token>` and must pair by entering
//! the 4-digit code shown on the computer. A paired phone receives a session secret so it can
//! reconnect after a network blip without the code. Stopping the server revokes everything.
//!
//! Protocol (JSON text frames, at most 4 KiB from the phone):
//! - phone → host: `{type:"pair", code}`, `{type:"hello", secret}`, `{type:"ping"}`,
//!   and commands `{op:"next"|"prev"|"goto"|"black"|"white"|"play", from, index?, video?, seq}`.
//! - host → phone: `{type:"paired", secret}`, `{type:"error", code, left?}`, `{type:"pong"}`,
//!   `{type:"received", seq}`, `{type:"bye"}` and `{type:"state", title, step, total, page, pages, note, nextTitle,
//!   elapsedMs, paused, video, blank, rejected?}` where `step` is the zero-based step index.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::serve::ListenerExt;
use axum::Router;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};

/// The phone page, embedded so the remote works without any files or network access.
const PAGE: &str = include_str!("../remote/index.html");

/// Tried first so the address stays the same between sessions; any free port is used otherwise.
pub const PREFERRED_PORT: u16 = 47_800;
/// Largest message accepted from a phone.
pub const MAX_MESSAGE: usize = 4 * 1024;
/// Paired phones at the same time.
pub const MAX_SESSIONS: usize = 3;
/// Wrong codes before the link (token) and the code are replaced.
pub const MAX_FAILURES: u32 = 5;
/// Open sockets at the same time, paired or not.
const MAX_CONNECTIONS: usize = 16;
const HEARTBEAT: Duration = Duration::from_secs(5);
/// A socket with no inbound frame (including pongs) for this long is dropped.
const DEAD_AFTER: Duration = Duration::from_secs(15);
/// A socket must pair or resume within this time.
const AUTH_TIMEOUT: Duration = Duration::from_secs(10);
/// A paired phone without a live socket keeps its seat for this long.
const SESSION_GRACE: Duration = Duration::from_secs(120);
/// Command sequence numbers remembered per session for de-duplication.
const SEQ_WINDOW: usize = 64;
/// Replaced tokens that still accept reconnecting paired phones (never new pairings).
const RETIRED_TOKENS: usize = 4;
const OUTBOX: usize = 32;
const MAX_TITLE: usize = 200;
const MAX_NOTE: usize = 8000;

pub const EVENT_COMMAND: &str = "remote-command";
pub const EVENT_STATUS: &str = "remote-status";

/// Receives events for the interface: `(name, payload)`.
pub type Sink = Arc<dyn Fn(&str, Value) + Send + Sync>;

// ---------- Randomness ----------

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("system random number generator unavailable");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

fn random_code() -> String {
    // Rejection sampling keeps all 10 000 codes equally likely.
    loop {
        let mut buf = [0u8; 2];
        getrandom::fill(&mut buf).expect("system random number generator unavailable");
        let n = u16::from_le_bytes(buf);
        if n < 60_000 {
            return format!("{:04}", n % 10_000);
        }
    }
}

// ---------- Messages ----------

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
#[serde(rename_all = "lowercase")]
pub enum Blank {
    #[default]
    None,
    Black,
    White,
}

/// Presentation state published by the interface.
#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PublishState {
    pub title: String,
    /// Zero-based step index.
    pub step: u32,
    pub total: u32,
    pub page: u32,
    pub pages: u32,
    pub note: String,
    pub next_title: String,
    pub elapsed_ms: u64,
    pub paused: bool,
    /// Nonzero only while the active output is waiting for a manual video start.
    pub video: u32,
    pub blank: Blank,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    Next,
    Prev,
    Goto,
    Play,
    Black,
    White,
}

/// A validated command from a phone, emitted to the interface as `remote-command`.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Command {
    pub op: Op,
    /// The step the phone saw when it sent the command.
    pub from: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video: Option<u32>,
    #[serde(skip)]
    pub seq: u64,
}

/// Everything a phone may send. Unknown fields are ignored; types are checked by serde.
#[derive(Deserialize, Debug, Default)]
#[serde(default)]
struct Inbound {
    #[serde(rename = "type")]
    kind: Option<String>,
    op: Option<Op>,
    from: Option<u32>,
    index: Option<u32>,
    video: Option<u32>,
    seq: Option<u64>,
    code: Option<String>,
    secret: Option<String>,
}

fn truncate(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((at, _)) => s[..at].to_owned(),
        None => s.to_owned(),
    }
}

fn state_message(s: &PublishState) -> Value {
    json!({
        "type": "state",
        "title": truncate(&s.title, MAX_TITLE),
        "step": s.step,
        "total": s.total,
        "page": s.page,
        "pages": s.pages,
        "note": truncate(&s.note, MAX_NOTE),
        "nextTitle": truncate(&s.next_title, MAX_TITLE),
        "elapsedMs": s.elapsed_ms,
        "paused": s.paused,
        "video": s.video,
        "blank": s.blank,
    })
}

fn error_message(code: &str) -> Value {
    json!({ "type": "error", "code": code })
}

// ---------- Pairing and session state ----------

#[derive(Debug, PartialEq, Eq)]
pub enum PairError {
    /// Wrong code; `left` attempts remain before the link is replaced.
    BadCode { left: u32 },
    /// Wrong code and the link was replaced: the phone must scan the new QR code.
    Rotated,
    /// Already as many phones as allowed.
    Full,
    /// The session secret is unknown (server restarted or session expired).
    UnknownSession,
    /// This link can no longer be used to pair.
    LinkExpired,
}

impl PairError {
    fn to_message(&self) -> Value {
        match self {
            PairError::BadCode { left } => json!({ "type": "error", "code": "bad_code", "left": left }),
            PairError::Rotated | PairError::LinkExpired => error_message("link_expired"),
            PairError::Full => error_message("full"),
            PairError::UnknownSession => error_message("unknown_session"),
        }
    }
}

struct Session {
    conn: Option<u64>,
    last_seen: Instant,
    seqs: VecDeque<u64>,
}

struct Conn {
    tx: mpsc::Sender<Message>,
    session: Option<String>,
}

#[derive(PartialEq, Eq, Debug, Clone, Copy)]
pub enum TokenKind {
    Current,
    Retired,
}

/// Pairing, sessions and the last published state. Network-independent so it can be tested directly.
pub struct Hub {
    token: String,
    retired: VecDeque<String>,
    code: String,
    failures: u32,
    sessions: HashMap<String, Session>,
    conns: HashMap<u64, Conn>,
    next_conn: u64,
    state: Option<PublishState>,
    /// Step the host is at, advanced optimistically after an accepted next/prev so that two
    /// commands sent from the same step cannot both move the deck.
    step: Option<u32>,
    blank: Blank,
}

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

impl Hub {
    pub fn new() -> Self {
        Hub {
            token: random_hex(16),
            retired: VecDeque::new(),
            code: random_code(),
            failures: 0,
            sessions: HashMap::new(),
            conns: HashMap::new(),
            next_conn: 1,
            state: None,
            step: None,
            blank: Blank::None,
        }
    }

    #[cfg(test)]
    pub fn token(&self) -> &str {
        &self.token
    }

    #[cfg(test)]
    pub fn code(&self) -> &str {
        &self.code
    }

    pub fn token_kind(&self, token: &str) -> Option<TokenKind> {
        if token == self.token {
            Some(TokenKind::Current)
        } else if self.retired.iter().any(|t| t == token) {
            Some(TokenKind::Retired)
        } else {
            None
        }
    }

    /// Phones with a paired, live socket.
    pub fn phones(&self) -> usize {
        self.sessions.values().filter(|s| s.conn.is_some()).count()
    }

    fn purge_sessions(&mut self) {
        self.sessions.retain(|_, s| s.conn.is_some() || s.last_seen.elapsed() < SESSION_GRACE);
    }

    /// Replaces the token and code. Returns unpaired sockets, which must be closed.
    fn rotate(&mut self) -> Vec<u64> {
        let old = std::mem::replace(&mut self.token, random_hex(16));
        self.retired.push_back(old);
        while self.retired.len() > RETIRED_TOKENS {
            self.retired.pop_front();
        }
        self.code = random_code();
        self.failures = 0;
        self.conns.iter().filter(|(_, c)| c.session.is_none()).map(|(id, _)| *id).collect()
    }

    /// Checks a pairing code. On success returns the new session secret.
    pub fn pair(&mut self, conn: u64, code: &str) -> Result<String, PairError> {
        if code != self.code {
            self.failures += 1;
            if self.failures >= MAX_FAILURES {
                return Err(PairError::Rotated);
            }
            return Err(PairError::BadCode { left: MAX_FAILURES - self.failures });
        }
        self.purge_sessions();
        if self.sessions.len() >= MAX_SESSIONS {
            return Err(PairError::Full);
        }
        self.failures = 0;
        let secret = random_hex(16);
        self.sessions
            .insert(secret.clone(), Session { conn: Some(conn), last_seen: Instant::now(), seqs: VecDeque::new() });
        if let Some(c) = self.conns.get_mut(&conn) {
            c.session = Some(secret.clone());
        }
        Ok(secret)
    }

    /// Resumes a paired session on a new socket. Returns a previous socket of the same
    /// session, which must be closed.
    pub fn resume(&mut self, conn: u64, secret: &str) -> Result<Option<u64>, PairError> {
        self.purge_sessions();
        let session = self.sessions.get_mut(secret).ok_or(PairError::UnknownSession)?;
        let previous = session.conn.replace(conn).filter(|&c| c != conn);
        session.last_seen = Instant::now();
        if let Some(c) = previous.and_then(|id| self.conns.get_mut(&id)) {
            c.session = None;
        }
        if let Some(c) = self.conns.get_mut(&conn) {
            c.session = Some(secret.to_owned());
        }
        Ok(previous)
    }

    /// Validates a command from a paired session. Returns the command to forward, or None if
    /// it is a duplicate (same `seq`) or stale (`from` differs from the current step).
    pub fn command(&mut self, secret: &str, cmd: Command) -> Option<Command> {
        let session = self.sessions.get_mut(secret)?;
        session.last_seen = Instant::now();
        if session.seqs.contains(&cmd.seq) {
            return None;
        }
        session.seqs.push_back(cmd.seq);
        while session.seqs.len() > SEQ_WINDOW {
            session.seqs.pop_front();
        }
        let total = self.state.as_ref().map(|s| s.total).filter(|&t| t > 0);
        match cmd.op {
            Op::Next | Op::Prev => {
                if let Some(step) = self.step {
                    if cmd.from != Some(step) {
                        return None;
                    }
                    // Mirror the player: with a blank screen, next/prev only clear the blank.
                    if self.blank != Blank::None {
                        self.blank = Blank::None;
                    } else if cmd.op == Op::Next {
                        let last = total.map_or(u32::MAX, |t| t - 1);
                        self.step = Some(step.saturating_add(1).min(last));
                    } else {
                        self.step = Some(step.saturating_sub(1));
                    }
                }
            }
            Op::Goto => {
                let index = cmd.index?;
                if total.is_some_and(|t| index >= t) {
                    return None;
                }
                self.step = Some(index);
                self.blank = Blank::None;
            }
            Op::Play => {
                let state = self.state.as_ref()?;
                if state.video == 0
                    || cmd.video != Some(state.video)
                    || self.blank != Blank::None
                    || self.step != Some(state.step)
                    || cmd.from != self.step
                {
                    return None;
                }
            }
            Op::Black | Op::White => {}
        }
        Some(cmd)
    }

    /// Stores the state and returns the message to send to paired phones.
    pub fn publish(&mut self, state: PublishState) -> Value {
        self.step = Some(state.step);
        self.blank = state.blank;
        let message = state_message(&state);
        self.state = Some(state);
        message
    }

    fn register(&mut self, tx: mpsc::Sender<Message>) -> Option<u64> {
        if self.conns.len() >= MAX_CONNECTIONS {
            return None;
        }
        let id = self.next_conn;
        self.next_conn += 1;
        self.conns.insert(id, Conn { tx, session: None });
        Some(id)
    }

    fn unregister(&mut self, id: u64) {
        if let Some(conn) = self.conns.remove(&id) {
            if let Some(s) = conn.session.and_then(|secret| self.sessions.get_mut(&secret)) {
                if s.conn == Some(id) {
                    s.conn = None;
                    s.last_seen = Instant::now();
                }
            }
        }
    }

    fn send_to(&self, id: u64, message: Message) {
        if let Some(c) = self.conns.get(&id) {
            let _ = c.tx.try_send(message);
        }
    }

    fn broadcast(&self, message: &Value) {
        let text = message.to_string();
        for conn in self.conns.values().filter(|c| c.session.is_some()) {
            // A phone that cannot keep up simply gets the next state.
            let _ = conn.tx.try_send(Message::Text(text.clone().into()));
        }
    }
}

// ---------- Server ----------

/// Public information about a running remote, sent to the interface.
#[derive(Serialize, Clone, Debug, Default)]
pub struct RemoteStatus {
    pub running: bool,
    pub url: Option<String>,
    pub code: Option<String>,
    pub qr_svg: Option<String>,
    pub phones: usize,
    /// Other addresses of this computer that may work if the first one does not.
    pub alternatives: Vec<String>,
    /// QR codes keyed by the complete session URL, so switching never reuses a stale token.
    pub alternative_qrs: HashMap<String, String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct RemoteInfo {
    pub url: String,
    pub code: String,
    pub qr_svg: String,
}

struct Shared {
    hub: Mutex<Hub>,
    sink: Sink,
    shutdown: watch::Sender<bool>,
    hosts: Vec<Ipv4Addr>,
    port: u16,
}

impl Shared {
    fn url_for(&self, host: Ipv4Addr, token: &str) -> String {
        format!("http://{host}:{}/r/{token}", self.port)
    }

    fn status(&self) -> RemoteStatus {
        let (token, code, phones) = {
            let hub = self.hub.lock().unwrap();
            (hub.token.clone(), hub.code.clone(), hub.phones())
        };
        let mut urls = self.hosts.iter().map(|&host| self.url_for(host, &token));
        let url = urls.next();
        let alternatives: Vec<_> = urls.collect();
        RemoteStatus {
            running: true,
            qr_svg: url.as_deref().map(qr_svg),
            url,
            code: Some(code),
            phones,
            alternative_qrs: alternatives.iter().map(|url| (url.clone(), qr_svg(url))).collect(),
            alternatives,
        }
    }

    fn emit_status(&self) {
        let status = self.status();
        (self.sink)(EVENT_STATUS, serde_json::to_value(status).unwrap_or(Value::Null));
    }
}

/// A running remote server. Dropping it without `stop` leaves the task running until the runtime ends.
pub struct Server {
    shared: Arc<Shared>,
    task: tokio::task::JoinHandle<()>,
}

impl Server {
    /// Binds on `bind` (the preferred port first, then any free port) and serves the remote.
    /// `hosts` are the addresses advertised to phones, best first.
    pub async fn start(bind: IpAddr, preferred: u16, hosts: Vec<Ipv4Addr>, sink: Sink) -> std::io::Result<Server> {
        let listener = match tokio::net::TcpListener::bind((bind, preferred)).await {
            Ok(l) => l,
            Err(_) => tokio::net::TcpListener::bind((bind, 0)).await?,
        };
        let port = listener.local_addr()?.port();
        // Deliver small command receipts and subsequent state updates immediately.
        let listener = listener.tap_io(|stream| {
            let _ = stream.set_nodelay(true);
        });
        let (shutdown, _) = watch::channel(false);
        let shared = Arc::new(Shared { hub: Mutex::new(Hub::new()), sink, shutdown, hosts, port });
        let app = Router::new()
            .route("/r/{token}", get(page))
            .route("/ws/{token}", get(upgrade))
            .fallback(|| async { StatusCode::NOT_FOUND })
            .with_state(shared.clone());
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await;
        });
        Ok(Server { shared, task })
    }

    #[cfg(test)]
    pub fn port(&self) -> u16 {
        self.shared.port
    }

    pub fn status(&self) -> RemoteStatus {
        self.shared.status()
    }

    pub fn info(&self) -> RemoteInfo {
        let s = self.status();
        RemoteInfo {
            url: s.url.unwrap_or_default(),
            code: s.code.unwrap_or_default(),
            qr_svg: s.qr_svg.unwrap_or_default(),
        }
    }

    pub fn publish(&self, state: PublishState) {
        let mut hub = self.shared.hub.lock().unwrap();
        let message = hub.publish(state);
        hub.broadcast(&message);
    }

    /// Stops listening and disconnects every phone. Sessions die with the server.
    pub fn stop(self) {
        let _ = self.shared.shutdown.send(true);
        // Let open sockets send their goodbye before the listener goes away; aborting at
        // once can reset connections before the last frame is flushed (seen on Windows).
        let task = self.task;
        // Tauri's runtime: stop() is also called from synchronous commands outside any runtime.
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            task.abort();
        });
    }

    #[cfg(test)]
    fn hub(&self) -> std::sync::MutexGuard<'_, Hub> {
        self.shared.hub.lock().unwrap()
    }
}

/// Only peers on the local network (or this computer) may connect.
pub fn is_local_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_local_peer(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            v6.is_loopback() || (first & 0xffc0) == 0xfe80 || (first & 0xfe00) == 0xfc00
        }
    }
}

fn is_hex_token(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

async fn page(
    State(shared): State<Arc<Shared>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
) -> Response {
    if !is_local_peer(peer.ip()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !is_hex_token(&token) || shared.hub.lock().unwrap().token_kind(&token).is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::X_FRAME_OPTIONS, "DENY"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
                 connect-src 'self' ws:; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            ),
        ],
        PAGE,
    )
        .into_response()
}

/// Rejects cross-site WebSocket requests: a browser always sends Origin, and it must name this server.
fn same_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        return true;
    };
    let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    origin.strip_prefix("http://").is_some_and(|rest| rest.eq_ignore_ascii_case(host))
}

async fn upgrade(
    State(shared): State<Arc<Shared>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !is_local_peer(peer.ip()) || !same_origin(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let kind = if is_hex_token(&token) { shared.hub.lock().unwrap().token_kind(&token) } else { None };
    let Some(kind) = kind else {
        return StatusCode::NOT_FOUND.into_response();
    };
    ws.max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(move |socket| run_socket(shared, socket, kind == TokenKind::Current))
}

fn text(value: &Value) -> Message {
    Message::Text(value.to_string().into())
}

fn close(code: u16) -> Message {
    Message::Close(Some(CloseFrame { code, reason: "".into() }))
}

/// Replies to one text frame. Returns messages for this socket and whether to close it.
fn handle_text(shared: &Shared, id: u64, may_pair: bool, raw: &str) -> (Vec<Message>, bool) {
    if raw.len() > MAX_MESSAGE {
        return (vec![close(1009)], true);
    }
    let Ok(msg) = serde_json::from_str::<Inbound>(raw) else {
        return (vec![text(&error_message("bad_request"))], false);
    };
    let mut hub = shared.hub.lock().unwrap();
    let session = hub.conns.get(&id).and_then(|c| c.session.clone());

    if let Some(op) = msg.op {
        let Some(secret) = session else {
            return (vec![text(&error_message("not_paired"))], false);
        };
        // Sequence numbers come from JavaScript, so they must be safe integers.
        let Some(seq) = msg.seq.filter(|&s| s <= (1 << 53)) else {
            return (vec![text(&error_message("bad_request"))], false);
        };
        if matches!(op, Op::Next | Op::Prev | Op::Play) && msg.from.is_none() {
            return (vec![text(&error_message("bad_request"))], false);
        }
        let cmd = Command {
            op,
            from: msg.from,
            index: if op == Op::Goto { msg.index } else { None },
            video: if op == Op::Play { msg.video } else { None },
            seq,
        };
        if let Some(cmd) = hub.command(&secret, cmd) {
            drop(hub);
            (shared.sink)(EVENT_COMMAND, serde_json::to_value(&cmd).unwrap_or(Value::Null));
            return (vec![text(&json!({ "type": "received", "seq": seq }))], false);
        } else if let Some(state) = &hub.state {
            // Let this phone recover immediately after a stale or duplicate tap.
            let mut response = state_message(state);
            response["rejected"] = json!(seq);
            return (vec![text(&response)], false);
        }
        return (vec![], false);
    }

    match msg.kind.as_deref() {
        Some("ping") => (vec![text(&json!({ "type": "pong" }))], false),
        Some("pair") if session.is_none() => {
            if !may_pair {
                return (vec![text(&PairError::LinkExpired.to_message()), close(1008)], true);
            }
            let code = msg.code.unwrap_or_default();
            if code.len() != 4 || !code.bytes().all(|b| b.is_ascii_digit()) {
                return (vec![text(&error_message("bad_request"))], false);
            }
            match hub.pair(id, &code) {
                Ok(secret) => {
                    let mut out = vec![text(&json!({ "type": "paired", "secret": secret }))];
                    if let Some(state) = &hub.state {
                        out.push(text(&state_message(state)));
                    }
                    drop(hub);
                    shared.emit_status();
                    (out, false)
                }
                Err(PairError::Rotated) => {
                    // Too many wrong codes: replace the link and code, and drop every unpaired socket.
                    let others = hub.rotate();
                    for other in others.into_iter().filter(|&o| o != id) {
                        hub.send_to(other, text(&PairError::LinkExpired.to_message()));
                        hub.send_to(other, close(1008));
                    }
                    drop(hub);
                    shared.emit_status();
                    (vec![text(&PairError::Rotated.to_message()), close(1008)], true)
                }
                Err(e) => (vec![text(&e.to_message())], false),
            }
        }
        Some("hello") if session.is_none() => {
            let secret = msg.secret.unwrap_or_default();
            if !is_hex_token(&secret) {
                return (vec![text(&PairError::UnknownSession.to_message())], false);
            }
            match hub.resume(id, &secret) {
                Ok(previous) => {
                    if let Some(prev) = previous {
                        hub.send_to(prev, close(1000));
                    }
                    let mut out = vec![text(&json!({ "type": "paired", "secret": secret }))];
                    if let Some(state) = &hub.state {
                        out.push(text(&state_message(state)));
                    }
                    drop(hub);
                    shared.emit_status();
                    (out, false)
                }
                Err(e) => (vec![text(&e.to_message())], false),
            }
        }
        _ => (vec![text(&error_message("bad_request"))], false),
    }
}

async fn run_socket(shared: Arc<Shared>, mut socket: WebSocket, may_pair: bool) {
    let (tx, mut rx) = mpsc::channel::<Message>(OUTBOX);
    let Some(id) = shared.hub.lock().unwrap().register(tx) else {
        let _ = socket.send(text(&error_message("busy"))).await;
        let _ = socket.send(close(1013)).await;
        linger(&mut socket).await;
        return;
    };
    let mut shutdown = shared.shutdown.subscribe();
    let mut beat = tokio::time::interval(HEARTBEAT);
    beat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let opened = Instant::now();
    let mut last_in = Instant::now();

    'run: loop {
        tokio::select! {
            _ = shutdown.changed() => {
                let _ = socket.send(text(&json!({ "type": "bye" }))).await;
                let _ = socket.send(close(1001)).await;
                break;
            }
            out = rx.recv() => {
                let Some(message) = out else { break };
                let closing = matches!(message, Message::Close(_));
                if socket.send(message).await.is_err() || closing {
                    break;
                }
            }
            inbound = socket.recv() => {
                let Some(Ok(message)) = inbound else { break };
                last_in = Instant::now();
                match message {
                    Message::Text(raw) => {
                        let (replies, closing) = handle_text(&shared, id, may_pair, raw.as_str());
                        for reply in replies {
                            if socket.send(reply).await.is_err() {
                                break 'run;
                            }
                        }
                        if closing {
                            break;
                        }
                    }
                    Message::Binary(_) => {
                        let _ = socket.send(close(1003)).await;
                        break;
                    }
                    Message::Close(_) => break,
                    Message::Ping(_) | Message::Pong(_) => {}
                }
            }
            _ = beat.tick() => {
                let paired = shared.hub.lock().unwrap().conns.get(&id).is_some_and(|c| c.session.is_some());
                // The phone page opens a socket only once it has a code or a secret to send.
                if last_in.elapsed() > DEAD_AFTER || (!paired && opened.elapsed() > AUTH_TIMEOUT) {
                    break;
                }
                if socket.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
        }
    }

    linger(&mut socket).await;

    let was_paired = {
        let mut hub = shared.hub.lock().unwrap();
        let paired = hub.conns.get(&id).is_some_and(|c| c.session.is_some());
        hub.unregister(id);
        paired
    };
    if was_paired && !*shared.shutdown.borrow() {
        shared.emit_status();
    }
}

/// Finishes the close handshake: reads until the phone answers our close frame (or a short
/// timeout) before the socket is dropped. Dropping a socket with unread incoming data (a pong,
/// say) makes Windows reset the connection, which discards the frames we just sent.
async fn linger(socket: &mut WebSocket) {
    let _ = tokio::time::timeout(Duration::from_secs(1), async {
        while let Some(Ok(message)) = socket.recv().await {
            if matches!(message, Message::Close(_)) {
                break;
            }
        }
    })
    .await;
}

// ---------- Addresses and QR code ----------

/// Interface names that are usually VPNs, virtual machines or other non-LAN links.
fn is_virtual(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    const PREFIXES: [&str; 17] = [
        "utun", "tun", "tap", "ppp", "ipsec", "wg", "gif", "stf", "awdl", "llw", "bridge", "vmnet", "vboxnet",
        "docker", "br-", "veth", "zt",
    ];
    PREFIXES.iter().any(|p| n.starts_with(p))
        || ["vethernet", "virtual", "vpn", "tailscale", "zerotier", "hyper-v", "vmware", "virtualbox", "loopback"]
            .iter()
            .any(|w| n.contains(w))
}

/// Orders candidate LAN addresses, best first: private addresses on physical-looking
/// interfaces, then private addresses on other interfaces. Loopback, link-local and public
/// addresses are never advertised.
pub fn rank_addresses(interfaces: &[(String, Ipv4Addr)]) -> Vec<Ipv4Addr> {
    let mut ranked: Vec<(u8, Ipv4Addr)> = interfaces
        .iter()
        .filter(|(_, ip)| ip.is_private() && !ip.is_loopback() && !ip.is_link_local())
        .map(|(name, ip)| {
            let mut score = if is_virtual(name) { 10 } else { 0 };
            // Home and office Wi-Fi usually uses 192.168/16; phone hotspots use 172.20/16.
            let o = ip.octets();
            score += match o[0] {
                192 => 0,
                10 => 1,
                _ => 2,
            };
            (score, *ip)
        })
        .collect();
    ranked.sort_by_key(|(score, _)| *score);
    let mut seen = Vec::new();
    for (_, ip) in ranked {
        if !seen.contains(&ip) {
            seen.push(ip);
        }
    }
    seen
}

fn lan_addresses() -> Vec<Ipv4Addr> {
    let interfaces: Vec<(String, Ipv4Addr)> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.ip() {
            IpAddr::V4(v4) => Some((i.name, v4)),
            IpAddr::V6(_) => None,
        })
        .collect();
    rank_addresses(&interfaces)
}

/// Renders the URL as an SVG QR code (black on white, with a quiet zone).
pub fn qr_svg(url: &str) -> String {
    use qrcode::render::svg;
    match qrcode::QrCode::with_error_correction_level(url.as_bytes(), qrcode::EcLevel::M) {
        Ok(code) => code
            .render::<svg::Color>()
            .min_dimensions(200, 200)
            .quiet_zone(true)
            .dark_color(svg::Color("#000000"))
            .light_color(svg::Color("#ffffff"))
            .build(),
        Err(_) => String::new(),
    }
}

// ---------- Tauri commands ----------

#[derive(Serialize, Debug)]
pub struct RemoteError {
    pub code: &'static str,
    pub detail: String,
}

/// The remote server, if running. Managed by Tauri.
#[derive(Default)]
pub struct Remote(Mutex<Option<Server>>);

#[tauri::command]
pub async fn remote_start(app: tauri::AppHandle, remote: tauri::State<'_, Remote>) -> Result<RemoteInfo, RemoteError> {
    use tauri::Emitter;
    if let Some(server) = remote.0.lock().unwrap().as_ref() {
        return Ok(server.info());
    }
    let hosts = lan_addresses();
    if hosts.is_empty() {
        return Err(RemoteError { code: "no_network", detail: String::new() });
    }
    let emitter = app.clone();
    let sink: Sink = Arc::new(move |name: &str, payload: Value| {
        let _ = emitter.emit(name, payload);
    });
    let server = Server::start(IpAddr::V4(Ipv4Addr::UNSPECIFIED), PREFERRED_PORT, hosts, sink)
        .await
        .map_err(|e| RemoteError { code: "bind_failed", detail: e.to_string() })?;
    let mut slot = remote.0.lock().unwrap();
    if let Some(existing) = slot.as_ref() {
        // Started concurrently by another call; keep the first one.
        let info = existing.info();
        server.stop();
        return Ok(info);
    }
    let info = server.info();
    let _ = app.emit(EVENT_STATUS, server.status());
    *slot = Some(server);
    Ok(info)
}

#[tauri::command]
pub fn remote_stop(app: tauri::AppHandle, remote: tauri::State<'_, Remote>) {
    use tauri::Emitter;
    if let Some(server) = remote.0.lock().unwrap().take() {
        server.stop();
        let _ = app.emit(EVENT_STATUS, RemoteStatus::default());
    }
}

#[tauri::command]
pub fn remote_status(remote: tauri::State<'_, Remote>) -> RemoteStatus {
    remote.0.lock().unwrap().as_ref().map(Server::status).unwrap_or_default()
}

#[tauri::command]
pub fn remote_publish(state: PublishState, remote: tauri::State<'_, Remote>) {
    if let Some(server) = remote.0.lock().unwrap().as_ref() {
        server.publish(state);
    }
}

// ---------- Tests ----------

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::{SinkExt, StreamExt};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio_tungstenite::tungstenite::Message as WsMessage;

    fn cmd(op: Op, from: Option<u32>, seq: u64) -> Command {
        Command { op, from, index: None, video: None, seq }
    }

    fn hub_with_conns(n: u64) -> Hub {
        let mut hub = Hub::new();
        for _ in 0..n {
            let (tx, _rx) = mpsc::channel(1);
            hub.register(tx);
        }
        hub
    }

    fn state(step: u32, total: u32) -> PublishState {
        PublishState { title: "Deck".into(), step, total, page: step + 1, pages: total, ..Default::default() }
    }

    #[test]
    fn token_and_code_shapes() {
        let hub = Hub::new();
        assert!(is_hex_token(hub.token()));
        assert_eq!(hub.code().len(), 4);
        assert!(hub.code().bytes().all(|b| b.is_ascii_digit()));
        assert_ne!(Hub::new().token(), hub.token());
    }

    #[test]
    fn pairing_succeeds_with_the_right_code() {
        let mut hub = hub_with_conns(1);
        let code = hub.code().to_owned();
        let secret = hub.pair(1, &code).unwrap();
        assert!(is_hex_token(&secret));
        assert_eq!(hub.phones(), 1);
        assert_eq!(hub.conns[&1].session.as_deref(), Some(secret.as_str()));
    }

    #[test]
    fn wrong_codes_count_down_then_rotate() {
        let mut hub = hub_with_conns(2);
        let token = hub.token().to_owned();
        let code = hub.code().to_owned();
        let wrong = if code == "0000" { "1111" } else { "0000" };
        for left in (1..MAX_FAILURES).rev() {
            assert_eq!(hub.pair(1, wrong), Err(PairError::BadCode { left }));
        }
        assert_eq!(hub.pair(1, wrong), Err(PairError::Rotated));
        let unpaired = hub.rotate();
        assert_eq!(unpaired.len(), 2);
        assert_ne!(hub.token(), token);
        assert_eq!(hub.token_kind(&token), Some(TokenKind::Retired));
        assert_eq!(hub.token_kind(hub.token()), Some(TokenKind::Current));
        assert_eq!(hub.token_kind("0".repeat(32).as_str()), None);
        // The failure count starts over with the new code.
        let new_code = hub.code().to_owned();
        assert!(hub.pair(2, &new_code).is_ok());
    }

    #[test]
    fn paired_phone_resumes_with_its_secret() {
        let mut hub = hub_with_conns(2);
        let code = hub.code().to_owned();
        let secret = hub.pair(1, &code).unwrap();
        assert_eq!(hub.resume(2, &secret), Ok(Some(1)));
        assert_eq!(hub.phones(), 1);
        assert_eq!(hub.resume(2, &"a".repeat(32)), Err(PairError::UnknownSession));
    }

    #[test]
    fn at_most_three_phones() {
        let mut hub = hub_with_conns(4);
        let code = hub.code().to_owned();
        for id in 1..=3 {
            hub.pair(id, &code).unwrap();
        }
        assert_eq!(hub.pair(4, &code), Err(PairError::Full));
        // A seat frees up once a phone has been gone longer than the grace period.
        hub.unregister(1);
        for s in hub.sessions.values_mut().filter(|s| s.conn.is_none()) {
            s.last_seen = Instant::now() - SESSION_GRACE - Duration::from_secs(1);
        }
        assert!(hub.pair(4, &code).is_ok());
    }

    #[test]
    fn video_retry_is_bound_to_the_current_failure_and_never_changes_step() {
        let mut hub = hub_with_conns(1);
        let code = hub.code().to_owned();
        let secret = hub.pair(1, &code).unwrap();
        let play = |video, seq| Command { video: Some(video), ..cmd(Op::Play, Some(3), seq) };
        hub.publish(state(3, 8));
        assert!(hub.command(&secret, play(0, 1)).is_none());
        assert_eq!(hub.publish(PublishState { video: 7, ..state(3, 8) })["video"], 7);
        assert!(hub.command(&secret, play(6, 2)).is_none());
        assert!(hub.command(&secret, play(7, 3)).is_some());
        assert!(hub.command(&secret, play(7, 3)).is_none());
        assert_eq!(hub.step, Some(3));
        hub.publish(PublishState { video: 7, blank: Blank::Black, ..state(3, 8) });
        assert!(hub.command(&secret, play(7, 4)).is_none());
        hub.publish(PublishState { video: 7, ..state(4, 8) });
        assert!(hub.command(&secret, play(7, 5)).is_none());
    }

    #[test]
    fn next_from_a_stale_step_is_ignored() {
        let mut hub = hub_with_conns(1);
        let code = hub.code().to_owned();
        let secret = hub.pair(1, &code).unwrap();
        hub.publish(state(3, 10));
        assert!(hub.command(&secret, cmd(Op::Next, Some(3), 1)).is_some());
        // Sent again from the same step (e.g. retried after a reconnect): ignored.
        assert!(hub.command(&secret, cmd(Op::Next, Some(3), 2)).is_none());
        // A phone that already knows about step 4 may continue.
        assert!(hub.command(&secret, cmd(Op::Next, Some(4), 3)).is_some());
        hub.publish(state(5, 10));
        assert!(hub.command(&secret, cmd(Op::Prev, Some(4), 4)).is_none());
        assert!(hub.command(&secret, cmd(Op::Prev, Some(5), 5)).is_some());
        // Next/prev without from are rejected before reaching the hub; black has no step check.
        assert!(hub.command(&secret, cmd(Op::Black, Some(0), 6)).is_some());
    }

    #[test]
    fn blank_screen_makes_next_clear_the_blank_only() {
        let mut hub = hub_with_conns(1);
        let code = hub.code().to_owned();
        let secret = hub.pair(1, &code).unwrap();
        hub.publish(PublishState { blank: Blank::Black, ..state(2, 10) });
        assert!(hub.command(&secret, cmd(Op::Next, Some(2), 1)).is_some());
        assert_eq!(hub.step, Some(2));
        assert!(hub.command(&secret, cmd(Op::Next, Some(2), 2)).is_some());
        assert_eq!(hub.step, Some(3));
    }

    #[test]
    fn duplicate_sequence_numbers_are_dropped() {
        let mut hub = hub_with_conns(1);
        let code = hub.code().to_owned();
        let secret = hub.pair(1, &code).unwrap();
        assert!(hub.command(&secret, cmd(Op::Black, None, 7)).is_some());
        assert!(hub.command(&secret, cmd(Op::Black, None, 7)).is_none());
        assert!(hub.command(&secret, cmd(Op::Black, None, 8)).is_some());
        // Unknown sessions cannot send commands.
        assert!(hub.command(&"b".repeat(32), cmd(Op::Black, None, 9)).is_none());
    }

    #[test]
    fn goto_is_bounded_by_the_deck() {
        let mut hub = hub_with_conns(1);
        let code = hub.code().to_owned();
        let secret = hub.pair(1, &code).unwrap();
        hub.publish(state(0, 5));
        let goto = |index, seq| Command { op: Op::Goto, from: Some(0), index: Some(index), video: None, seq };
        assert!(hub.command(&secret, goto(5, 1)).is_none());
        assert!(hub.command(&secret, goto(4, 2)).is_some());
        assert_eq!(hub.step, Some(4));
    }

    #[test]
    fn published_state_preserves_timer_pause() {
        assert_eq!(state_message(&state(0, 2))["paused"], false);
        assert_eq!(state_message(&PublishState { paused: true, ..state(0, 2) })["paused"], true);
    }

    #[test]
    fn state_strings_are_truncated() {
        let long = "字".repeat(MAX_NOTE + 10);
        let msg = state_message(&PublishState { note: long, ..Default::default() });
        assert_eq!(msg["note"].as_str().unwrap().chars().count(), MAX_NOTE);
        assert_eq!(msg["blank"], "none");
    }

    #[test]
    fn only_local_peers_and_private_addresses() {
        assert!(is_local_peer("192.168.1.20".parse().unwrap()));
        assert!(is_local_peer("10.0.0.2".parse().unwrap()));
        assert!(is_local_peer("127.0.0.1".parse().unwrap()));
        assert!(is_local_peer("fe80::1".parse().unwrap()));
        assert!(!is_local_peer("8.8.8.8".parse().unwrap()));
        assert!(!is_local_peer("100.100.1.1".parse().unwrap()));
        assert!(!is_local_peer("2001:db8::1".parse().unwrap()));

        let ranked = rank_addresses(&[
            ("utun3".into(), "10.8.0.2".parse().unwrap()),
            ("lo0".into(), "127.0.0.1".parse().unwrap()),
            ("en5".into(), "169.254.3.3".parse().unwrap()),
            ("en1".into(), "8.8.4.4".parse().unwrap()),
            ("en0".into(), "192.168.1.20".parse().unwrap()),
            ("bridge100".into(), "192.168.64.1".parse().unwrap()),
        ]);
        assert_eq!(
            ranked,
            vec![
                "192.168.1.20".parse::<Ipv4Addr>().unwrap(),
                "192.168.64.1".parse().unwrap(),
                "10.8.0.2".parse().unwrap()
            ]
        );
    }

    #[test]
    fn origin_must_match_host() {
        let mut h = HeaderMap::new();
        assert!(same_origin(&h));
        h.insert(header::HOST, "192.168.1.2:47800".parse().unwrap());
        h.insert(header::ORIGIN, "http://192.168.1.2:47800".parse().unwrap());
        assert!(same_origin(&h));
        h.insert(header::ORIGIN, "http://evil.example".parse().unwrap());
        assert!(!same_origin(&h));
    }

    #[test]
    fn qr_code_is_svg() {
        let svg = qr_svg("http://192.168.1.2:47800/r/0123456789abcdef0123456789abcdef");
        assert!(svg.contains("<svg"));
    }

    #[test]
    fn alternative_addresses_share_the_session_but_have_their_own_qr() {
        let shared = Shared {
            hub: Mutex::new(Hub::new()),
            sink: Arc::new(|_, _| {}),
            shutdown: watch::channel(false).0,
            hosts: vec![Ipv4Addr::new(192, 168, 1, 2), Ipv4Addr::new(192, 168, 64, 2)],
            port: 47800,
        };
        let status = shared.status();
        let primary = status.url.unwrap();
        let other = primary.replace("192.168.1.2", "192.168.64.2");
        assert_eq!(status.alternatives, std::slice::from_ref(&other));
        assert_eq!(status.alternative_qrs[&other], qr_svg(&other));
        assert_ne!(status.alternative_qrs[&other], status.qr_svg.unwrap());
    }

    // ---------- End-to-end over 127.0.0.1 ----------

    type Events = Arc<Mutex<Vec<(String, Value)>>>;

    async fn start_test_server() -> (Server, Events) {
        let events: Events = Arc::default();
        let log = events.clone();
        let sink: Sink =
            Arc::new(move |name: &str, payload: Value| log.lock().unwrap().push((name.to_owned(), payload)));
        let server = Server::start(IpAddr::V4(Ipv4Addr::LOCALHOST), 0, vec![Ipv4Addr::LOCALHOST], sink).await.unwrap();
        (server, events)
    }

    type Client = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

    async fn connect(port: u16, token: &str) -> Client {
        let (ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{port}/ws/{token}")).await.unwrap();
        ws
    }

    async fn send(ws: &mut Client, v: Value) {
        ws.send(WsMessage::Text(v.to_string().into())).await.unwrap();
    }

    /// Next JSON message, skipping control frames. None if the socket closed.
    async fn recv(ws: &mut Client) -> Option<Value> {
        loop {
            let next = tokio::time::timeout(Duration::from_secs(5), ws.next()).await.expect("timed out")?;
            match next {
                Ok(WsMessage::Text(t)) => return Some(serde_json::from_str(t.as_str()).unwrap()),
                Ok(WsMessage::Close(_)) | Err(_) => return None,
                Ok(_) => {}
            }
        }
    }

    async fn http_get(port: u16, path: &str) -> String {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut out = String::new();
        stream.read_to_string(&mut out).await.unwrap();
        out
    }

    async fn wait_for_command(events: &Events) -> Option<Value> {
        for _ in 0..50 {
            if let Some((_, v)) = events.lock().unwrap().iter().find(|(n, _)| n == EVENT_COMMAND) {
                return Some(v.clone());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        None
    }

    #[tokio::test]
    async fn serves_the_page_only_for_the_token() {
        let (server, _) = start_test_server().await;
        let token = server.hub().token().to_owned();
        let ok = http_get(server.port(), &format!("/r/{token}")).await;
        assert!(ok.starts_with("HTTP/1.1 200"), "{ok}");
        assert!(ok.contains("content-security-policy"));
        let missing = http_get(server.port(), &format!("/r/{}", "0".repeat(32))).await;
        assert!(missing.starts_with("HTTP/1.1 404"));
        assert!(http_get(server.port(), "/").await.starts_with("HTTP/1.1 404"));
        assert!(tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{}/ws/{}", server.port(), "0".repeat(32)))
            .await
            .is_err());
        server.stop();
    }

    #[tokio::test]
    async fn paired_phone_can_start_only_the_waiting_video() {
        let (server, events) = start_test_server().await;
        let (token, code) = {
            let hub = server.hub();
            (hub.token().to_owned(), hub.code().to_owned())
        };
        server.publish(PublishState { video: 9, ..state(3, 8) });
        let mut phone = connect(server.port(), &token).await;
        let play = json!({ "op": "play", "video": 9, "from": 3, "seq": 1 });
        send(&mut phone, play.clone()).await;
        assert_eq!(recv(&mut phone).await.unwrap()["code"], "not_paired");
        send(&mut phone, json!({ "type": "pair", "code": code })).await;
        assert_eq!(recv(&mut phone).await.unwrap()["type"], "paired");
        assert_eq!(recv(&mut phone).await.unwrap()["video"], 9);
        send(&mut phone, play).await;
        assert_eq!(wait_for_command(&events).await.unwrap(), json!({ "op": "play", "from": 3, "video": 9 }));
        assert_eq!(recv(&mut phone).await.unwrap()["type"], "received");
        server.publish(state(3, 8));
        let current = recv(&mut phone).await.unwrap();
        assert_eq!(current["step"], 3);
        assert_eq!(current["video"], 0);
        server.stop();
    }

    #[tokio::test]
    async fn pairs_controls_and_resumes_over_websocket() {
        let (server, events) = start_test_server().await;
        let (port, token, code) = {
            let hub = server.hub();
            (server.port(), hub.token().to_owned(), hub.code().to_owned())
        };
        server.publish(state(3, 12));

        let mut phone = connect(port, &token).await;
        // Commands before pairing are refused.
        send(&mut phone, json!({ "op": "next", "from": 3, "seq": 1 })).await;
        assert_eq!(recv(&mut phone).await.unwrap()["code"], "not_paired");
        send(&mut phone, json!({ "type": "pair", "code": code })).await;
        let paired = recv(&mut phone).await.unwrap();
        assert_eq!(paired["type"], "paired");
        let secret = paired["secret"].as_str().unwrap().to_owned();
        let first = recv(&mut phone).await.unwrap();
        assert_eq!((first["type"].as_str(), first["step"].as_u64()), (Some("state"), Some(3)));

        send(&mut phone, json!({ "op": "next", "from": 3, "seq": 1 })).await;
        assert_eq!(recv(&mut phone).await.unwrap(), json!({ "type": "received", "seq": 1 }));
        let command = wait_for_command(&events).await.expect("command emitted");
        assert_eq!(command, json!({ "op": "next", "from": 3 }));

        // Heartbeats are answered; malformed commands are refused without effect.
        send(&mut phone, json!({ "type": "ping" })).await;
        assert_eq!(recv(&mut phone).await.unwrap()["type"], "pong");
        send(&mut phone, json!({ "op": "explode", "seq": 2 })).await;
        assert_eq!(recv(&mut phone).await.unwrap()["code"], "bad_request");

        // Published state reaches the phone.
        server.publish(state(4, 12));
        assert_eq!(recv(&mut phone).await.unwrap()["step"], 4);

        // Reconnect with the secret instead of the code; the old socket is closed.
        let mut again = connect(port, &token).await;
        send(&mut again, json!({ "type": "hello", "secret": secret })).await;
        assert_eq!(recv(&mut again).await.unwrap()["type"], "paired");
        assert_eq!(recv(&mut again).await.unwrap()["step"], 4);
        assert!(recv(&mut phone).await.is_none());
        assert_eq!(server.status().phones, 1);

        // A replayed command (same seq) after the reconnect is dropped.
        events.lock().unwrap().clear();
        send(&mut again, json!({ "op": "next", "from": 3, "seq": 1 })).await;
        send(&mut again, json!({ "op": "black", "from": 4, "seq": 1 })).await;
        // A stale command with a fresh sequence is corrected too.
        send(&mut again, json!({ "op": "next", "from": 3, "seq": 2 })).await;
        for seq in [1, 1, 2] {
            let correction = recv(&mut again).await.unwrap();
            assert_eq!(correction["rejected"], seq);
            assert_eq!(correction["step"], 4);
        }
        assert!(wait_for_command(&events).await.is_none());

        // Stopping revokes everything.
        server.stop();
        assert_eq!(recv(&mut again).await.unwrap()["type"], "bye");
    }

    #[tokio::test]
    async fn rotates_the_link_after_too_many_wrong_codes() {
        let (server, events) = start_test_server().await;
        let (port, token, code) = {
            let hub = server.hub();
            (server.port(), hub.token().to_owned(), hub.code().to_owned())
        };
        // A phone paired before the attack keeps working.
        let mut good = connect(port, &token).await;
        send(&mut good, json!({ "type": "pair", "code": code })).await;
        let secret = recv(&mut good).await.unwrap()["secret"].as_str().unwrap().to_owned();

        let wrong = if code == "0000" { "1111" } else { "0000" };
        let mut bad = connect(port, &token).await;
        for left in (1..MAX_FAILURES).rev() {
            send(&mut bad, json!({ "type": "pair", "code": wrong })).await;
            let reply = recv(&mut bad).await.unwrap();
            assert_eq!((reply["code"].as_str(), reply["left"].as_u64()), (Some("bad_code"), Some(left as u64)));
        }
        send(&mut bad, json!({ "type": "pair", "code": wrong })).await;
        assert_eq!(recv(&mut bad).await.unwrap()["code"], "link_expired");
        assert!(recv(&mut bad).await.is_none());

        let status = server.status();
        assert!(!status.url.as_deref().unwrap().contains(&token));
        assert_ne!(status.code.as_deref(), Some(code.as_str()));
        assert!(events.lock().unwrap().iter().any(|(n, _)| n == EVENT_STATUS));

        // The old link can no longer pair, even with the new code...
        let mut late = connect(port, &token).await;
        send(&mut late, json!({ "type": "pair", "code": status.code.unwrap() })).await;
        assert_eq!(recv(&mut late).await.unwrap()["code"], "link_expired");
        // ...but a paired phone may still reconnect through it.
        drop(good);
        let mut back = connect(port, &token).await;
        send(&mut back, json!({ "type": "hello", "secret": secret })).await;
        assert_eq!(recv(&mut back).await.unwrap()["type"], "paired");
        server.stop();
    }

    #[tokio::test]
    async fn refuses_a_fourth_phone_and_large_messages() {
        let (server, _) = start_test_server().await;
        let (port, token, code) = {
            let hub = server.hub();
            (server.port(), hub.token().to_owned(), hub.code().to_owned())
        };
        let mut phones = Vec::new();
        for _ in 0..MAX_SESSIONS {
            let mut p = connect(port, &token).await;
            send(&mut p, json!({ "type": "pair", "code": code })).await;
            assert_eq!(recv(&mut p).await.unwrap()["type"], "paired");
            phones.push(p);
        }
        let mut extra = connect(port, &token).await;
        send(&mut extra, json!({ "type": "pair", "code": code })).await;
        assert_eq!(recv(&mut extra).await.unwrap()["code"], "full");
        assert_eq!(server.status().phones, MAX_SESSIONS);

        // A message over 4 KiB closes the socket.
        let big = json!({ "type": "ping", "pad": "x".repeat(MAX_MESSAGE) });
        let _ = extra.send(WsMessage::Text(big.to_string().into())).await;
        assert!(recv(&mut extra).await.is_none());
        server.stop();
    }
}
