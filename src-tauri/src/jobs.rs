//! Background commands: a dev server, a watch build, a first Gradle build.
//!
//! `run_command` waits for its command to end, and stops it after five
//! minutes. A dev server never ends, and a cold Android build can take longer
//! than that - so the run either hung until the cut-off or lost the build and
//! started it again. A background command is started once, keeps running while
//! the agent carries on, and is read (`command_output`) or stopped
//! (`command_stop`) by its id whenever the agent needs it.
//!
//! Jobs outlive a run that finished cleanly: a dev server the agent started
//! is still there for the user to look at after the run ends, and is reported
//! as still running. A run that ended stopped, failed or at its step limit
//! takes down only the jobs it started itself - an earlier run's preview
//! server is not its leak. They are all taken down when the app exits.

use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// How many background commands may run at once. Each holds a process tree and
/// two reader threads; past this the agent is almost certainly leaking them.
const MAX_JOBS: usize = 8;

/// How much of a job's output is kept. The head (how it started) and the tail
/// (what it is saying now) are what matter; the middle of a long log is not.
const KEEP_BYTES: usize = 200_000;

/// How much output one read hands back to the model.
const READ_CHARS: usize = 8_000;

/// The longest one call may wait for a job to print something or to finish.
pub const MAX_WAIT_SECS: u64 = 240;

/// How long a fresh job is watched before the call returns, when it was given
/// nothing to wait for: long enough to catch a command that fails at once.
const DEFAULT_START_WAIT: Duration = Duration::from_secs(3);

/// How long command_output waits on a running job when the model names no
/// wait. It returns the moment the job ends, so a finished build costs nothing
/// extra - but a build still running no longer answers "still running" at once.
/// That instant answer had models polling a 5-minute build every few seconds:
/// one AI step per check, each re-sending the whole chat (tens of thousands of
/// tokens a step) to learn nothing new (Oct 10).
const DEFAULT_READ_WAIT: Duration = Duration::from_secs(60);

/// A re-check this soon after the last one...
const QUICK_REPOLL: Duration = Duration::from_secs(20);
/// ...waits at least this long while the job runs.
const REPOLL_FLOOR: Duration = Duration::from_secs(45);

struct Output {
    /// Everything kept so far, oldest first.
    text: String,
    /// How many characters were dropped from the front to stay under the cap.
    dropped: usize,
    /// How far the model has read, in characters since the job began.
    read_to: usize,
}

impl Output {
    fn total(&self) -> usize {
        self.dropped + self.text.chars().count()
    }

    fn push(&mut self, chunk: &str) {
        self.text.push_str(chunk);
        if self.text.len() > KEEP_BYTES {
            let cut = self.text.len() - KEEP_BYTES;
            let mut at = cut;
            while !self.text.is_char_boundary(at) {
                at += 1;
            }
            self.dropped += self.text[..at].chars().count();
            self.text.drain(..at);
        }
    }

    /// Everything after `from` (in characters since the job began), limited
    /// to the last `READ_CHARS` of it.
    fn since(&self, from: usize) -> (String, bool) {
        let skip = from.saturating_sub(self.dropped);
        let fresh: Vec<char> = self.text.chars().skip(skip).collect();
        if fresh.len() > READ_CHARS {
            (fresh[fresh.len() - READ_CHARS..].iter().collect(), true)
        } else {
            (fresh.into_iter().collect(), from < self.dropped)
        }
    }
}

struct Job {
    command: String,
    /// The agent run that started it, so a run that ends stopped or failed
    /// can take down the processes it leaked without touching an earlier
    /// run's preview server.
    run_id: u64,
    started: Instant,
    child: Mutex<Child>,
    output: Arc<Mutex<Output>>,
    exit: Mutex<Option<i32>>,
    /// When command_output last read this job, to slow down quick re-polls.
    last_read: Mutex<Option<Instant>>,
}

impl Job {
    /// The exit code once the command has ended, `None` while it runs.
    fn exit_code(&self) -> Option<i32> {
        let mut exit = self.exit.lock().unwrap();
        if exit.is_none() {
            if let Ok(Some(status)) = self.child.lock().unwrap().try_wait() {
                *exit = Some(status.code().unwrap_or(-1));
            }
        }
        *exit
    }
}

