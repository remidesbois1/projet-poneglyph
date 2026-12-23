//! Starts, watches, calls and stops the local Python OCR server.

use crate::platform::{self, ProcessGroup};
use reqwest::{header, StatusCode};
use serde::{de::DeserializeOwned, Serialize};
use std::{
    env, fs,
    io::{self, Read, Seek, SeekFrom},
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, ExitStatus, Stdio},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tokio::time::sleep;

const TOKEN_HEADER: &str = "x-poneglyph-token";
const TOKEN_ENV: &str = "PONEGLYPH_LOCAL_TOKEN";
const PARENT_PID_ENV: &str = "PONEGLYPH_PARENT_PID";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
/// After a failed start, answer with the known error instead of starting Python again.
const RESTART_DELAY: Duration = Duration::from_secs(20);

const LOG_FILE: &str = "ocr-local.log";
const MAX_LOG_BYTES: u64 = 2 * 1024 * 1024;
const LOG_HISTORY: usize = 3;
const LOG_TAIL_BYTES: u64 = 2000;
const LOG_TAIL_LINES: usize = 12;

/// Without these the server cannot start; the others are only needed to load a model.
const SERVER_MODULES: [&str; 3] = ["fastapi", "uvicorn", "pydantic"];
const OCR_MODULES: [&str; 4] = ["torch", "transformers", "PIL", "huggingface_hub"];
const PROBE_SCRIPT: &str = "import importlib.util, sys; print(','.join(m for m in sys.argv[1:] if importlib.util.find_spec(m) is None))";

#[derive(Clone)]
pub struct LocalBackendState {
    inner: Arc<Inner>,
}

struct Inner {
    client: reqwest::Client,
    token: String,
    running: Mutex<Option<RunningBackend>>,
    last_failure: Mutex<Option<(Instant, String)>>,
    log_path: Mutex<Option<PathBuf>>,
    start_lock: tokio::sync::Mutex<()>,
}

struct RunningBackend {
    child: Child,
    port: u16,
    /// The port is only handed out once the server has answered.
    ready: bool,
    /// Dropped after the child: also ends the processes a Python launcher started.
    _group: Option<ProcessGroup>,
}

impl Drop for RunningBackend {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Default for LocalBackendState {
    fn default() -> Self {
        let token: String = platform::random_bytes::<32>()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let mut header_value =
            header::HeaderValue::from_str(&token).expect("hexadecimal is a valid header");
        header_value.set_sensitive(true);
        Self {
            inner: Arc::new(Inner {
                client: reqwest::Client::builder()
                    .timeout(Duration::from_secs(600))
                    .default_headers(header::HeaderMap::from_iter([(
                        header::HeaderName::from_static(TOKEN_HEADER),
                        header_value,
                    )]))
                    // A system proxy must never see the local calls nor their token.
                    .no_proxy()
                    .build()
                    .expect("the local HTTP client must build"),
                token,
                running: Mutex::new(None),
                last_failure: Mutex::new(None),
                log_path: Mutex::new(None),
                start_lock: tokio::sync::Mutex::new(()),
            }),
        }
    }
}

impl LocalBackendState {
    pub async fn ensure_started(&self, app: &AppHandle) -> Result<u16, String> {
        if let Some(port) = self.ready_port() {
            return Ok(port);
        }
        let _guard = self.inner.start_lock.lock().await;
        if let Some(port) = self.ready_port() {
            return Ok(port);
        }
        if let Some((failed_at, error)) = lock(&self.inner.last_failure).as_ref() {
            if failed_at.elapsed() < RESTART_DELAY {
                return Err(error.clone());
            }
        }

        let result = self.start(app).await;
        *lock(&self.inner.last_failure) = result
            .as_ref()
            .err()
            .map(|error| (Instant::now(), error.clone()));
        result
    }

    async fn start(&self, app: &AppHandle) -> Result<u16, String> {
        let backend_dir = locate_backend(app)?;
        let log_dir = app
            .path()
            .app_log_dir()
            .map_err(|err| format!("Dossier des journaux introuvable : {err}"))?;
        // Probing the interpreters starts processes and waits for them.
        let command = tauri::async_runtime::spawn_blocking(move || backend_command(&backend_dir))
            .await
            .map_err(|err| err.to_string())??;
        self.start_process(command, &log_dir).await
    }

