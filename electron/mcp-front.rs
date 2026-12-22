// Stands in for delegate-mcp.js until an agent uses one of its tools: most agents never do, or rarely, and each one's
// server is a whole Node process. Build: npm run build:win-helper
//   mcp-front <replies file> <program> <args…>      (chat-sdk.js delegateMcp)
// It answers the handshake (initialize, ping, tools/list) from the replies file (delegate-mcp.js frontReplies). Anything
// else starts the real server, which then gets every line until it says it is idle ("\0idle <lines received>").
#![cfg_attr(windows, windows_subsystem = "windows")] // no conhost.exe next to it; piped stdio still works

use std::io::{self, BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};

struct Server {
    stdin: ChildStdin,
    sent: u64,
    output: JoinHandle<()>,
}
type Shared = Arc<Mutex<Option<Server>>>;

// Index just past the JSON value starting at `i`. None: cut short.
fn value_end(s: &[u8], mut i: usize) -> Option<usize> {
    let mut depth = 0;
    loop {
        match *s.get(i)? {
            b'"' => {
                i += 1;
                while *s.get(i)? != b'"' {
                    i += if s[i] == b'\\' { 2 } else { 1 };
                }
                i += 1;
            }
            b'{' | b'[' => { depth += 1; i += 1; }
            b'}' | b']' => { depth -= 1; i += 1; }
            _ if depth > 0 => i += 1,
            _ => while !matches!(*s.get(i)?, b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n') { i += 1 },
        }
        if depth <= 0 {
            return Some(i);
        }
    }
}

// The raw JSON of one member of an object. None: no such member, or not an object.
fn field<'a>(json: &'a str, key: &str) -> Option<&'a str> {
    let s = json.as_bytes();
    let skip = |mut i: usize| { while s.get(i).is_some_and(u8::is_ascii_whitespace) { i += 1 } i };
    let mut i = skip(0);
    if *s.get(i)? != b'{' {
        return None;
    }
    loop {
        i = skip(i + 1);
        if *s.get(i)? != b'"' {
            return None;
        }
        let name = i..value_end(s, i)?;
        i = skip(name.end);
        if *s.get(i)? != b':' {
            return None;
        }
        let value = skip(i + 1);
        i = value_end(s, value)?;
        if &json[name.start + 1..name.end - 1] == key {
            return Some(&json[value..i]);
        }
        i = skip(i);
        if *s.get(i)? != b',' {
            return None;
        }
    }
}

// As delegate-mcp.js currentAccess: the chat's pick can change while the agent runs.
fn read_only() -> bool {
    let known = |a: &String| ["full", "read-only", "edits"].contains(&a.as_str());
    let var = |name| std::env::var(name).unwrap_or_default();
    let file = std::fs::read_to_string(var("TERMINALVIBE_DELEGATE_ACCESS_FILE")).map(|a| a.trim().to_string());
    let access = file.ok().filter(known).or_else(|| Some(var("TERMINALVIBE_DELEGATE_ACCESS")).filter(known));
    access.is_none_or(|a| a == "read-only")
}

fn handshake(line: &str, replies: &[String]) -> Option<String> {
    let id = field(line, "id")?;
    let result = match field(line, "method")? {
        "\"ping\"" => "{}".into(),
        "\"tools/list\"" => replies[if read_only() { 2 } else { 1 }].clone(),
        "\"initialize\"" => match field(line, "params").and_then(|p| field(p, "protocolVersion")).filter(|v| v.len() > 2 && v.starts_with('"')) {
            Some(version) => format!("{{\"protocolVersion\":{version},{}", replies[0].split_once(',')?.1), // its first member
            None => replies[0].clone(),
        },
        _ => return None,
    };
    Some(format!("{{\"jsonrpc\":\"2.0\",\"id\":{id},\"result\":{result}}}\n"))
}

fn write_out(bytes: &[u8]) {
    let mut out = io::stdout().lock(); // whole lines under one lock
    let _ = out.write_all(bytes).and_then(|_| out.flush()); // the agent is gone: stdin closes next
}

// Copies the server's lines to the agent. A server that dies on its own takes the front with it, as if it were the server.
fn pump(mut child: Child, shared: Shared) {
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut line = Vec::new();
    let mut retired = false;
    while out.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
        if let Some(received) = line.strip_prefix(b"\0idle ") {
            let received: Option<u64> = std::str::from_utf8(received).ok().and_then(|n| n.trim().parse().ok());
            let mut server = shared.lock().unwrap();
            // A line it hasn't read yet is on its way: it isn't idle after all.
            if !retired && server.as_ref().is_some_and(|s| Some(s.sent) == received) {
                *server = None; // closes its stdin: it quits
                retired = true;
            }
        } else {
            write_out(&line);
        }
        line.clear();
    }
    let code = child.wait().ok().and_then(|s| s.code()).unwrap_or(1);
    if !retired && shared.lock().unwrap().is_some() {
        std::process::exit(code);
    }
}

fn start(command: &[String], shared: &Shared) -> io::Result<Server> {
    let mut child = Command::new(&command[0]).args(&command[1..]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    let stdin = child.stdin.take().unwrap();
    let shared = shared.clone();
    Ok(Server { stdin, sent: 0, output: thread::spawn(move || pump(child, shared)) })
}

fn main() -> io::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 2 {
        return Err(io::Error::other("usage: mcp-front <replies file> <program> <args>"));
    }
    // Unreadable: no handshake of its own, the real server answers everything.
    let replies: Vec<String> = std::fs::read_to_string(&args[0]).unwrap_or_default().lines().map(String::from).collect();
    let shared: Shared = Arc::new(Mutex::new(None));
    let mut stdin = io::stdin().lock();
    let mut line = Vec::new();
    while stdin.read_until(b'\n', &mut line)? > 0 {
        let text = String::from_utf8_lossy(&line).trim().to_string();
        line.clear();
        if text.is_empty() {
            continue;
        }
        let mut server = shared.lock().unwrap();
        if server.is_none() {
            if field(&text, "id").is_none() {
                continue; // a notification: nothing is running that it could concern
            }
            if let Some(reply) = (replies.len() == 3).then(|| handshake(&text, &replies)).flatten() {
                write_out(reply.as_bytes());
                continue;
            }
            *server = Some(start(&args[1..], &shared)?);
        }
        let s = server.as_mut().unwrap();
        s.sent += 1;
        s.stdin.write_all((text + "\n").as_bytes())?;
        s.stdin.flush()?;
    }
    // The agent went away: so does the server, once it has stopped its subagents.
    let server = shared.lock().unwrap().take();
    if let Some(Server { stdin, output, .. }) = server {
        drop(stdin);
        let _ = output.join();
    }
    Ok(())
}
