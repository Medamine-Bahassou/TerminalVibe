// Windows process and port listings, without PowerShell. Build: npm run build:win-helper
//   (no argument)  windows-process-snapshot.js's worker, same protocol as windows-process-worker.ps1 (the fallback):
//                  each stdin line is answered with "pid:ppid:created:name" lines, then END. Exits when stdin closes.
//   tasks          once: "pid|ppid|working set|cpu seconds|created|name|command line" (tasks.js)
//   ports          once: "address|port|pid|name" of each TCP listener (servers.js)
#![windows_subsystem = "windows"] // no conhost.exe next to it; piped stdio still works

use std::collections::HashMap;
use std::ffi::c_void;
use std::io::{self, BufRead, Write};
use std::net::{Ipv4Addr, Ipv6Addr};
use std::ptr::null_mut;

type Handle = *mut c_void;

#[repr(C)]
struct UnicodeString {
    bytes: u16,
    max: u16,
    buffer: *const u16,
}

// SYSTEM_PROCESS_INFORMATION, up to the last field used. Its threads follow; `next` skips them.
#[repr(C)]
struct ProcessInfo {
    next: u32,
    threads: u32,
    private_working_set: i64,
    hard_faults: u32,
    threads_peak: u32,
    cycles: u64,
    created: i64, // FILETIME
    user: i64,    // 100ns
    kernel: i64,
    name: UnicodeString,
    priority: i32,
    pid: usize,
    parent: usize,
    handles: u32,
    session: u32,
    key: usize,
    virtual_peak: usize,
    virtual_size: usize,
    faults: u32,
    working_set_peak: usize,
    working_set: usize,
}

#[link(name = "ntdll")]
extern "system" {
    fn NtQuerySystemInformation(class: u32, info: *mut c_void, size: u32, needed: *mut u32) -> i32;
    fn NtQueryInformationProcess(process: Handle, class: u32, info: *mut c_void, size: u32, needed: *mut u32) -> i32;
}
#[link(name = "kernel32")]
extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn CloseHandle(handle: Handle) -> i32;
}
#[link(name = "iphlpapi")]
extern "system" {
    fn GetExtendedTcpTable(table: *mut c_void, size: *mut u32, order: i32, family: u32, class: u32, reserved: u32) -> u32;
}

struct Process {
    pid: usize,
    parent: usize,
    created: i64,
    cpu: f64,
    memory: usize,
    name: String,
}

// Every process in one system call: nothing is opened, so it also covers the ones this user can't open.
fn processes() -> Option<Vec<Process>> {
    let mut buffer: Vec<u64> = vec![0; 64 * 1024]; // u64: the entries are 8-byte aligned
    loop {
        let mut needed = 0;
        let status = unsafe { NtQuerySystemInformation(5, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, &mut needed) };
        if status == 0 {
            break;
        }
        if status != 0xC0000004u32 as i32 || buffer.len() > 32 << 20 {
            return None; // not STATUS_INFO_LENGTH_MISMATCH
        }
        buffer.resize(needed as usize / 8 + 8 * 1024, 0); // some room: processes start between the calls
    }
    let mut out = Vec::new();
    let mut at = buffer.as_ptr().cast::<u8>();
    loop {
        let p = unsafe { &*at.cast::<ProcessInfo>() };
        if p.pid != 0 && !p.name.buffer.is_null() {
            let name = unsafe { std::slice::from_raw_parts(p.name.buffer, p.name.bytes as usize / 2) };
            out.push(Process {
                pid: p.pid,
                parent: p.parent,
                created: p.created,
                cpu: (p.user + p.kernel) as f64 / 1e7,
                memory: p.working_set,
                name: String::from_utf16_lossy(name),
            });
        }
        if p.next == 0 {
            return Some(out);
        }
        at = unsafe { at.add(p.next as usize) };
    }
}

