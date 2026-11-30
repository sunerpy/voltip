#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The local engines on processors below the build's CPU baseline (`TRANSCRIBE_CMAKE_ARGS` in
//! `.cargo/config.toml`: ggml's kernels are built for Haswell), emulated by QEMU's user-mode
//! emulator. Needs `qemu-x86_64` (Debian / Ubuntu: `apt install qemu-user`) on a Linux x86_64 host:
//!
//! ```text
//! cargo test -p voltip-asr-local --test old_cpu -- --ignored --nocapture
//! ```
//!
//! Each case runs this test binary again under `qemu-x86_64 -cpu <model>`, and only the child
//! does the work (`VOLTIP_OLD_CPU_CHILD`), so an illegal instruction kills the child and the
//! parent names it. QEMU reports the emulated model's CPUID and refuses the instructions the
//! model lacks.
//!
//! Issue #261: 0.3.1 died about 2 s after every start on an Intel i5-3470 (Ivy Bridge: AVX, no
//! AVX2 / FMA). The hardware probe the desktop runs at start (and `--list-compute`) listed ggml's
//! devices, and registering ggml's CPU backend runs `ggml_cpu_init`, built with FMA.

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

use std::process::{Command, Output};

/// Set in the child: the case to run under emulation.
const CHILD: &str = "VOLTIP_OLD_CPU_CHILD";

/// Older CPU models QEMU emulates: AVX without AVX2 / FMA (the report's i5-3470), SSE4.2 without
/// AVX (also the Celeron / Pentium Silver class of recent years), and plain x86-64.
const BELOW_BASELINE: [&str; 3] = ["IvyBridge", "Westmere", "qemu64"];

/// This test binary again under `qemu-x86_64 -cpu <cpu>`, running the child `case`.
fn emulated(cpu: &str, case: &str) -> Output {
    let exe = std::env::current_exe().unwrap();
    // A child that dies may leave a core file in its working directory: not in the checkout.
    let cwd = tempfile::tempdir().unwrap();
    Command::new("qemu-x86_64")
        .args(["-cpu", cpu])
        .arg(exe)
        .args(["--exact", "child", "--ignored", "--nocapture", "--test-threads=1"])
        .env(CHILD, case)
        .current_dir(cwd.path())
        .output()
        .expect("qemu-x86_64 did not start; install qemu-user")
}

fn report(cpu: &str, out: &Output) -> String {
    format!("-cpu {cpu}: {:?}\n--- stdout\n{}\n--- stderr\n{}", out.status, String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))
}

/// What the child runs; a no-op unless a parent case set [`CHILD`].
#[test]
#[ignore = "the parent cases run it under qemu-x86_64"]
fn child() {
    match std::env::var(CHILD).as_deref() {
        // ggml's own device list, past every check of this crate.
        Ok("ggml") => {
            let devices = transcribe_cpp::devices();
            println!("ggml devices: {}", devices.len());
        }
        Ok("hardware") => {
            let missing: Vec<&str> = [
                ("avx", std::arch::is_x86_feature_detected!("avx")),
                ("avx2", std::arch::is_x86_feature_detected!("avx2")),
                ("fma", std::arch::is_x86_feature_detected!("fma")),
            ]
            .into_iter()
            .filter(|(_, present)| !present)
            .map(|(name, _)| name)
            .collect();
            println!("missing: {missing:?}");
            let machine = voltip_asr_local::hardware();
            println!("hardware: {} threads, {} gpus", machine.cpu_threads, machine.gpus.len());
        }
        _ => {}
    }
}

/// ggml itself cannot run below the baseline: its device list dies of SIGILL on an emulated Ivy
/// Bridge and works on Haswell. This keeps the emulation honest (the probe case below means
/// something only if it does), and once ggml picks its kernels at run time this fails, and the
/// CPU check in `gguf.rs` can go.
#[test]
#[ignore = "needs qemu-x86_64 (qemu-user)"]
fn real_ggml_dies_of_an_illegal_instruction_below_the_baseline() {
    use std::os::unix::process::ExitStatusExt;
    let old = emulated("IvyBridge", "ggml");
    assert_eq!(old.status.signal(), Some(4), "ggml ran on an emulated Ivy Bridge (expected SIGILL): {}", report("IvyBridge", &old));
    let new = emulated("Haswell", "ggml");
    assert!(new.status.success() && String::from_utf8_lossy(&new.stdout).contains("ggml devices: "), "{}", report("Haswell", &new));
}

/// Regression (issue #261): the hardware probe the desktop runs at every start died of an illegal
/// instruction on a CPU below the baseline. It has to return there, listing no GPU (ggml cannot
/// run on such a CPU at all), and still run on Haswell. That it asks ggml there is the part of
/// `gguf.rs`'s unit test: this CPU-only build lists no GPU either way.
#[test]
#[ignore = "needs qemu-x86_64 (qemu-user)"]
fn real_the_hardware_probe_survives_a_cpu_below_the_baseline() {
    for cpu in BELOW_BASELINE {
        let out = emulated(cpu, "hardware");
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success(), "the hardware probe died: {}", report(cpu, &out));
        assert!(stdout.contains("missing: [") && !stdout.contains("missing: []"), "the emulated CPU has the baseline: {}", report(cpu, &out));
        assert!(stdout.contains(" threads, 0 gpus"), "{}", report(cpu, &out));
    }
    let out = emulated("Haswell", "hardware");
    assert!(out.status.success() && String::from_utf8_lossy(&out.stdout).contains("missing: []"), "{}", report("Haswell", &out));
}
