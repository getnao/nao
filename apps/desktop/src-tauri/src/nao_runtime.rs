use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use sha2::{Digest, Sha256};

/// The nao release that first runs as a desktop local project (`--host`, `--no-browser`, local sign-in).
pub const NAO_CORE_REQUIREMENT: &str = "nao-core>=0.4.12";
/// Installs another `nao-core` instead, such as a wheel built from this repository: `cd cli && uv run build.py`.
const NAO_CORE_OVERRIDE_ENV: &str = "NAO_DESKTOP_NAO_CORE";
const PYTHON_VERSION: &str = "3.12";
const UV_VERSION: &str = "0.13.8";
const DOWNLOAD_CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const ERROR_TAIL_LINES: usize = 12;

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error("nao can't run locally on this kind of computer yet.")]
    UnsupportedPlatform,
    #[error("Downloading uv failed: {0}")]
    Download(String),
    #[error("The uv download didn't match its checksum.")]
    Checksum,
    #[error("Installing nao failed: {0}")]
    Install(String),
}

/// nao for local projects, installed inside the app's data folder: a pinned uv, the Python uv
/// manages and a virtual environment with `nao-core`. Nothing else on the computer changes.
pub struct NaoRuntime {
    root: PathBuf,
    requirement: String,
}

impl NaoRuntime {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            root: data_dir.join("runtime"),
            requirement: std::env::var(NAO_CORE_OVERRIDE_ENV)
                .unwrap_or_else(|_| NAO_CORE_REQUIREMENT.to_string()),
        }
    }

    pub fn nao_executable(&self) -> PathBuf {
        if cfg!(windows) {
            self.venv().join("Scripts").join("nao.exe")
        } else {
            self.venv().join("bin").join("nao")
        }
    }

    pub fn is_installed(&self) -> bool {
        self.nao_executable().exists()
            && std::fs::read_to_string(self.marker()).ok().as_deref()
                == Some(self.requirement.as_str())
    }

    /// Downloads and installs what is missing. The first run takes a minute; later runs only
    /// reinstall `nao-core` when the app asks for another version.
    pub async fn install(&self) -> Result<(), RuntimeError> {
        if !self.uv().exists() {
            self.download_uv().await?;
        }
        let uv = self.uv();
        let venv = self.venv();
        let requirement = self.requirement.clone();
        let environment = self.uv_environment();
        tauri::async_runtime::spawn_blocking(move || {
            run_uv(&uv, &environment, &venv_args(&venv))?;
            run_uv(&uv, &environment, &install_args(&venv, &requirement))
        })
        .await
        .map_err(|error| RuntimeError::Install(error.to_string()))??;
        std::fs::write(self.marker(), &self.requirement)
            .map_err(|error| RuntimeError::Install(error.to_string()))
    }

    async fn download_uv(&self) -> Result<(), RuntimeError> {
        let archive = uv_archive().ok_or(RuntimeError::UnsupportedPlatform)?;
        let url = format!(
            "https://github.com/astral-sh/uv/releases/download/{UV_VERSION}/{}",
            archive.name
        );
        let bytes = download(&url).await?;
        if !matches_sha256(&bytes, archive.sha256) {
            return Err(RuntimeError::Checksum);
        }

        let unpack_dir = self.root.join("uv-download");
        let _ = std::fs::remove_dir_all(&unpack_dir);
        std::fs::create_dir_all(&unpack_dir).map_err(download_error)?;
        let archive_path = unpack_dir.join(archive.name);
        std::fs::write(&archive_path, &bytes).map_err(download_error)?;
        extract(&archive_path, &unpack_dir)?;

        let uv = find_file(&unpack_dir, uv_file_name())
            .ok_or_else(|| RuntimeError::Download("uv is missing from the archive".into()))?;
        std::fs::create_dir_all(self.uv().parent().expect("uv lives in a folder"))
            .map_err(download_error)?;
        std::fs::rename(uv, self.uv()).map_err(download_error)?;
        let _ = std::fs::remove_dir_all(&unpack_dir);
        Ok(())
    }

    /// Lets `nao` and the uv it runs use the app's uv, Python and cache, as the install did.
    pub fn uv_environment(&self) -> Vec<(&'static str, OsString)> {
        let uv_dir = self
            .uv()
            .parent()
            .expect("uv lives in a folder")
            .to_path_buf();
        let path = std::env::var_os("PATH").unwrap_or_default();
        let path =
            std::env::join_paths(std::iter::once(uv_dir).chain(std::env::split_paths(&path)))
                .unwrap_or(path);
        vec![
            ("UV_PYTHON_INSTALL_DIR", self.root.join("python").into()),
            ("UV_CACHE_DIR", self.root.join("cache").into()),
            ("UV_NO_CONFIG", "1".into()),
            ("PATH", path),
        ]
    }

    fn uv(&self) -> PathBuf {
        self.root.join("uv").join(uv_file_name())
    }

    fn venv(&self) -> PathBuf {
        self.root.join("venv")
    }

    fn marker(&self) -> PathBuf {
        self.root.join("installed-requirement.txt")
    }
}

struct UvArchive {
    name: &'static str,
    sha256: &'static str,
}