fn jobs() -> &'static Mutex<BTreeMap<String, Arc<Job>>> {
    static JOBS: OnceLock<Mutex<BTreeMap<String, Arc<Job>>>> = OnceLock::new();
    JOBS.get_or_init(|| Mutex::new(BTreeMap::new()))
}

fn next_id() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(1);
    format!("job{}", NEXT.fetch_add(1, Ordering::SeqCst))
}

fn reader<R: Read + Send + 'static>(mut stream: R, output: Arc<Mutex<Output>>) {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => output
                    .lock()
                    .unwrap()
                    .push(&String::from_utf8_lossy(&chunk[..n])),
            }
        }
    });
}

/// Start `command` in the background and watch it for a moment: until
/// `wait_for` shows up in its output, until it ends, or for a few seconds.
pub fn start(
    root: &Path,
    command: &str,
    wait_for: Option<&str>,
    wait_secs: Option<u64>,
    cancel: &Arc<AtomicBool>,
    run_id: u64,
) -> Result<Value> {
    // Finished jobs make room: only the running ones count against the cap.
    {
        let mut all = jobs().lock().unwrap();
        all.retain(|_, job| job.exit_code().is_none() || job.started.elapsed() < Duration::from_secs(600));
        let running = all.values().filter(|job| job.exit_code().is_none()).count();
        if running >= MAX_JOBS {
            let ids: Vec<&String> = all.keys().collect();
            bail!(
                "{running} background commands are already running ({ids:?}); stop one with \
                 command_stop before starting another"
            );
        }
    }
    let (program, args) = crate::tools::shell_program(command, false);
    let mut cmd = Command::new(program);
    cmd.args(&args)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    crate::tools::own_process_group(&mut cmd);
    let mut child = cmd.spawn().context("spawn background command")?;
    let output = Arc::new(Mutex::new(Output {
        text: String::new(),
        dropped: 0,
        read_to: 0,
    }));
    if let Some(stdout) = child.stdout.take() {
        reader(stdout, output.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        reader(stderr, output.clone());
    }
    let id = next_id();
    let job = Arc::new(Job {
        command: command.to_string(),
        run_id,
        started: Instant::now(),
        child: Mutex::new(child),
        output,
        exit: Mutex::new(None),
        last_read: Mutex::new(None),
    });
    jobs().lock().unwrap().insert(id.clone(), job.clone());
    let wait = match (wait_for, wait_secs) {
        (_, Some(secs)) => Duration::from_secs(secs.min(MAX_WAIT_SECS)),
        (Some(_), None) => Duration::from_secs(60),
        (None, None) => DEFAULT_START_WAIT,
    };
    let seen = watch(&job, wait_for, wait, cancel);
    Ok(report(&id, &job, seen, wait_for))
}

/// Read what a job printed since the last read, optionally waiting for a text
/// to appear or for the job to end first.
pub fn output(
    id: &str,
    wait_for: Option<&str>,
    wait_secs: Option<u64>,
    cancel: &Arc<AtomicBool>,
) -> Result<Value> {
    let job = find(id)?;
    let running = job.exit_code().is_none();
    let previous = job.last_read.lock().unwrap().replace(Instant::now());
    let mut wait = match wait_secs {
        Some(secs) => Duration::from_secs(secs.min(MAX_WAIT_SECS)),
        None => DEFAULT_READ_WAIT,
    };
    // Polling a running job again within seconds learns nothing new and costs
    // a whole AI step: hold the line until there is something to report.
    let quick = previous.is_some_and(|at| at.elapsed() < QUICK_REPOLL);
    if running && quick {
        wait = wait.max(REPOLL_FLOOR);
    }
    let seen = if !running || wait.is_zero() {
        None
    } else {
        watch(&job, wait_for, wait.max(Duration::from_secs(1)), cancel)
    };
    Ok(report(id, &job, seen, wait_for))
}

/// Stop a job and everything it started.
pub fn stop(id: &str) -> Result<Value> {
    let job = find(id)?;
    let was_running = job.exit_code().is_none();
    if was_running {
        crate::tools::kill_tree(&mut job.child.lock().unwrap());
    }
    let result = report(id, &job, None, None);
    jobs().lock().unwrap().remove(id);
    Ok(json!({
        "ok": true,
        "id": id,
        "stopped": was_running,
        "output": result["output"],
    }))
}

/// Take every background command down: the app is closing.
pub fn stop_all() {
    let all: Vec<Arc<Job>> = std::mem::take(&mut *jobs().lock().unwrap())
        .into_values()
        .collect();
    for job in all {
        if job.exit_code().is_none() {
            crate::tools::kill_tree(&mut job.child.lock().unwrap());
        }
    }
}

/// The run ended. Returns the still-running commands it started, as
/// `id — command` strings. A run that finished cleanly keeps them (the
/// preview is for the user); a stopped, failed or step-limited run takes
/// its own down. Jobs other runs started are never touched.
pub fn end_run(run_id: u64, clean: bool) -> Vec<String> {
    let mut left: Vec<(String, Arc<Job>)> = jobs()
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, job)| job.run_id == run_id && job.exit_code().is_none())
        .map(|(id, job)| (id.clone(), job.clone()))
        .collect();
    left.sort_by(|a, b| a.0.cmp(&b.0));
    if clean {
        return left
            .iter()
            .map(|(id, job)| format!("{id} — {}", job.command))
            .collect();
    }
    let names: Vec<String> = left
        .iter()
        .map(|(id, job)| format!("{id} — {}", job.command))
        .collect();
    for (id, job) in left {
        crate::tools::kill_tree(&mut job.child.lock().unwrap());
        jobs().lock().unwrap().remove(&id);
    }
    names
}

