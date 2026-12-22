use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::process::{ChildStdout, Command, Stdio};

fn write_frame(out: &mut impl Write, body: &str) {
    out.write_all(&(body.len() as u32).to_le_bytes()).unwrap();
    out.write_all(body.as_bytes()).unwrap();
    out.flush().unwrap();
}

fn read_frame(input: &mut ChildStdout) -> String {
    let mut prefix = [0u8; 4];
    input.read_exact(&mut prefix).unwrap();
    let mut body = vec![0; u32::from_le_bytes(prefix) as usize];
    input.read_exact(&mut body).unwrap();
    String::from_utf8(body).unwrap()
}

fn read_line(stream: &UnixStream) -> String {
    let mut line = String::new();
    BufReader::new(stream).read_line(&mut line).unwrap();
    line
}

#[test]
fn relays_requests_and_pushes_subscription_updates() {
    let dir = std::env::temp_dir().join(format!("latch-nm-relay-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let socket = dir.join("ui.sock");
    let _ = std::fs::remove_file(&socket);
    let app = UnixListener::bind(&socket).unwrap();

    let mut host = Command::new(env!("CARGO_BIN_EXE_latch-nm-host"))
        .env("LATCH_UI_SOCKET", &socket)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut browser_in = host.stdin.take().unwrap();
    let mut browser_out = host.stdout.take().unwrap();

    let (mut subscription, _) = app.accept().unwrap();
    assert_eq!(read_line(&subscription), "{\"type\":\"subscribe_state\"}\n");
    subscription.write_all(b"{\"type\":\"session_state\",\"payload\":null}\n").unwrap();
    assert_eq!(read_frame(&mut browser_out), r#"{"payload":null,"type":"session_state"}"#);

    write_frame(&mut browser_in, r#"{"type":"get_state"}"#);
    let (mut proxied, _) = app.accept().unwrap();
    assert_eq!(read_line(&proxied), "{\"type\":\"get_state\"}\n");
    proxied.write_all(b"{\"type\":\"no_session\"}\n").unwrap();
    assert_eq!(read_frame(&mut browser_out), r#"{"type":"no_session"}"#);

    write_frame(&mut browser_in, "not json");
    assert_eq!(read_frame(&mut browser_out), r#"{"error":"Invalid JSON from browser","type":"error"}"#);

    drop(browser_in);
    assert!(host.wait().unwrap().success());
    let _ = std::fs::remove_dir_all(&dir);
}
