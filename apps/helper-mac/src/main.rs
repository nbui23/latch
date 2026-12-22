use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt, chown, fchown};
use std::os::unix::net::{UnixListener, UnixStream};
use std::net::IpAddr;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const SOCKET_PATH: &str = "/var/run/latch.sock";
const HOSTS_PATH: &str = "/etc/hosts";
const STAFF_GID: u32 = 20;
const MAX_REQUEST_BYTES: usize = 512 * 1024;
const RECV_TIMEOUT: Duration = Duration::from_secs(5);
const REAPPLY_INTERVAL: Duration = Duration::from_secs(2);
const STATE_PATH: &str = "/var/db/latch-block";

const BLOCK_START: &str = "# Latch block start";
const BLOCK_END: &str = "# Latch block end";
const LOCK_KEY: &str = "locked-until=";
const PREFIXES: [&str; 4] = ["www", "m", "mobile", "old"];
const MAX_DOMAIN_LEN: usize = 253;
const MAX_DOMAINS: usize = 5000;
const MAX_SESSION_ID_LEN: usize = 128;
const RESERVED: [&str; 3] = ["localhost", "ip6-localhost", "ip6-loopback"];

fn main() -> io::Result<()> {
    let _ = fs::remove_file(SOCKET_PATH);
    let listener = UnixListener::bind(SOCKET_PATH)?;
    chown(SOCKET_PATH, Some(0), Some(STAFF_GID))?;
    fs::set_permissions(SOCKET_PATH, fs::Permissions::from_mode(0o660))?;
    eprintln!("Latch helper listening on {SOCKET_PATH}");

    let hosts = Path::new(HOSTS_PATH);
    let seed = fs::read_to_string(STATE_PATH).ok().or_else(|| fs::read_to_string(hosts).ok().and_then(|c| extract_block(&c)));
    let last = Arc::new(Mutex::new(seed));
    let watcher = Arc::clone(&last);
    thread::spawn(move || {
        loop {
            thread::sleep(REAPPLY_INTERVAL);
            reapply(Path::new(HOSTS_PATH), &watcher);
        }
    });

    for stream in listener.incoming().flatten() {
        handle_client(stream, hosts, &last, MAX_REQUEST_BYTES, RECV_TIMEOUT);
    }
    Ok(())
}

fn handle_client(mut stream: UnixStream, hosts: &Path, last: &Mutex<Option<String>>, max_bytes: usize, timeout: Duration) {
    let _ = stream.set_read_timeout(Some(timeout));
    let result = match read_request(&mut stream, max_bytes) {
        Request::Closed => return,
        Request::Line(line) => dispatch(&line, hosts, last),
        Request::Oversized => Err(format!("Request exceeds {max_bytes} bytes")),
        Request::TimedOut => Err("Request receive timed out".into()),
    };
    let response = match result {
        Ok(Reply::Done) => json!({ "ok": true }),
        Ok(Reply::Pong) => json!({ "pong": true }),
        Err(error) => json!({ "ok": false, "error": error }),
    };
    let _ = writeln!(stream, "{response}");
}

#[derive(Debug, PartialEq)]
enum Request {
    Line(Vec<u8>),
    Closed,
    Oversized,
    TimedOut,
}

fn read_request(stream: &mut impl Read, max_bytes: usize) -> Request {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() + n > max_bytes {
                    return Request::Oversized;
                }
                buf.extend_from_slice(&chunk[..n]);
                if let Some(newline) = buf.iter().position(|&b| b == b'\n') {
                    buf.truncate(newline);
                    break;
                }
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => return Request::TimedOut,
            Err(_) => break,
        }
    }
    if buf.is_empty() { Request::Closed } else { Request::Line(buf) }
}

#[derive(Debug, PartialEq)]
enum Reply {
    Done,
    Pong,
}