    async fn start_process(&self, mut command: Command, log_dir: &Path) -> Result<u16, String> {
        let port = reserve_local_port()?;
        let log = BackendLog::open(log_dir)
            .map_err(|err| format!("Impossible d'écrire le journal de l'OCR local : {err}"))?;
        *lock(&self.inner.log_path) = Some(log.path.clone());

        platform::hide_console(&mut command);
        let child = command
            .args(["--host", "127.0.0.1", "--port", &port.to_string()])
            .env(TOKEN_ENV, &self.inner.token)
            .env(PARENT_PID_ENV, std::process::id().to_string())
            .env("PYTHONUNBUFFERED", "1")
            .env("PYTHONUTF8", "1")
            .stdin(Stdio::null())
            .stdout(log.writer().map_err(|err| err.to_string())?)
            .stderr(log.writer().map_err(|err| err.to_string())?)
            .spawn()
            .map_err(|err| format!("Impossible de démarrer le moteur OCR local : {err}"))?;
        let group = ProcessGroup::adopt(&child)
            .inspect_err(|err| eprintln!("[Poneglyph] Processus OCR non rattaché : {err}"))
            .ok();
        *lock(&self.inner.running) = Some(RunningBackend {
            child,
            port,
            ready: false,
            _group: group,
        });

        match self.wait_until_ready(port).await {
            Ok(()) => Ok(port),
            Err(reason) => {
                self.shutdown();
                Err(log.explain(&reason))
            }
        }
    }

    async fn wait_until_ready(&self, port: u16) -> Result<(), String> {
        let deadline = Instant::now() + STARTUP_TIMEOUT;
        while Instant::now() < deadline {
            if let Some(status) = self.exit_status()? {
                let code = status
                    .code()
                    .map_or_else(|| "inconnu".to_string(), |code| code.to_string());
                return Err(format!(
                    "Le moteur OCR local s'est arrêté au démarrage (code {code})."
                ));
            }
            // A refused connection takes about two seconds on Windows, hence the short timeout.
            let answer = self
                .inner
                .client
                .get(local_url(port, "/ready"))
                .timeout(Duration::from_secs(1))
                .send()
                .await;
            if answer.is_ok_and(|response| response.status().is_success()) {
                if let Some(running) = lock(&self.inner.running).as_mut() {
                    running.ready = true;
                }
                return Ok(());
            }
            sleep(Duration::from_millis(150)).await;
        }
        Err(format!(
            "Le moteur OCR local n'a pas répondu en {} secondes.",
            STARTUP_TIMEOUT.as_secs()
        ))
    }

    fn exit_status(&self) -> Result<Option<ExitStatus>, String> {
        lock(&self.inner.running)
            .as_mut()
            .ok_or_else(|| "Le moteur OCR local a été arrêté.".to_string())?
            .child
            .try_wait()
            .map_err(|err| format!("Moteur OCR local inaccessible : {err}"))
    }

    fn ready_port(&self) -> Option<u16> {
        let mut running = lock(&self.inner.running);
        let backend = running.as_mut().filter(|backend| backend.ready)?;
        if matches!(backend.child.try_wait(), Ok(None)) {
            return Some(backend.port);
        }
        *running = None;
        None
    }

    pub fn log_path(&self) -> Option<String> {
        lock(&self.inner.log_path)
            .as_ref()
            .map(|path| path.to_string_lossy().into_owned())
    }

    pub async fn get<T: DeserializeOwned>(&self, port: u16, path: &str) -> Result<T, String> {
        self.send(self.inner.client.get(local_url(port, path)))
            .await
    }

    pub async fn post<T: DeserializeOwned>(&self, port: u16, path: &str) -> Result<T, String> {
        self.send(self.inner.client.post(local_url(port, path)))
            .await
    }

    pub async fn post_json<T: DeserializeOwned>(
        &self,
        port: u16,
        path: &str,
        body: &impl Serialize,
    ) -> Result<T, String> {
        self.send(self.inner.client.post(local_url(port, path)).json(body))
            .await
    }

    async fn send<T: DeserializeOwned>(
        &self,
        request: reqwest::RequestBuilder,
    ) -> Result<T, String> {
        // A failed call never stops the server: that would throw away every loaded model.
        // If the process really died, the next ensure_started notices and restarts it.
        let unreachable = |err| format!("Le moteur OCR local n'a pas répondu à cet appel : {err}");
        let response = request.send().await.map_err(unreachable)?;
        let status = response.status();
        let text = response.text().await.map_err(unreachable)?;
        decode_response(status, &text)
    }

