use serde_json::{Value, json};
use std::env;
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

const MAX_MESSAGE_BYTES: u32 = 1024 * 1024;

fn main() {
    let socket = ui_socket_path();
    let subscription_socket = socket.clone();
    thread::spawn(move || subscribe(&subscription_socket));

    let mut stdin = io::stdin().lock();
    while let Ok(body) = read_frame(&mut stdin) {
        let reply = match serde_json::from_slice::<Value>(&body) {
            Ok(message) => request(&socket, &message).unwrap_or_else(no_session),
            Err(_) => json!({ "type": "error", "error": "Invalid JSON from browser" }),
        };
        send(&reply);
    }
}

fn ui_socket_path() -> PathBuf {
    let non_empty = |key| env::var_os(key).filter(|v| !v.is_empty());
    non_empty("LATCH_UI_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(non_empty("TMPDIR").unwrap_or("/tmp".into())).join("latch-ui.sock"))
}

fn no_session() -> Value {
    json!({ "type": "no_session" })
}

fn request(socket: &Path, message: &Value) -> Option<Value> {
    let mut stream = (0..3u32).find_map(|attempt| {
        if attempt > 0 {
            thread::sleep(Duration::from_millis(500 << (attempt - 1)));
        }
        UnixStream::connect(socket).ok()
    })?;
    writeln!(stream, "{message}").ok()?;
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

fn subscribe(socket: &Path) {
    let mut failures = 0u32;
    loop {
        if let Ok(mut stream) = UnixStream::connect(socket) {
            failures = 0;
            if writeln!(stream, "{}", json!({ "type": "subscribe_state" })).is_ok() {
                for line in BufReader::new(stream).lines() {
                    let Ok(line) = line else { break };
                    send(&serde_json::from_str(&line).unwrap_or_else(|_| no_session()));
                }
            }
        }
        thread::sleep(Duration::from_secs(1 << failures.min(6)).min(Duration::from_secs(60)));
        failures += 1;
    }
}

fn read_frame(input: &mut impl Read) -> io::Result<Vec<u8>> {
    let mut prefix = [0u8; 4];
    input.read_exact(&mut prefix)?;
    let len = u32::from_le_bytes(prefix);
    if len == 0 || len > MAX_MESSAGE_BYTES {
        return Err(io::Error::new(ErrorKind::InvalidData, format!("Invalid native message length: {len}")));
    }
    let mut body = vec![0; len as usize];
    input.read_exact(&mut body)?;
    Ok(body)
}

fn write_frame(output: &mut impl Write, message: &Value) -> io::Result<()> {
    let body = message.to_string();
    let mut frame = (body.len() as u32).to_le_bytes().to_vec();
    frame.extend_from_slice(body.as_bytes());
    output.write_all(&frame)?;
    output.flush()
}

fn send(message: &Value) {
    let _ = write_frame(&mut io::stdout().lock(), message);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn framed(len: u32, body: &[u8]) -> Cursor<Vec<u8>> {
        let mut bytes = len.to_le_bytes().to_vec();
        bytes.extend_from_slice(body);
        Cursor::new(bytes)
    }

    #[test]
    fn reads_a_well_formed_frame() {
        let body = br#"{"type":"get_state"}"#;
        assert_eq!(read_frame(&mut framed(body.len() as u32, body)).unwrap(), body);
    }

    #[test]
    fn accepts_a_frame_at_the_cap() {
        let body = vec![b'a'; MAX_MESSAGE_BYTES as usize];
        assert_eq!(read_frame(&mut framed(MAX_MESSAGE_BYTES, &body)).unwrap().len(), body.len());
    }

    #[test]
    fn rejects_bad_lengths_before_allocating() {
        for len in [0, MAX_MESSAGE_BYTES + 1, u32::MAX] {
            let err = read_frame(&mut framed(len, b"")).unwrap_err();
            assert!(err.to_string().contains("Invalid native message length"), "{len}");
        }
    }

    #[test]
    fn rejects_input_that_ends_before_the_body() {
        assert_eq!(read_frame(&mut framed(10, b"abc")).unwrap_err().kind(), ErrorKind::UnexpectedEof);
    }

    #[test]
    fn writes_a_length_prefixed_frame() {
        let mut out = Vec::new();
        write_frame(&mut out, &no_session()).unwrap();
        assert_eq!(read_frame(&mut Cursor::new(out)).unwrap(), br#"{"type":"no_session"}"#);
    }
}