fn find(id: &str) -> Result<Arc<Job>> {
    let all = jobs().lock().unwrap();
    match all.get(id.trim()) {
        Some(job) => Ok(job.clone()),
        None => {
            let ids: Vec<&String> = all.keys().collect();
            bail!("no background command \"{id}\"; the ones there are: {ids:?}")
        }
    }
}

/// Wait until `wait_for` appears in the output (case-insensitive), the job
/// ends, the run is cancelled, or `wait` runs out. Returns whether the text
/// was seen, when one was asked for.
fn watch(job: &Job, wait_for: Option<&str>, wait: Duration, cancel: &Arc<AtomicBool>) -> Option<bool> {
    let needle = wait_for.map(str::to_lowercase).filter(|text| !text.is_empty());
    let from = job.output.lock().unwrap().read_to;
    let deadline = Instant::now() + wait;
    loop {
        if let Some(needle) = &needle {
            let output = job.output.lock().unwrap();
            if output.since(from).0.to_lowercase().contains(needle) {
                return Some(true);
            }
        }
        if job.exit_code().is_some() {
            // Give the readers a beat to hand over the last lines.
            std::thread::sleep(Duration::from_millis(150));
            break;
        }
        if cancel.load(Ordering::SeqCst) || Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    needle.map(|needle| {
        job.output
            .lock()
            .unwrap()
            .since(from)
            .0
            .to_lowercase()
            .contains(&needle)
    })
}

fn report(id: &str, job: &Job, seen: Option<bool>, wait_for: Option<&str>) -> Value {
    let (text, cut) = {
        let mut output = job.output.lock().unwrap();
        let from = output.read_to;
        let read = output.since(from);
        output.read_to = output.total();
        read
    };
    let exit = job.exit_code();
    let mut value = json!({
        "ok": true,
        "id": id,
        "command": job.command,
        "running": exit.is_none(),
        "seconds": job.started.elapsed().as_secs(),
        "output": text,
    });
    if let Some(code) = exit {
        value["exitCode"] = json!(code);
    }
    if cut {
        value["note"] = json!("Only the latest output is shown.");
    }
    if let (Some(seen), Some(text)) = (seen, wait_for) {
        value["sawText"] = json!(seen);
        if !seen && exit.is_none() {
            value["hint"] = json!(format!(
                "\"{text}\" has not appeared yet; it is still running. Carry on with other work \
                 and read it again with command_output id \"{id}\" later."
            ));
        }
    }
    value
}