fn uv_archive() -> Option<UvArchive> {
    let (name, sha256) = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => (
            "uv-aarch64-apple-darwin.tar.gz",
            "6b71028a6b904f2ae3340ef52e595512de807d06c0a20eaef2f692581b246558",
        ),
        ("macos", "x86_64") => (
            "uv-x86_64-apple-darwin.tar.gz",
            "a04c2ffeac28b2003a2c13caf538ab425fcd7def3e4a41571f4a8fb370a66af3",
        ),
        ("linux", "x86_64") => (
            "uv-x86_64-unknown-linux-gnu.tar.gz",
            "5acfd9177cfecf0bf87578f059728215ccc884388988f55f7a65041b57387d91",
        ),
        ("linux", "aarch64") => (
            "uv-aarch64-unknown-linux-gnu.tar.gz",
            "74f2f5c6024d397481db228db8fc25eed420db192243f88438c118e7e013e585",
        ),
        ("windows", "x86_64") => (
            "uv-x86_64-pc-windows-msvc.zip",
            "529e78a9cec6cd7e3e014f7ecd8bda0c113969d4ed0f2efeedb85c30943325b8",
        ),
        _ => return None,
    };
    Some(UvArchive { name, sha256 })
}

fn venv_args(venv: &Path) -> Vec<String> {
    vec![
        "venv".into(),
        "--allow-existing".into(),
        "--managed-python".into(),
        "--python".into(),
        PYTHON_VERSION.into(),
        venv.display().to_string(),
    ]
}

fn install_args(venv: &Path, requirement: &str) -> Vec<String> {
    vec![
        "pip".into(),
        "install".into(),
        "--upgrade".into(),
        "--python".into(),
        venv.display().to_string(),
        requirement.into(),
    ]
}

fn run_uv(
    uv: &Path,
    environment: &[(&str, OsString)],
    args: &[String],
) -> Result<(), RuntimeError> {
    let output = Command::new(uv)
        .args(args)
        .envs(environment.iter().map(|(key, value)| (key, value)))
        .env_remove("VIRTUAL_ENV")
        .output()
        .map_err(|error| RuntimeError::Install(error.to_string()))?;
    if output.status.success() {
        return Ok(());
    }
    Err(RuntimeError::Install(last_lines(
        &String::from_utf8_lossy(&output.stderr),
        ERROR_TAIL_LINES,
    )))
}

async fn download(url: &str) -> Result<Vec<u8>, RuntimeError> {
    let client = reqwest::Client::builder()
        .connect_timeout(DOWNLOAD_CONNECT_TIMEOUT)
        .user_agent(concat!("nao-desktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(download_error)?;
    let response = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(download_error)?;
    Ok(response.bytes().await.map_err(download_error)?.to_vec())
}

/// `tar` ships with macOS, Linux and Windows 10+, where it also reads zip archives.
fn extract(archive: &Path, into: &Path) -> Result<(), RuntimeError> {
    let status = Command::new("tar")
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(into)
        .status()
        .map_err(download_error)?;
    if status.success() {
        Ok(())
    } else {
        Err(RuntimeError::Download(
            "the uv archive couldn't be unpacked".into(),
        ))
    }
}

fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
    std::fs::read_dir(dir).ok()?.flatten().find_map(|entry| {
        let path = entry.path();
        if path.is_dir() {
            find_file(&path, name)
        } else {
            (entry.file_name() == name).then_some(path)
        }
    })
}

fn uv_file_name() -> &'static str {
    if cfg!(windows) {
        "uv.exe"
    } else {
        "uv"
    }
}

fn matches_sha256(bytes: &[u8], expected: &str) -> bool {
    let digest = Sha256::digest(bytes);
    let actual: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    actual == expected
}

fn last_lines(text: &str, count: usize) -> String {
    let lines: Vec<&str> = text.trim_end().lines().collect();
    lines[lines.len().saturating_sub(count)..].join("\n")
}

fn download_error(error: impl std::fmt::Display) -> RuntimeError {
    RuntimeError::Download(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_a_uv_build_for_every_platform_the_app_ships_on() {
        let archive = uv_archive().expect("the test machine is a supported platform");
        assert_eq!(archive.sha256.len(), 64);
        assert!(archive.name.starts_with("uv-"));
    }

    #[test]
    fn checks_downloads_against_their_sha256() {
        let empty = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
        assert!(matches_sha256(b"", empty));
        assert!(!matches_sha256(b"tampered", empty));
    }

    #[test]
    fn needs_a_reinstall_when_the_app_asks_for_another_nao_version() {
        let data_dir = tempfile::tempdir().unwrap();
        let runtime = NaoRuntime {
            root: data_dir.path().join("runtime"),
            requirement: "nao-core>=0.4.12".into(),
        };
        std::fs::create_dir_all(runtime.nao_executable().parent().unwrap()).unwrap();
        std::fs::write(runtime.nao_executable(), "").unwrap();
        assert!(!runtime.is_installed());

        std::fs::write(runtime.marker(), "nao-core>=0.4.11").unwrap();
        assert!(!runtime.is_installed());

        std::fs::write(runtime.marker(), "nao-core>=0.4.12").unwrap();
        assert!(runtime.is_installed());
    }

    #[test]
    fn keeps_the_end_of_long_error_output() {
        let output = (1..=20)
            .map(|line| format!("line {line}\n"))
            .collect::<String>();
        assert_eq!(last_lines(&output, 2), "line 19\nline 20");
    }
}
