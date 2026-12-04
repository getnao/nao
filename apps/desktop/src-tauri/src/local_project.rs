use std::fs::File;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};
use url::Url;

use crate::nao_runtime::{NaoRuntime, RuntimeError};
use crate::random::random_hex;
use crate::server_info::is_server_healthy;
use crate::server_store::Server;
use crate::state::{lock, AppState};

pub const PROJECT_CONFIG_FILE: &str = "nao_config.yaml";
const LOOPBACK: &str = "127.0.0.1";
const SECRET_BYTES: usize = 32;
/// Covers the first start of a project, which installs the packages its databases and LLMs need.
const STARTUP_TIMEOUT: Duration = Duration::from_secs(600);
const STARTUP_POLL: Duration = Duration::from_millis(500);
const STOP_GRACE: Duration = Duration::from_secs(5);
const LOG_TAIL_LINES: usize = 15;

#[derive(Debug, thiserror::Error)]
pub enum LocalProjectError {
    #[error("{0}")]
    Runtime(#[from] RuntimeError),
    #[error("This folder is not a nao project anymore: {PROJECT_CONFIG_FILE} is missing.")]
    NotAProject,
    #[error("nao couldn't start: {0}")]
    Start(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartStep {
    Installing,
    Starting,
}

/// The server of a local project, run by the app with `nao chat` on a free loopback port.
pub struct RunningProject {
    server_id: String,
    origin: Url,
    secret: String,
    child: Child,
}

pub struct LocalSession {
    pub origin: Url,
    pub sign_in_url: Url,
}

pub fn is_project_folder(path: &Path) -> bool {
    path.join(PROJECT_CONFIG_FILE).is_file()
}

/// Starts the project's server, or reuses it when it is already running. Any other project is stopped first.
pub async fn start(
    app: &AppHandle,
    server: &Server,
    on_step: impl Fn(StartStep),
) -> Result<LocalSession, LocalProjectError> {
    if let Some(session) = running_session(app, &server.id) {
        return Ok(session);
    }
    stop(app);

    let project_dir = PathBuf::from(server.project_path.as_deref().unwrap_or_default());
    if !is_project_folder(&project_dir) {
        return Err(LocalProjectError::NotAProject);
    }

    let data_dir = app_data_dir(app)?;
    let runtime = NaoRuntime::new(&data_dir);
    if !runtime.is_installed() {
        on_step(StartStep::Installing);
        runtime.install().await?;
    }

    on_step(StartStep::Starting);
    let project_data = data_dir.join("local-projects").join(&server.id);
    let launch = Launch::prepare(&project_data)?;
    let child = launch.spawn(&runtime, &project_dir)?;
    let running = RunningProject {
        server_id: server.id.clone(),
        origin: launch.origin.clone(),
        secret: launch.secret.clone(),
        child,
    };
    let session = session_for(&running);
    *lock(&app.state::<AppState>().local_project) = Some(running);

    if let Err(error) = wait_until_ready(app, &server.id, &launch).await {
        stop(app);
        return Err(error);
    }
    Ok(session)
}

pub fn stop(app: &AppHandle) {
    let running = lock(&app.state::<AppState>().local_project).take();
    if let Some(mut running) = running {
        terminate(&mut running.child);
    }
}

pub fn stop_project(app: &AppHandle, server_id: &str) {
    let is_running = lock(&app.state::<AppState>().local_project)
        .as_ref()
        .is_some_and(|project| project.server_id == server_id);
    if is_running {
        stop(app);
    }
}

fn running_session(app: &AppHandle, server_id: &str) -> Option<LocalSession> {
    let state = app.state::<AppState>();
    let mut running = lock(&state.local_project);
    let project = running.as_mut()?;
    let alive = matches!(project.child.try_wait(), Ok(None));
    (project.server_id == server_id && alive).then(|| session_for(project))
}

fn session_for(running: &RunningProject) -> LocalSession {
    let mut sign_in_url = running
        .origin
        .join("/api/desktop-auth/local-session")
        .expect("joining an absolute path always succeeds");
    sign_in_url
        .query_pairs_mut()
        .append_pair("secret", &running.secret);
    LocalSession {
        origin: running.origin.clone(),
        sign_in_url,
    }
}

/// Everything one run of `nao chat` needs: free ports, a fresh sign-in secret, and the project's
/// database, auth secret and log kept in the app's data folder rather than in the project.
struct Launch {
    origin: Url,
    port: u16,
    fastapi_port: u16,
    secret: String,
    data_dir: PathBuf,
}

impl Launch {
    fn prepare(data_dir: &Path) -> Result<Self, LocalProjectError> {
        std::fs::create_dir_all(data_dir).map_err(start_error)?;
        let port = free_port()?;
        let fastapi_port = free_port()?;
        Ok(Self {
            origin: Url::parse(&format!("http://{LOOPBACK}:{port}")).map_err(start_error)?,
            port,
            fastapi_port,
            secret: random_hex(SECRET_BYTES),
            data_dir: data_dir.to_path_buf(),
        })
    }

    fn spawn(&self, runtime: &NaoRuntime, project_dir: &Path) -> Result<Child, LocalProjectError> {
        let log = File::create(self.log_path()).map_err(start_error)?;
        let mut command = Command::new(runtime.nao_executable());
        command
            .args([
                "chat",
                "--install-missing",
                "--host",
                LOOPBACK,
                "--no-browser",
            ])
            .arg("--port")
            .arg(self.port.to_string())
            .arg("--fastapi-port")
            .arg(self.fastapi_port.to_string())
            .current_dir(project_dir)
            .env(
                "DB_URI",
                format!("sqlite:{}", self.data_dir.join("db.sqlite").display()),
            )
            .env("BETTER_AUTH_SECRET", self.auth_secret()?)
            .env(
                "BETTER_AUTH_URL",
                self.origin.as_str().trim_end_matches('/'),
            )
            .env("NAO_DESKTOP_LOCAL_SECRET", &self.secret)
            .env("NAO_DESKTOP_LOCAL_USER_NAME", computer_user_name())
            .envs(runtime.uv_environment())
            .env("PYTHONUNBUFFERED", "1")
            .env_remove("VIRTUAL_ENV")
            .stdin(Stdio::null())
            .stdout(log.try_clone().map_err(start_error)?)
            .stderr(log);
        run_in_own_process_group(&mut command);
        command.spawn().map_err(start_error)
    }

    /// Kept across runs so sessions survive a restart of the project's server.
    fn auth_secret(&self) -> Result<String, LocalProjectError> {
        let path = self.data_dir.join("auth-secret");
        if let Ok(secret) = std::fs::read_to_string(&path) {
            if !secret.trim().is_empty() {
                return Ok(secret.trim().to_string());
            }
        }
        let secret = random_hex(SECRET_BYTES);
        std::fs::write(&path, &secret).map_err(start_error)?;
        Ok(secret)
    }

    fn log_path(&self) -> PathBuf {
        self.data_dir.join("server.log")
    }
}

async fn wait_until_ready(
    app: &AppHandle,
    server_id: &str,
    launch: &Launch,
) -> Result<(), LocalProjectError> {
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let origin = launch.origin.as_str().trim_end_matches('/').to_string();
    loop {
        if !is_running(app, server_id) {
            return Err(LocalProjectError::Start(log_tail(&launch.log_path())));
        }
        if is_server_healthy(&app.state::<AppState>().http, &origin).await {
            return Ok(());
        }
        if Instant::now() > deadline {
            return Err(LocalProjectError::Start(format!(
                "it didn't answer within {} seconds.\n{}",
                STARTUP_TIMEOUT.as_secs(),
                log_tail(&launch.log_path())
            )));
        }
        tokio::time::sleep(STARTUP_POLL).await;
    }
}

fn is_running(app: &AppHandle, server_id: &str) -> bool {
    let state = app.state::<AppState>();
    let mut running = lock(&state.local_project);
    running.as_mut().is_some_and(|project| {
        project.server_id == server_id && matches!(project.child.try_wait(), Ok(None))
    })
}

/// `nao chat` starts the chat server and FastAPI as its own children, so the whole group is stopped.
fn terminate(child: &mut Child) {
    signal_process_group(child, false);
    let deadline = Instant::now() + STOP_GRACE;
    while Instant::now() < deadline {
        if !matches!(child.try_wait(), Ok(None)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    signal_process_group(child, true);
    let _ = child.wait();
}

#[cfg(unix)]
fn run_in_own_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(windows)]
fn run_in_own_process_group(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(unix)]
fn signal_process_group(child: &Child, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // SAFETY: kill only sends a signal; the negative pid targets the group created in `spawn`.
    unsafe {
        libc::kill(-(child.id() as libc::pid_t), signal);
    }
}

#[cfg(windows)]
fn signal_process_group(child: &Child, _force: bool) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &child.id().to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

fn free_port() -> Result<u16, LocalProjectError> {
    let listener = TcpListener::bind((LOOPBACK, 0)).map_err(start_error)?;
    Ok(listener.local_addr().map_err(start_error)?.port())
}

fn computer_user_name() -> String {
    std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_else(|_| "You".to_string())
}

fn log_tail(path: &Path) -> String {
    let log = std::fs::read_to_string(path).unwrap_or_default();
    let lines: Vec<&str> = log.trim_end().lines().collect();
    lines[lines.len().saturating_sub(LOG_TAIL_LINES)..].join("\n")
}

fn app_data_dir(app: &AppHandle) -> Result<PathBuf, LocalProjectError> {
    app.path().app_local_data_dir().map_err(start_error)
}

fn start_error(error: impl std::fmt::Display) -> LocalProjectError {
    LocalProjectError::Start(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_a_nao_project_by_its_config_file() {
        let folder = tempfile::tempdir().unwrap();
        assert!(!is_project_folder(folder.path()));

        std::fs::write(
            folder.path().join(PROJECT_CONFIG_FILE),
            "project_name: demo\n",
        )
        .unwrap();
        assert!(is_project_folder(folder.path()));
    }

    #[test]
    fn keeps_the_auth_secret_across_runs_of_a_project() {
        let folder = tempfile::tempdir().unwrap();
        let first = Launch::prepare(folder.path()).unwrap();
        let second = Launch::prepare(folder.path()).unwrap();

        assert_eq!(first.auth_secret().unwrap(), second.auth_secret().unwrap());
        assert_ne!(first.secret, second.secret);
        assert_ne!(first.port, first.fastapi_port);
    }

    #[test]
    fn signs_in_through_the_local_session_endpoint_with_the_run_secret() {
        let running = RunningProject {
            server_id: "project".into(),
            origin: Url::parse("http://127.0.0.1:5123").unwrap(),
            secret: "s3cret".into(),
            child: Command::new(if cfg!(windows) { "cmd" } else { "true" })
                .args(if cfg!(windows) {
                    vec!["/C", "exit"]
                } else {
                    vec![]
                })
                .spawn()
                .unwrap(),
        };

        assert_eq!(
            session_for(&running).sign_in_url.as_str(),
            "http://127.0.0.1:5123/api/desktop-auth/local-session?secret=s3cret"
        );
    }
}