    pub fn shutdown(&self) {
        lock(&self.inner.running).take();
    }
}

fn local_url(port: u16, path: &str) -> String {
    format!("http://127.0.0.1:{port}{path}")
}

/// Error responses can still carry a full model status: keep it when it has the right shape.
fn decode_response<T: DeserializeOwned>(status: StatusCode, text: &str) -> Result<T, String> {
    serde_json::from_str(text).map_err(|err| {
        if status.is_success() {
            return format!("Réponse du moteur OCR local invalide : {err}");
        }
        serde_json::from_str::<serde_json::Value>(text)
            .ok()
            .and_then(|value| {
                ["error", "detail"]
                    .iter()
                    .find_map(|key| value.get(key)?.as_str().map(str::to_string))
            })
            .unwrap_or_else(|| format!("Moteur OCR local, HTTP {status} : {text}"))
    })
}

fn reserve_local_port() -> Result<u16, String> {
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|address| address.port())
        .map_err(|err| format!("Impossible de réserver un port local : {err}"))
}

fn locate_backend(app: &AppHandle) -> Result<PathBuf, String> {
    let bundled = app
        .path()
        .resource_dir()
        .ok()
        .map(|dir| dir.join("desktop_backend"));
    // Development builds run the sources of the repository.
    let sources = cfg!(debug_assertions)
        .then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../desktop_backend"));
    sources
        .into_iter()
        .chain(bundled)
        .find(|dir| dir.join("local_ocr_server.py").is_file())
        .ok_or_else(|| "Le moteur OCR local est absent de l'installation.".to_string())
}

fn backend_command(backend_dir: &Path) -> Result<Command, String> {
    let bundle_dir = backend_dir.join("local_ocr_server_bundle");
    let standalone = bundle_dir.join("local_ocr_server.exe");
    if standalone.is_file() {
        let mut command = Command::new(standalone);
        command.current_dir(bundle_dir);
        return Ok(command);
    }

    let probes = python_candidates().into_iter().map(|python| {
        let missing = python.missing_modules();
        (python, missing)
    });
    let python = choose_python(probes, &backend_dir.join("requirements.txt"))?;
    let mut command = python.command();
    command
        .arg(backend_dir.join("local_ocr_server.py"))
        .current_dir(backend_dir);
    Ok(command)
}

#[derive(Debug, Clone, PartialEq)]
struct Python {
    program: String,
    arguments: &'static [&'static str],
}

fn python_candidates() -> Vec<Python> {
    let configured = env::var("PONEGLYPH_PYTHON")
        .ok()
        .filter(|path| !path.is_empty());
    configured
        .into_iter()
        .chain(["python".to_string(), "python3".to_string()])
        .map(|program| Python {
            program,
            arguments: &[],
        })
        .chain([Python {
            program: "py".to_string(),
            arguments: &["-3"],
        }])
        .collect()
}

impl Python {
    fn command(&self) -> Command {
        let mut command = Command::new(&self.program);
        command.args(self.arguments);
        command
    }

    /// Runs the interpreter once: the Microsoft Store alias starts, then does nothing.
    fn missing_modules(&self) -> Result<Vec<String>, String> {
        let mut command = self.command();
        platform::hide_console(&mut command);
        let mut child = command
            .args(["-c", PROBE_SCRIPT])
            .args(SERVER_MODULES)
            .args(OCR_MODULES)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "introuvable".to_string())?;
        let deadline = Instant::now() + PROBE_TIMEOUT;
        let status = loop {
            match child.try_wait().map_err(|err| err.to_string())? {
                Some(status) => break status,
                None if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
                None => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("ne répond pas".to_string());
                }
            }
        };
        let mut output = String::new();
        if let Some(mut stdout) = child.stdout.take() {
            stdout
                .read_to_string(&mut output)
                .map_err(|err| err.to_string())?;
        }
        if !status.success() {
            return Err("ne démarre pas".to_string());
        }
        Ok(output
            .trim()
            .split(',')
            .filter(|name| !name.is_empty())
            .map(str::to_string)
            .collect())
    }
}