#[derive(Deserialize)]
struct Envelope {
    cmd: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteBlock {
    domains: Vec<String>,
    session_id: String,
    locked_until: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveBlock {
    session_id: String,
}

fn dispatch(line: &[u8], hosts: &Path, last: &Mutex<Option<String>>) -> Result<Reply, String> {
    let Ok(Envelope { cmd }) = serde_json::from_slice(line) else {
        return Err("Invalid JSON".into());
    };
    match cmd.as_str() {
        "ping" => Ok(Reply::Pong),
        "write_block" => {
            let cmd: WriteBlock = serde_json::from_slice(line).map_err(|_| "Invalid write_block payload")?;
            check_session_id(&cmd.session_id)?;
            let domains = normalize_domains(&cmd.domains)?;
            let mut last = guard(last);
            let existing = active_lock(hosts)?;
            let mut block = render_block(&domains, existing.max(cmd.locked_until));
            if existing.is_some()
                && let Some(old) = fs::read_to_string(hosts).ok().and_then(|c| extract_block(&c))
            {
                block = merge_blocks(&old, &block);
            }
            apply(hosts, Some(&block))?;
            *last = Some(block);
            Ok(Reply::Done)
        }
        "remove_block" => {
            let cmd: RemoveBlock = serde_json::from_slice(line).map_err(|_| "Invalid remove_block payload")?;
            check_session_id(&cmd.session_id)?;
            let mut last = guard(last);
            if let Some(until) = active_lock(hosts)? {
                return Err(format!("Session is locked until {until}"));
            }
            apply(hosts, None)?;
            *last = None;
            Ok(Reply::Done)
        }
        other => Err(format!("Unknown command: {other}")),
    }
}

fn guard(last: &Mutex<Option<String>>) -> MutexGuard<'_, Option<String>> {
    last.lock().unwrap_or_else(|e| e.into_inner())
}

fn active_lock(hosts: &Path) -> Result<Option<u64>, String> {
    let content = fs::read_to_string(hosts).map_err(|e| e.to_string())?;
    Ok(lock_of(&content).filter(|&until| until > now_ms()))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn lock_of(content: &str) -> Option<u64> {
    content.lines().find_map(|line| line.trim().strip_prefix(BLOCK_START)?.trim().strip_prefix(LOCK_KEY)?.parse().ok())
}

fn extract_block(content: &str) -> Option<String> {
    let start = content.find(BLOCK_START)?;
    let end = start + content[start..].find(BLOCK_END)? + BLOCK_END.len();
    Some(format!("{}\n", &content[start..end]))
}

fn render_block(domains: &[String], locked_until: Option<u64>) -> String {
    let mut block = match locked_until {
        Some(until) => format!("{BLOCK_START} {LOCK_KEY}{until}\n"),
        None => format!("{BLOCK_START}\n"),
    };
    for domain in domains {
        let prefixed = PREFIXES.iter().filter(|p| !domain.starts_with(&format!("{p}."))).map(|p| format!("{p}.{domain}"));
        for name in std::iter::once(domain.clone()).chain(prefixed) {
            block += &format!("127.0.0.1 {name}\n::1 {name}\n");
        }
    }
    block + BLOCK_END + "\n"
}

fn merge_blocks(old: &str, new: &str) -> String {
    let entries = |b: &str| b.lines().filter(|l| !l.starts_with(BLOCK_START) && *l != BLOCK_END).map(str::to_owned).collect::<Vec<_>>();
    let mut lines = entries(old);
    let mut seen: HashSet<String> = lines.iter().cloned().collect();
    lines.extend(entries(new).into_iter().filter(|l| seen.insert(l.clone())));
    let header = new.lines().next().unwrap_or(BLOCK_START);
    format!("{header}\n{}{BLOCK_END}\n", lines.iter().map(|l| format!("{l}\n")).collect::<String>())
}

fn apply(hosts: &Path, block: Option<&str>) -> Result<(), String> {
    rewrite_hosts(hosts, block).map_err(|e| e.to_string())?;
    if hosts == Path::new(HOSTS_PATH) {
        let _ = match block {
            Some(block) => fs::write(STATE_PATH, block),
            None => fs::remove_file(STATE_PATH),
        };
        let _ = Command::new("/usr/bin/dscacheutil").arg("-flushcache").status();
        let _ = Command::new("/usr/bin/killall").args(["-HUP", "mDNSResponder"]).status();
    }
    Ok(())
}

fn reapply(hosts: &Path, last: &Mutex<Option<String>>) {
    let mut last = guard(last);
    if last.as_deref().and_then(lock_of).is_some_and(|until| until <= now_ms()) {
        if apply(hosts, None).is_ok() {
            *last = None;
        }
        return;
    }
    if let Some(block) = last.as_deref()
        && !fs::read_to_string(hosts).is_ok_and(|c| c.contains(block))
    {
        let _ = apply(hosts, Some(block));
    }
}

fn check_session_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty() && id.len() <= MAX_SESSION_ID_LEN && id.bytes().all(|b| b.is_ascii_graphic());
    if ok { Ok(()) } else { Err("Invalid sessionId".into()) }
}

fn normalize_domains(domains: &[String]) -> Result<Vec<String>, String> {
    if domains.len() > MAX_DOMAINS {
        return Err(format!("Too many domains (max {MAX_DOMAINS})"));
    }
    domains.iter().map(|d| normalize_domain(d)).collect()
}

fn normalize_domain(input: &str) -> Result<String, String> {
    let domain = input.trim().to_ascii_lowercase();
    if domain.is_empty() {
        return Err("Domain cannot be empty".into());
    }
    if domain.len() > MAX_DOMAIN_LEN {
        return Err(format!("Domain exceeds {MAX_DOMAIN_LEN} characters"));
    }
    if domain.parse::<IpAddr>().is_ok() || RESERVED.contains(&domain.as_str()) {
        return Err("This address cannot be blocked".into());
    }
    let alnum = |b: &u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    let bytes = domain.as_bytes();
    let well_formed = alnum(&bytes[0])
        && alnum(&bytes[bytes.len() - 1])
        && bytes.iter().all(|b| alnum(b) || *b == b'.' || *b == b'-');
    if !well_formed {
        return Err("Invalid domain format".into());
    }
    if !domain.contains('.') {
        return Err("Domain must include a TLD".into());
    }
    Ok(domain)
}

fn rewrite_hosts(path: &Path, block: Option<&str>) -> io::Result<()> {
    let mut content = strip_block(&fs::read_to_string(path)?);
    if !content.ends_with('\n') {
        content.push('\n');
    }
    if let Some(block) = block {
        content += "\n";
        content += block;
    }
    replace_atomically(path, &content)
}

fn strip_block(content: &str) -> String {
    let mut in_block = false;
    let mut lines: Vec<&str> = content
        .split('\n')
        .filter(|line| match line.trim() {
            t if t.starts_with(BLOCK_START) => {
                in_block = true;
                false
            }
            BLOCK_END => {
                in_block = false;
                false
            }
            _ => !in_block,
        })
        .collect();
    while lines.len() >= 2 && lines[lines.len() - 1].is_empty() && lines[lines.len() - 2].is_empty() {
        lines.pop();
    }
    lines.join("\n")
}

fn replace_atomically(path: &Path, content: &str) -> io::Result<()> {
    let original = fs::metadata(path)?;
    let mut temp_name = path.file_name().unwrap_or_default().to_os_string();
    temp_name.push(".latch.tmp");
    let temp = path.with_file_name(temp_name);

    let mut file = File::create(&temp)?;
    file.write_all(content.as_bytes())?;
    file.set_permissions(original.permissions())?;
    fchown(&file, Some(original.uid()), Some(original.gid()))?;
    file.sync_all()?;
    fs::rename(&temp, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use std::io::{BufRead, BufReader};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const SESSION: &str = "550e8400-e29b-41d4-a716-446655440000";
    const FUTURE: u64 = 32_503_680_000_000;

    fn temp_hosts(content: &str, mode: u32) -> PathBuf {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!("latch-helper-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        fs::create_dir_all(&dir).unwrap();
        let hosts = dir.join("hosts");
        fs::write(&hosts, content).unwrap();
        fs::set_permissions(&hosts, fs::Permissions::from_mode(mode)).unwrap();
        hosts
    }

    fn owner_and_mode(path: &Path) -> (u32, u32, u32) {
        let m = fs::metadata(path).unwrap();
        (m.uid(), m.gid(), m.mode())
    }

    #[test]
    fn domain_validation() {
        for (input, expected) in [
            ("reddit.com", Some("reddit.com")),
            ("Reddit.COM", Some("reddit.com")),
            ("  reddit.com  ", Some("reddit.com")),
            ("news.ycombinator.com", Some("news.ycombinator.com")),
            ("example.co.uk", Some("example.co.uk")),
            ("my-site.com", Some("my-site.com")),
            ("10.example.com", Some("10.example.com")),
            ("192.168.example.com", Some("192.168.example.com")),
        ] {
            assert_eq!(normalize_domain(input).ok().as_deref(), expected, "{input:?}");
        }
        let long = format!("{}.com", "a".repeat(254));
        for input in [
            "reddit.com\n0.0.0.0 bank.com",
            "reddit.com\r\nbank.com",
            "reddit.com\t127.0.0.1",
            "reddit.com bank.com",
            "reddit.com\0",
            "example.com:8080",
            "https://example.com",
            "example.com/malicious",
            "user@example.com",
            "example.com\\x",
            "localhost",
            "127.0.0.1",
            "0.0.0.0",
            "::1",
            "10.0.0.1",
            "192.168.1.1",
            "172.16.0.1",
            "172.31.255.1",
            "172.32.0.1",
            "127.0.0.2",
            "169.254.1.1",
            "::",
            "",
            "   ",
            "reddit",
            "*.reddit.com",
            "red_dit.com",
            "-example.com",
            "example.com-",
            "bücher.de",
            &long,
        ] {
            assert!(normalize_domain(input).is_err(), "{input:?} should be rejected");
        }
    }

    #[test]
    fn session_id_validation() {
        assert!(check_session_id(SESSION).is_ok());
        for id in ["", "abc\ndef", "abc\0def", "abc def", &"a".repeat(129)] {
            assert!(check_session_id(id).is_err(), "{id:?}");
        }
    }

    #[test]
    fn batch_validation() {
        assert_eq!(normalize_domains(&["Reddit.COM".into(), "twitter.com".into()]), Ok(vec!["reddit.com".into(), "twitter.com".into()]));
        assert!(normalize_domains(&["reddit.com".into(), "127.0.0.1".into()]).is_err());
        assert!(normalize_domains(&vec!["example.com".into(); MAX_DOMAINS + 1]).is_err());
    }

    #[test]
    fn write_block_emits_prefixes_and_ipv6_and_preserves_owner_and_mode() {
        let hosts = temp_hosts("127.0.0.1 localhost\n", 0o640);
        let before = owner_and_mode(&hosts);
        rewrite_hosts(&hosts, Some(&render_block(&["youtube.com".into(), "m.x.com".into()], None))).unwrap();
        let names = ["youtube.com", "www.youtube.com", "m.youtube.com", "mobile.youtube.com", "old.youtube.com", "m.x.com", "www.m.x.com", "mobile.m.x.com", "old.m.x.com"];
        let entries: String = names.iter().map(|n| format!("127.0.0.1 {n}\n::1 {n}\n")).collect();
        assert_eq!(fs::read_to_string(&hosts).unwrap(), format!("127.0.0.1 localhost\n\n{BLOCK_START}\n{entries}{BLOCK_END}\n"));
        assert_eq!(owner_and_mode(&hosts), before);
    }

    #[test]
    fn rewriting_replaces_the_previous_block() {
        let hosts = temp_hosts("127.0.0.1 localhost\n", 0o644);
        rewrite_hosts(&hosts, Some(&render_block(&["a.com".into()], Some(FUTURE)))).unwrap();
        rewrite_hosts(&hosts, Some(&render_block(&["b.com".into()], None))).unwrap();
        let content = fs::read_to_string(&hosts).unwrap();
        assert!(!content.contains("a.com") && content.contains("b.com"));
        assert_eq!(content.matches(BLOCK_START).count(), 1);
    }

    #[test]
    fn remove_block_restores_original_and_preserves_owner_and_mode() {
        let hosts = temp_hosts(&format!("127.0.0.1 localhost\n\n{BLOCK_START}\n127.0.0.1 youtube.com\n127.0.0.1 www.youtube.com\n{BLOCK_END}"), 0o600);
        let before = owner_and_mode(&hosts);
        rewrite_hosts(&hosts, None).unwrap();
        assert_eq!(fs::read_to_string(&hosts).unwrap(), "127.0.0.1 localhost\n");
        assert_eq!(owner_and_mode(&hosts), before);
    }

    #[test]
    fn marker_with_lock_suffix_is_stripped() {
        let hosts = temp_hosts(&format!("127.0.0.1 localhost\n\n{BLOCK_START} {LOCK_KEY}{FUTURE}\n127.0.0.1 youtube.com\n{BLOCK_END}\n"), 0o644);
        rewrite_hosts(&hosts, None).unwrap();
        assert_eq!(fs::read_to_string(&hosts).unwrap(), "127.0.0.1 localhost\n");
    }

    fn write(domain: &str, locked_until: Option<u64>) -> String {
        let lock = locked_until.map(|t| format!(r#","lockedUntil":{t}"#)).unwrap_or_default();
        format!(r#"{{"cmd":"write_block","domains":["{domain}"],"sessionId":"{SESSION}"{lock}}}"#)
    }

    const REMOVE: &str = r#"{"cmd":"remove_block","sessionId":"sid"}"#;

    #[test]
    fn strict_lock_refuses_remove_until_expiry_and_is_never_shortened() {
        let hosts = temp_hosts("127.0.0.1 localhost\n", 0o644);
        let last = Mutex::new(None);
        let run = |line: &str| dispatch(line.as_bytes(), &hosts, &last);

        assert_eq!(run(&write("a.com", Some(FUTURE))), Ok(Reply::Done));
        assert_eq!(run(REMOVE), Err(format!("Session is locked until {FUTURE}")));
        assert!(fs::read_to_string(&hosts).unwrap().contains("127.0.0.1 a.com"));

        assert_eq!(run(&write("b.com", Some(FUTURE - 1))), Ok(Reply::Done));
        assert_eq!(run(r#"{"cmd":"write_block","domains":[],"sessionId":"sid"}"#), Ok(Reply::Done));
        assert_eq!(run(&write("c.com", None)), Ok(Reply::Done));
        let content = fs::read_to_string(&hosts).unwrap();
        assert!(content.contains(&format!("{BLOCK_START} {LOCK_KEY}{FUTURE}\n127.0.0.1 a.com")));
        assert!(content.contains("127.0.0.1 b.com") && content.contains("::1 c.com"));
        assert_eq!(content.matches("127.0.0.1 a.com\n").count(), 1);
        assert_eq!(run(REMOVE), Err(format!("Session is locked until {FUTURE}")));

        assert_eq!(run(&write("d.com", Some(FUTURE + 1))), Ok(Reply::Done));
        assert_eq!(lock_of(&fs::read_to_string(&hosts).unwrap()), Some(FUTURE + 1));
    }

    #[test]
    fn expired_lock_allows_remove_and_is_not_carried_forward() {
        let hosts = temp_hosts("127.0.0.1 localhost\n", 0o644);
        let last = Mutex::new(None);
        let run = |line: &str| dispatch(line.as_bytes(), &hosts, &last);

        assert_eq!(run(&write("a.com", Some(1))), Ok(Reply::Done));
        assert_eq!(run(&write("b.com", None)), Ok(Reply::Done));
        assert_eq!(lock_of(&fs::read_to_string(&hosts).unwrap()), None);
        assert_eq!(run(&write("c.com", Some(1))), Ok(Reply::Done));
        assert_eq!(run(REMOVE), Ok(Reply::Done));
        assert_eq!(fs::read_to_string(&hosts).unwrap(), "127.0.0.1 localhost\n");
    }

    #[test]
    fn reapply_restores_a_tampered_block_until_removed() {
        let hosts = temp_hosts("127.0.0.1 localhost\n", 0o644);
        let last = Mutex::new(None);
        dispatch(write("a.com", None).as_bytes(), &hosts, &last).unwrap();
        let blocked = fs::read_to_string(&hosts).unwrap();

        fs::write(&hosts, blocked.replace("127.0.0.1 a.com\n", "")).unwrap();
        reapply(&hosts, &last);
        assert_eq!(fs::read_to_string(&hosts).unwrap(), blocked);

        fs::write(&hosts, "127.0.0.1 localhost\n").unwrap();
        reapply(&hosts, &last);
        assert_eq!(fs::read_to_string(&hosts).unwrap(), blocked);
        assert_eq!(extract_block(&blocked), last.lock().unwrap().clone());

        dispatch(REMOVE.as_bytes(), &hosts, &last).unwrap();
        reapply(&hosts, &last);
        assert_eq!(fs::read_to_string(&hosts).unwrap(), "127.0.0.1 localhost\n");
    }

    #[test]
    fn reapply_removes_a_block_whose_lock_expired() {
        let hosts = temp_hosts("127.0.0.1 localhost\n", 0o644);
        let last = Mutex::new(None);

        dispatch(write("a.com", Some(FUTURE)).as_bytes(), &hosts, &last).unwrap();
        reapply(&hosts, &last);
        assert!(fs::read_to_string(&hosts).unwrap().contains("127.0.0.1 a.com"));

        let expired = render_block(&["a.com".into()], Some(1));
        rewrite_hosts(&hosts, Some(&expired)).unwrap();
        *guard(&last) = Some(expired);
        reapply(&hosts, &last);
        assert_eq!(fs::read_to_string(&hosts).unwrap(), "127.0.0.1 localhost\n");
        assert_eq!(*guard(&last), None);
    }

    #[test]
    fn dispatch_contract() {
        let hosts = temp_hosts("127.0.0.1 localhost\n", 0o644);
        let last = Mutex::new(None);
        let run = |line: &str| dispatch(line.as_bytes(), &hosts, &last);

        assert_eq!(run(r#"{"cmd":"ping"}"#), Ok(Reply::Pong));
        assert_eq!(run("not json"), Err("Invalid JSON".into()));
        assert_eq!(run(r#"{"cmd":"rm -rf"}"#), Err("Unknown command: rm -rf".into()));
        assert_eq!(run(r#"{"cmd":"write_block","domains":["a.com"]}"#), Err("Invalid write_block payload".into()));
        assert_eq!(run(r#"{"cmd":"write_block","domains":["a.com"],"sessionId":"abc\ndef"}"#), Err("Invalid sessionId".into()));
        assert!(run(r#"{"cmd":"write_block","domains":["reddit.com\n0.0.0.0 bank.com"],"sessionId":"sid"}"#).is_err());
        assert!(!fs::read_to_string(&hosts).unwrap().contains("bank.com"));

        assert_eq!(run(&format!(r#"{{"cmd":"write_block","domains":["reddit.com"],"sessionId":"{SESSION}"}}"#)), Ok(Reply::Done));
        assert!(fs::read_to_string(&hosts).unwrap().contains("127.0.0.1 reddit.com"));
        assert_eq!(run(&format!(r#"{{"cmd":"remove_block","sessionId":"{SESSION}"}}"#)), Ok(Reply::Done));
        assert!(!fs::read_to_string(&hosts).unwrap().contains("# Latch block"));
    }

    #[test]
    fn read_request_outcomes() {
        let (mut a, mut b) = UnixStream::pair().unwrap();
        b.write_all(b"{\"cmd\":\"ping\"}\n").unwrap();
        assert_eq!(read_request(&mut a, 1024), Request::Line(b"{\"cmd\":\"ping\"}".to_vec()));

        let (mut a, mut b) = UnixStream::pair().unwrap();
        b.write_all(&[b'x'; 5000]).unwrap();
        drop(b);
        assert_eq!(read_request(&mut a, 1024), Request::Oversized);

        let (mut a, _b) = UnixStream::pair().unwrap();
        a.set_read_timeout(Some(Duration::from_millis(100))).unwrap();
        assert_eq!(read_request(&mut a, 1024), Request::TimedOut);
    }

    fn exchange(request: &[u8], max_bytes: usize, timeout: Duration) -> String {
        let hosts = temp_hosts("127.0.0.1 localhost\n", 0o644);
        let (server, mut client) = UnixStream::pair().unwrap();
        let worker = thread::spawn(move || handle_client(server, &hosts, &Mutex::new(None), max_bytes, timeout));
        client.write_all(request).unwrap();
        let mut line = String::new();
        BufReader::new(&client).read_line(&mut line).unwrap();
        worker.join().unwrap();
        line
    }

    fn error_of(line: &str) -> String {
        let v: Value = serde_json::from_str(line).unwrap();
        assert_eq!(v["ok"], false);
        v["error"].as_str().unwrap().to_string()
    }

    #[test]
    fn handle_client_over_socket() {
        let second = Duration::from_secs(1);
        assert_eq!(exchange(b"{\"cmd\":\"ping\"}\n", 1024, second), "{\"pong\":true}\n");
        assert_eq!(error_of(&exchange(b"not-json\n", 1024, second)), "Invalid JSON");
        assert_eq!(error_of(&exchange(&[b'x'; 64], 32, second)), "Request exceeds 32 bytes");
        assert_eq!(error_of(&exchange(b"{\"cmd\":\"ping\"", 1024, Duration::from_millis(100))), "Request receive timed out");
    }
}