// Empty when the process can't be opened (the reader shows its name instead).
fn command_line(pid: usize) -> String {
    unsafe {
        let process = OpenProcess(0x1000, 0, pid as u32); // PROCESS_QUERY_LIMITED_INFORMATION
        if process.is_null() {
            return String::new();
        }
        let mut needed = 0;
        NtQueryInformationProcess(process, 60, null_mut(), 0, &mut needed); // ProcessCommandLineInformation
        let mut buffer: Vec<u64> = vec![0; needed as usize / 8 + 3];
        let status = NtQueryInformationProcess(process, 60, buffer.as_mut_ptr().cast(), (buffer.len() * 8) as u32, &mut needed);
        CloseHandle(process);
        let text = &*buffer.as_ptr().cast::<UnicodeString>();
        if status != 0 || text.buffer.is_null() {
            return String::new();
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(text.buffer, text.bytes as usize / 2)).replace(['\r', '\n', '\0'], " ")
    }
}

fn snapshot() -> Option<String> {
    Some(processes()?.iter().map(|p| format!("{}:{}:{}:{}\n", p.pid, p.parent, p.created, p.name)).collect())
}

fn tasks() -> Option<String> {
    let line = |p: &Process| format!("{}|{}|{}|{}|{}|{}|{}\n", p.pid, p.parent, p.memory, p.cpu, p.created, p.name, command_line(p.pid));
    Some(processes()?.iter().map(line).collect())
}

// MIB_TCPTABLE_OWNER_PID / MIB_TCP6TABLE_OWNER_PID, listeners only: a row count, then rows of u32s.
fn listeners(family: u32) -> Option<Vec<u32>> {
    let mut table: Vec<u32> = vec![0; 4096];
    loop {
        let mut size = (table.len() * 4) as u32;
        match unsafe { GetExtendedTcpTable(table.as_mut_ptr().cast(), &mut size, 0, family, 3, 0) } {
            0 => return Some(table),
            122 => table.resize(size as usize / 4 + 1024, 0), // ERROR_INSUFFICIENT_BUFFER
            _ => return None,
        }
    }
}

fn ports() -> Option<String> {
    let names: HashMap<usize, String> = processes()?.into_iter().map(|p| (p.pid, p.name)).collect();
    let mut out = String::new();
    let mut add = |address: String, port: u32, pid: u32| {
        let name = names.get(&(pid as usize)).map_or("", |n| n.strip_suffix(".exe").unwrap_or(n));
        out += &format!("{address}|{}|{pid}|{name}\n", u16::from_be(port as u16));
    };
    // IPv6 first: of two listeners on one port, servers.js keeps the last one's address.
    if let Some(v6) = listeners(23) { // address (4), scope, port, remote address (4), scope, port, state, pid
        for row in v6[1..].chunks_exact(14).take(v6[0] as usize) {
            let mut bytes = [0; 16];
            for (to, from) in bytes.chunks_exact_mut(4).zip(row) {
                to.copy_from_slice(&from.to_ne_bytes());
            }
            let scope = if row[4] == 0 { String::new() } else { format!("%{}", row[4]) };
            add(format!("{}{scope}", Ipv6Addr::from(bytes)), row[5], row[13]);
        }
    }
    let v4 = listeners(2)?; // state, address, port, remote address, remote port, pid
    for row in v4[1..].chunks_exact(6).take(v4[0] as usize) {
        add(Ipv4Addr::from(row[1].to_ne_bytes()).to_string(), row[2], row[5]);
    }
    Some(out)
}

fn main() -> io::Result<()> {
    let mut stdout = io::stdout().lock();
    if let Some(mode) = std::env::args().nth(1) {
        let output = match mode.as_str() {
            "tasks" => tasks(),
            "ports" => ports(),
            _ => None,
        };
        return stdout.write_all(output.ok_or(io::ErrorKind::Other)?.as_bytes());
    }
    for line in io::stdin().lock().lines() {
        line?;
        let output = snapshot().unwrap_or_else(|| "ERROR\r\n".into()) + "END\r\n";
        stdout.write_all(output.as_bytes())?;
        stdout.flush()?;
    }
    Ok(())
}