/// First complete installation, otherwise the first one able to run the server and explain
/// what is missing. Probes are lazy: nothing runs after a complete installation is found.
fn choose_python(
    probes: impl Iterator<Item = (Python, Result<Vec<String>, String>)>,
    requirements: &Path,
) -> Result<Python, String> {
    let mut partial = None;
    let mut rejected = Vec::new();
    for (python, missing) in probes {
        match missing {
            Ok(missing) if missing.is_empty() => return Ok(python),
            Ok(missing) => {
                let server_ready = !missing
                    .iter()
                    .any(|name| SERVER_MODULES.contains(&name.as_str()));
                rejected.push(format!(
                    "{} : modules manquants ({})",
                    python.program,
                    missing.join(", ")
                ));
                if server_ready {
                    partial.get_or_insert(python);
                }
            }
            Err(reason) => rejected.push(format!("{} : {reason}", python.program)),
        }
    }
    partial.ok_or_else(|| {
        format!(
            "Aucun Python utilisable pour l'OCR local.\n{}\nInstallez Python 3.10 ou plus récent, puis lancez : python -m pip install -r \"{}\"",
            rejected.join("\n"),
            requirements.display()
        )
    })
}

/// Output of the Python process. Rotated between two starts, never while it is being written.
struct BackendLog {
    path: PathBuf,
    start: u64,
}

impl BackendLog {
    fn open(dir: &Path) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let path = dir.join(LOG_FILE);
        let size = fs::metadata(&path).map_or(0, |metadata| metadata.len());
        if size < MAX_LOG_BYTES {
            return Ok(Self { path, start: size });
        }
        let archive = |index: usize| dir.join(format!("{LOG_FILE}.{index}"));
        for index in (1..LOG_HISTORY).rev() {
            if archive(index).exists() {
                fs::rename(archive(index), archive(index + 1))?;
            }
        }
        fs::rename(&path, archive(1))?;
        Ok(Self { path, start: 0 })
    }

    /// Append mode: stdout and stderr share the file without overwriting each other.
    fn writer(&self) -> io::Result<fs::File> {
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
    }

    fn tail(&self) -> io::Result<String> {
        let mut file = fs::File::open(&self.path)?;
        let end = file.metadata()?.len();
        file.seek(SeekFrom::Start(
            self.start.max(end.saturating_sub(LOG_TAIL_BYTES)),
        ))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        let text = String::from_utf8_lossy(&bytes);
        let lines: Vec<&str> = text
            .lines()
            .filter(|line| !line.trim().is_empty())
            .collect();
        Ok(lines[lines.len().saturating_sub(LOG_TAIL_LINES)..].join("\n"))
    }

    fn explain(&self, reason: &str) -> String {
        let tail = self.tail().unwrap_or_default();
        let details = if tail.is_empty() {
            String::new()
        } else {
            format!("\n{tail}")
        };
        format!(
            "{reason}{details}\nJournal complet : {}",
            self.path.display()
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let suffix: String = platform::random_bytes::<4>()
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect();
            let path = env::temp_dir().join(format!("poneglyph-{name}-{suffix}"));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn failing_command() -> Command {
        #[cfg(windows)]
        {
            let mut command = Command::new("cmd");
            command.args([
                "/C",
                "echo ModuleNotFoundError: No module named 'fastapi' 1>&2 & exit 3 &",
            ]);
            command
        }
        #[cfg(not(windows))]
        {
            let mut command = Command::new("sh");
            command.args([
                "-c",
                "echo \"ModuleNotFoundError: No module named 'fastapi'\" >&2; exit 3",
            ]);
            command
        }
    }

    fn python(program: &str) -> Python {
        Python {
            program: program.to_string(),
            arguments: &[],
        }
    }

    fn missing(names: &[&str]) -> Result<Vec<String>, String> {
        Ok(names.iter().map(|name| name.to_string()).collect())
    }

    #[test]
    fn a_server_that_dies_is_reported_within_seconds_with_its_own_output() {
        let dir = TempDir::new("start-failure");
        let state = LocalBackendState::default();
        let started = Instant::now();
        let error = tauri::async_runtime::block_on(state.start_process(failing_command(), &dir.0))
            .unwrap_err();

        assert!(
            started.elapsed() < Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
        assert!(
            error.contains("s'est arrêté au démarrage (code 3)"),
            "{error}"
        );
        assert!(error.contains("No module named 'fastapi'"), "{error}");
        assert!(error.contains(LOG_FILE), "{error}");
        assert_eq!(state.ready_port(), None);
        assert!(state.log_path().unwrap().ends_with(LOG_FILE));
    }

    #[test]
    #[ignore = "needs a Python with fastapi, uvicorn and pydantic on the PATH"]
    fn the_real_server_starts_answers_this_shell_only_and_stops() {
        let dir = TempDir::new("real-server");
        let backend_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../desktop_backend");
        let mut command = backend_command(&backend_dir).unwrap();
        // Never touch the models installed on this machine.
        for name in ["APPDATA", "XDG_DATA_HOME", "HOME"] {
            command.env(name, &dir.0);
        }
        tauri::async_runtime::block_on(async {
            let state = LocalBackendState::default();
            let port = state.start_process(command, &dir.0).await.unwrap();
            assert_eq!(state.ready_port(), Some(port));
            let answer: Value = state.get(port, "/ready").await.unwrap();
            assert_eq!(answer["ok"], true);

            let stranger = LocalBackendState::default();
            let refused = stranger.get::<Vec<u8>>(port, "/ready").await.unwrap_err();
            assert!(refused.contains("Jeton"), "{refused}");

            state.shutdown();
            assert_eq!(state.ready_port(), None);
            assert!(state.get::<Value>(port, "/ready").await.is_err());
        });
    }

    #[test]
    fn the_first_complete_python_wins_and_later_ones_are_not_probed() {
        let probes = [
            (python("store-alias"), Err("ne démarre pas".to_string())),
            (python("no-torch"), missing(&["torch"])),
            (python("complete"), missing(&[])),
        ];
        let lazy = probes.into_iter().chain(std::iter::from_fn(|| {
            panic!("probed after a complete Python")
        }));
        assert_eq!(
            choose_python(lazy, Path::new("r.txt")),
            Ok(python("complete"))
        );
    }

    #[test]
    fn a_python_without_torch_can_still_explain_the_problem_in_the_app() {
        let probes = vec![
            (python("no-fastapi"), missing(&["fastapi", "torch"])),
            (python("no-torch"), missing(&["torch", "transformers"])),
        ];
        assert_eq!(
            choose_python(probes.into_iter(), Path::new("r.txt")),
            Ok(python("no-torch"))
        );
    }

    #[test]
    fn an_unusable_machine_gets_the_reasons_and_the_install_command() {
        let probes = vec![
            (python("python"), missing(&["fastapi"])),
            (python("py"), Err("introuvable".to_string())),
        ];
        let error =
            choose_python(probes.into_iter(), Path::new("C:/app/requirements.txt")).unwrap_err();
        assert!(error.contains("python : modules manquants (fastapi)"));
        assert!(error.contains("py : introuvable"));
        assert!(error.contains("pip install -r \"C:/app/requirements.txt\""));
    }

    #[test]
    fn the_log_is_rotated_and_only_the_current_run_is_quoted() {
        use std::io::Write;

        let dir = TempDir::new("log");
        let first = BackendLog::open(&dir.0).unwrap();
        writeln!(first.writer().unwrap(), "previous run").unwrap();
        let second = BackendLog::open(&dir.0).unwrap();
        assert_eq!(second.tail().unwrap(), "");
        writeln!(second.writer().unwrap(), "current run").unwrap();
        assert_eq!(second.tail().unwrap(), "current run");

        for index in 0..5 {
            let log = BackendLog::open(&dir.0).unwrap();
            let line = format!("{index}{}\n", "x".repeat(MAX_LOG_BYTES as usize));
            log.writer().unwrap().write_all(line.as_bytes()).unwrap();
        }
        let mut names: Vec<_> = fs::read_dir(&dir.0)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(
            names,
            [
                "ocr-local.log",
                "ocr-local.log.1",
                "ocr-local.log.2",
                "ocr-local.log.3"
            ]
        );
        assert!(
            BackendLog {
                path: dir.0.join(LOG_FILE),
                start: 0
            }
            .tail()
            .unwrap()
            .len() as u64
                <= LOG_TAIL_BYTES
        );
    }

    #[test]
    fn structured_error_bodies_reach_the_caller() {
        let status = StatusCode::INTERNAL_SERVER_ERROR;
        let payload: Value = decode_response(
            status,
            r#"{"installed":false,"integrity_error":"SHA256 invalide"}"#,
        )
        .unwrap();
        assert_eq!(payload["integrity_error"], "SHA256 invalide");
        assert_eq!(
            decode_response::<Vec<u8>>(status, r#"{"error":"Mémoire GPU insuffisante."}"#),
            Err("Mémoire GPU insuffisante.".to_string())
        );
    }
}
