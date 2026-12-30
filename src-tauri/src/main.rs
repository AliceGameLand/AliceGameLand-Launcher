#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(all(target_os = "macos", not(target_arch = "aarch64")))]
compile_error!("macOS builds require Apple Silicon (aarch64-apple-darwin).");

mod about;
mod artifacts;
mod client_defaults;
mod auth;
mod discord;
mod distribution;
mod game;
mod instance_settings;
mod java;
mod minecraft;
mod preferences;
mod server_visibility;
mod server_list;
mod status;
mod updater;
mod validation_cache;
#[cfg(windows)]
mod wizard;

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{Mutex, RwLock},
    time::{SystemTime, UNIX_EPOCH},
};

use distribution::{Distribution, Server};
use preferences::{heap_megabytes, GameSettings, JavaOptions, Preferences, Settings};
use serde::{Deserialize, Serialize};
use server_visibility::Policy;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

struct Launcher {
    servers: RwLock<Vec<Server>>,
    preferences_path: PathBuf,
    preferences: Mutex<Preferences>,
    server_visibility: tokio::sync::Mutex<Option<Policy>>,
    login_receipt: Option<PathBuf>,
    verify_oauth: bool,
    hidden_games: Mutex<usize>,
}

impl Launcher {
    fn log_directory(&self) -> PathBuf {
        self.preferences_path.with_file_name("logs")
    }

    fn log(&self, message: &str) {
        static WRITER: Mutex<()> = Mutex::new(());
        let Ok(_writer) = WRITER.lock() else { return };
        let directory = self.log_directory();
        if fs::create_dir_all(&directory).is_err() {
            return;
        }
        let path = directory.join("launcher.log");
        if path.metadata().is_ok_and(|file| file.len() >= 512 * 1024) {
            let _ = fs::rename(&path, directory.join("launcher.previous.log"));
        }
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let time = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default();
            let _ = writeln!(file, "[{}] {message}", time.as_secs());
        }
    }

    async fn can_use_server(&self, profile_id: &str, server_id: &str) -> bool {
        let visibility = self.server_visibility.lock().await;
        Policy::allows_public_or_group(visibility.as_ref(), profile_id, server_id)
            && self
                .servers
                .read()
                .is_ok_and(|servers| servers.iter().any(|server| server.id == server_id))
    }

    fn server(&self, server_id: &str) -> Result<Server, String> {
        self.servers
            .read()
            .map_err(|_| "서버 목록을 읽지 못했어요.")?
            .iter()
            .find(|server| server.id == server_id)
            .cloned()
            .ok_or_else(|| "서버를 찾지 못했어요.".into())
    }

    fn data_directory(&self) -> Result<PathBuf, String> {
        self.preferences
            .lock()
            .map_err(|_| "런처 설정을 읽지 못했어요.")?
            .game_data_dir()
            .filter(|path| path.is_absolute())
            .map(std::path::Path::to_path_buf)
            .ok_or_else(|| "게임 데이터 폴더를 찾지 못했어요.".into())
    }

    async fn instance(&self, app: AppHandle, server_id: &str) -> Result<(Server, PathBuf), String> {
        let server = self.server(server_id)?;
        auth::account_profile(app)
            .await?
            .ok_or("Microsoft 계정에 로그인해 주세요.")?;
        let root = self.data_directory()?;
        let relative =
            instance_settings::directory(&root, &server.id).map_err(|error| error.to_string())?;
        let instance = root.join(relative);
        Ok((server, instance))
    }

    async fn mod_instance(&self, app: AppHandle, server_id: &str) -> Result<(Server, PathBuf), String> {
        let (server, instance) = self.instance(app, server_id).await?;
        let current =
            Distribution::local(&self.preferences_path.with_file_name("distribution.json"))
                .map_err(|_| "배포 목록을 읽지 못했어요.")?;
        let server = current
            .servers
            .into_iter()
            .find(|server| server.id == server_id)
            .unwrap_or(server);
        Ok((server, instance))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    version: String,
    updates_available: bool,
    servers: Vec<Server>,
    selected_server: Option<String>,
    visibility_unavailable: bool,
    show_alice_talk: bool,
}

#[tauri::command]
fn test_login_ready(
    launcher: State<'_, Launcher>,
    cancelled: Option<bool>,
) -> Result<bool, String> {
    let path = launcher
        .login_receipt
        .as_ref()
        .ok_or("Login verification is disabled")?;
    let cancelled_path = if cancelled.unwrap_or(false) {
        if !launcher.verify_oauth {
            return Err("OAuth verification is disabled".into());
        }
        Some(path.with_file_name("oauth-cancelled"))
    } else {
        None
    };
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(cancelled_path.as_ref().unwrap_or(path))
        .and_then(|mut receipt| receipt.write_all(b"ready\n"))
        .map_err(|error| error.to_string())?;
    Ok(launcher.verify_oauth)
}

#[tauri::command]
async fn launcher_snapshot(
    app: AppHandle,
    launcher: State<'_, Launcher>,
    refresh_visibility: Option<bool>,
) -> Result<Snapshot, String> {
    let profile = auth::account_profile(app.clone())
        .await?
        .ok_or("Microsoft 계정에 로그인해 주세요.")?;
    let mut visibility = launcher.server_visibility.lock().await;
    if refresh_visibility.unwrap_or(true) {
        let distribution_path = launcher.preferences_path.with_file_name("distribution.json");
        let refresh_distribution = tauri::async_runtime::spawn_blocking(move || {
            Distribution::refresh_for_home(&distribution_path)
        });
        let cache = launcher.preferences_path.with_file_name("server-visibility.json");
        let previous = visibility.clone();
        *visibility = tauri::async_runtime::spawn_blocking(move || Policy::refresh(&cache, previous))
            .await
            .map_err(|_| "서버 표시 설정을 불러오지 못했어요.")?;
        match refresh_distribution.await {
            Ok(Ok(distribution)) => {
                *launcher
                    .servers
                    .write()
                    .map_err(|_| "서버 목록을 갱신하지 못했어요.")? = distribution.servers;
            }
            _ => launcher.log("Could not refresh the server list"),
        }
    }
    let servers: Vec<Server> = launcher
        .servers
        .read()
        .map_err(|_| "서버 목록을 읽지 못했어요.")?
        .iter()
        .filter(|server| Policy::allows_public_or_group(visibility.as_ref(), &profile.id, &server.id))
        .cloned()
        .collect();
    let preferences = launcher
        .preferences
        .lock()
        .map_err(|error| error.to_string())?;
    let selected_server = preferences
        .selected_server
        .as_ref()
        .filter(|id| servers.iter().any(|server| &server.id == *id))
        .cloned();
    Ok(Snapshot {
        version: app.package_info().version.to_string(),
        updates_available: updater::available(),
        servers,
        selected_server,
        visibility_unavailable: visibility.is_none(),
        show_alice_talk: Policy::allows_public_or_group(visibility.as_ref(), &profile.id, "AliceTalk"),
    })
}

#[tauri::command]
async fn select_server(
    server_id: String,
    app: AppHandle,
    launcher: State<'_, Launcher>,
) -> Result<(), String> {
    let profile = auth::account_profile(app)
        .await?
        .ok_or("Microsoft 계정에 로그인해 주세요.")?;
    if !launcher.can_use_server(&profile.id, &server_id).await {
        return Err("이 계정에서 선택할 수 없는 서버예요.".into());
    }
    let mut preferences = launcher
        .preferences
        .lock()
        .map_err(|error| error.to_string())?;
    let previous = preferences.selected_server.replace(server_id);
    if let Err(error) = preferences.save(&launcher.preferences_path) {
        preferences.selected_server = previous;
        return Err(error.to_string());
    }
    Ok(())
}

#[tauri::command]
async fn server_status(
    server_id: String,
    launcher: State<'_, Launcher>,
) -> Result<Option<status::Players>, String> {
    let server = launcher.server(&server_id)?;
    Ok(status::query(&server.address).await)
}

#[tauri::command]
fn game_settings(launcher: State<'_, Launcher>) -> Result<Settings, String> {
    let preferences = launcher
        .preferences
        .lock()
        .map_err(|_| "런처 설정을 읽지 못했어요.")?;
    Ok(preferences.settings().clone())
}

#[tauri::command]
async fn choose_game_folder(
    window: tauri::WebviewWindow,
    launcher: State<'_, Launcher>,
) -> Result<Option<PathBuf>, String> {
    let current = launcher
        .preferences
        .lock()
        .map_err(|_| "런처 설정을 읽지 못했어요.")?
        .game_data_dir()
        .map(std::path::Path::to_path_buf);
    let mut picker = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("게임 폴더 선택");
    if let Some(current) = current.filter(|path| path.is_dir()) {
        picker = picker.set_directory(current);
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    picker.pick_folder(move |choice| {
        let _ = sender.send(choice);
    });
    receiver
        .await
        .map_err(|_| "폴더 선택 창을 열지 못했어요.")?
        .map(|choice| {
            choice
                .into_path()
                .map_err(|_| "게임 폴더 경로를 읽지 못했어요.".into())
        })
        .transpose()
}

#[tauri::command]
async fn choose_java_executable(
    window: tauri::WebviewWindow,
    current: Option<PathBuf>,
) -> Result<Option<PathBuf>, String> {
    let mut picker = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("Java 25 실행 파일 선택");
    if let Some(directory) = current
        .as_deref()
        .and_then(std::path::Path::parent)
        .filter(|path| path.is_dir())
    {
        picker = picker.set_directory(directory);
    }
    #[cfg(windows)]
    {
        picker = picker.add_filter("Java", &["exe"]);
    }
    let (sender, receiver) = tokio::sync::oneshot::channel();
    picker.pick_file(move |choice| {
        let _ = sender.send(choice);
    });
    let Some(choice) = receiver
        .await
        .map_err(|_| "파일 선택 창을 열지 못했어요.")?
    else {
        return Ok(None);
    };
    let path = choice
        .into_path()
        .map_err(|_| "Java 실행 파일 경로를 읽지 못했어요.")?;
    tauri::async_runtime::spawn_blocking(move || {
        java::validate_custom(&path)
            .map(Some)
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|_| "Java 실행 파일 확인이 중단됐어요.")?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JavaSettings {
    options: JavaOptions,
    executable: Option<PathBuf>,
    minimum_mib: u32,
    recommended_mib: u32,
    memory: Option<MemoryStatus>,
}

#[derive(Serialize)]
struct MemoryStatus {
    total: u64,
    available: u64,
}

#[tauri::command]
fn java_settings(server_id: String, launcher: State<'_, Launcher>) -> Result<JavaSettings, String> {
    let server = launcher.server(&server_id)?;
    let (_, options) = launcher
        .preferences
        .lock()
        .map_err(|_| "런처 설정을 읽지 못했어요.")?
        .launch_settings(&server_id);
    let executable = launcher
        .preferences_path
        .parent()
        .and_then(|path| java::cached_executable(&path.join("java")));
    let memory = sysinfo::System::new().ok().and_then(|mut system| {
        system.refresh_memory_specifics(sysinfo::MemoryRefreshKind::nothing().with_ram());
        let total = system.total_memory();
        (total > 0).then_some(MemoryStatus {
            total,
            available: system.available_memory(),
        })
    });
    Ok(JavaSettings {
        options,
        executable,
        minimum_mib: server.minimum_heap(),
        recommended_mib: server.recommended_heap(),
        memory,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JavaSettingsChange {
    server_id: String,
    options: JavaOptions,
}

#[tauri::command]
fn save_game_settings(
    settings: GameSettings,
    java: Option<JavaSettingsChange>,
    data_directory: Option<PathBuf>,
    hide_launcher_while_playing: bool,
    launcher: State<'_, Launcher>,
) -> Result<(), String> {
    if [settings.res_width, settings.res_height]
        .iter()
        .any(|dimension| !matches!(dimension, Some(1..=65535)))
    {
        return Err("가로와 세로 해상도를 올바르게 입력해 주세요.".into());
    }
    let java = match java {
        Some(change) => {
            let server = launcher.server(&change.server_id)?;
            let (min, max) = change.options.effective_heap(server.recommended_heap());
            let (min, max) = (heap_megabytes(&min), heap_megabytes(&max));
            if !matches!((min, max), (Some(min), Some(max)) if min > 0 && max >= min) {
                return Err("Java 최소 메모리가 최대 메모리를 넘지 않게 설정해 주세요.".into());
            }
            if change
                .options
                .jvm_options
                .iter()
                .flatten()
                .any(|arg| arg.is_empty() || arg.contains('\0'))
            {
                return Err("Java 실행 옵션을 확인해 주세요.".into());
            }
            Some((change.server_id, change.options))
        }
        None => None,
    };
    if data_directory
        .as_ref()
        .is_some_and(|path| !path.is_absolute() || !path.is_dir())
    {
        return Err("선택한 게임 폴더에 접근할 수 없어요.".into());
    }
    let mut preferences = launcher
        .preferences
        .lock()
        .map_err(|_| "런처 설정을 읽지 못했어요.")?;
    preferences
        .update_game_settings(
            settings,
            java,
            data_directory,
            hide_launcher_while_playing,
            &launcher.preferences_path,
        )
        .map_err(|_| "게임 설정을 저장하지 못했어요.".into())
}

#[tauri::command]
fn open_game_folder(launcher: State<'_, Launcher>) -> Result<(), String> {
    open_folder(launcher.data_directory()?)
}

#[tauri::command]
fn open_launcher_logs(launcher: State<'_, Launcher>) -> Result<(), String> {
    open_folder(launcher.log_directory())
}

#[tauri::command]
async fn mod_settings(
    app: AppHandle,
    server_id: String,
    launcher: State<'_, Launcher>,
) -> Result<instance_settings::ModSettings, String> {
    let (server, instance) = launcher.mod_instance(app, &server_id).await?;
    instance_settings::ModSettings::load(&server, &instance)
        .map_err(|_| "모드 폴더를 읽지 못했어요.".into())
}

#[tauri::command]
async fn change_local_mod(
    app: AppHandle,
    server_id: String,
    file: PathBuf,
    action: instance_settings::LocalModAction,
    launcher: State<'_, Launcher>,
) -> Result<Option<PathBuf>, String> {
    let (server, instance) = launcher.mod_instance(app, &server_id).await?;
    tauri::async_runtime::spawn_blocking(move || {
        instance_settings::change_local_mod(&server, &instance, &file, action)
    })
    .await
    .map_err(|_| "개인 모드 변경이 중단됐어요.")?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn open_instance_folder(
    app: AppHandle,
    server_id: String,
    folder: instance_settings::InstanceFolder,
    launcher: State<'_, Launcher>,
) -> Result<(), String> {
    let (_, instance) = launcher.instance(app, &server_id).await?;
    open_folder(instance.join(folder.name()))
}

#[tauri::command]
async fn select_shaderpack(
    app: AppHandle,
    server_id: String,
    shader: Option<String>,
    launcher: State<'_, Launcher>,
) -> Result<(), String> {
    let (_, instance) = launcher.instance(app, &server_id).await?;
    instance_settings::select_shader(&instance, shader.as_deref())
        .map_err(|_| "Iris 셰이더 설정을 저장하지 못했어요.".into())
}

fn open_folder(path: PathBuf) -> Result<(), String> {
    fs::create_dir_all(&path).map_err(|_| "폴더를 만들지 못했어요.")?;
    let opener = if cfg!(windows) {
        "explorer.exe"
    } else {
        "/usr/bin/open"
    };
    let mut process = std::process::Command::new(opener)
        .arg(path)
        .spawn()
        .map_err(|_| "폴더를 열지 못했어요.")?;
    std::thread::spawn(move || {
        let _ = process.wait();
    });
    Ok(())
}

fn set_game_window_hidden(app: &AppHandle, hidden: bool) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        // Keep the window hidden until the last game that hid it has exited.
        let launcher = handle.state::<Launcher>();
        let Ok(mut count) = launcher.hidden_games.lock() else {
            return;
        };
        let previous = *count;
        *count = if hidden {
            previous + 1
        } else {
            previous.saturating_sub(1)
        };
        match (previous, *count) {
            (0, 1) => {
                let _ = window.hide();
            }
            (1, 0) => {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            _ => {}
        }
    });
}

#[tauri::command]
async fn play_server(
    server_id: String,
    progress: tauri::ipc::Channel<artifacts::LaunchProgress>,
    app: AppHandle,
    launcher: State<'_, Launcher>,
) -> Result<u32, String> {
    // Hold a read guard until the process exits, including detached sessions.
    let session_guard = updater::GAME_SESSIONS
        .try_read()
        .map_err(|_| "런처 업데이트를 마친 뒤 게임을 실행해 주세요.")?;
    launcher.log("Game launch requested");
    let profile = auth::account_profile(app.clone())
        .await
        .inspect_err(|_| launcher.log("Could not load the Minecraft account"))?
        .ok_or("Microsoft 계정에 로그인해 주세요.")?;
    if !launcher.can_use_server(&profile.id, &server_id).await {
        return Err("이 계정에서 실행할 수 없는 서버예요.".into());
    }
    let (launch, hide_launcher) = {
        let profile = launcher
            .preferences_path
            .parent()
            .ok_or("런처 프로필 경로를 찾지 못했어요.")?
            .to_path_buf();
        let preferences = launcher
            .preferences
            .lock()
            .map_err(|_| "런처 설정을 읽지 못했어요.")?;
        let root = preferences
            .game_data_dir()
            .ok_or("게임 데이터 폴더를 찾지 못했어요.")?
            .to_path_buf();
        let (settings, java_options) = preferences.launch_settings(&server_id);
        let launch = game::Launch {
            profile,
            root,
            server_id,
            launcher_version: app.package_info().version.to_string(),
            settings,
            java_options,
        };
        (launch, preferences.hide_launcher_while_playing())
    };
    let _ = progress.send(artifacts::LaunchProgress::Status {
        message: "Minecraft 계정 확인 중",
    });
    let session = auth::game_session(&app, &profile.id)
        .await
        .inspect_err(|_| launcher.log("Could not create the Minecraft session"))?;
    if !launcher
        .can_use_server(&session.profile.id, &launch.server_id)
        .await
    {
        return Err("이 계정에서 실행할 수 없는 서버예요.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        game::play(launch, session, progress, move |event| {
            let _session = &session_guard;
            let launcher = app.state::<Launcher>();
            match event {
                game::ProcessEvent::Started => {
                    if hide_launcher {
                        set_game_window_hidden(&app, true);
                    }
                    launcher.log("Minecraft process started");
                }
                game::ProcessEvent::Exited(status) => {
                    if hide_launcher {
                        set_game_window_hidden(&app, false);
                    }
                    match status {
                        Some(status) => launcher.log(&format!("Minecraft exited ({status})")),
                        None => launcher.log("Minecraft exit status unavailable"),
                    }
                }
            }
        })
    })
    .await
    .inspect_err(|_| launcher.log("Game launch task interrupted"))
    .map_err(|_| "게임 준비가 중단됐어요.")?
    .inspect_err(|_| launcher.log("Could not prepare or start Minecraft"))
    .map_err(|error| error.to_string())
}
fn test_profile() -> std::io::Result<Option<PathBuf>> {
    let Some(path) = std::env::var_os("ALICE_TAURI_TEST_PROFILE").map(PathBuf::from) else {
        return Ok(None);
    };
    if path.is_absolute() && path.is_dir() {
        Ok(Some(path))
    } else {
        Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Test profile must be an existing absolute directory",
        ))
    }
}

fn main() {
    let context = tauri::generate_context!();
    #[cfg(windows)]
    match wizard::Mode::from_args() {
        Ok(Some(mode)) => return wizard::run(context, mode),
        Ok(None) => {}
        Err(_) => std::process::exit(2),
    }
    #[cfg(windows)]
    {
        use windows::{core::w, Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID};
        // Use the same stable identity as the installed Windows shortcuts.
        let _ = unsafe {
            SetCurrentProcessExplicitAppUserModelID(w!(
                "kr.dreamcraft.alicegameland.launcher.tauri-preview"
            ))
        };
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updater::Updates::default())
        .setup(|app| {
            let test_profile = test_profile()?;
            #[cfg(windows)]
            if test_profile.is_none() {
                wizard::clear_legacy_updater_cache();
            }
            let login_mode = std::env::var_os("ALICE_TAURI_VERIFY_LOGIN");
            let login_receipt = test_profile
                .as_ref()
                .filter(|_| login_mode.is_some())
                .map(|profile| profile.join("login-ready"));
            let verify_login = login_receipt.is_some();
            let verify_oauth =
                verify_login && login_mode.as_deref() == Some(std::ffi::OsStr::new("oauth"));
            let (profile, data_root) = match test_profile {
                Some(path) => (path.clone(), path),
                None => (app.path().app_data_dir()?, app.path().data_dir()?),
            };
            let preferences_path = profile.join("preferences.json");
            let distribution = Distribution::local(&profile.join("distribution.json"))
                .map_err(std::io::Error::other)?;
            let preferences = Preferences::load(&preferences_path, &data_root)?;
            let launcher = Launcher {
                servers: RwLock::new(distribution.servers),
                preferences_path,
                preferences: Mutex::new(preferences),
                server_visibility: tokio::sync::Mutex::new(None),
                login_receipt,
                verify_oauth,
                hidden_games: Mutex::new(0),
            };
            launcher.log(&format!("Launcher {} started", app.package_info().version));
            app.manage(launcher);
            let mut window =
                tauri::WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?;
            #[cfg(windows)]
            if std::env::args_os().nth(1).is_some_and(|arg| arg == "--alice-updated") {
                window = window.initialization_script("window.aliceUpdated = true;");
                app.state::<Launcher>().log("Resumed after automatic update");
            }
            if verify_login {
                window = window.initialization_script(include_str!("test_login_ready.js"));
                #[cfg(target_os = "macos")]
                {
                    window = window.incognito(true);
                }
            }
            window.build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            launcher_snapshot,
            test_login_ready,
            select_server,
            server_status,
            about::authentication_status,
            about::open_project_page,
            updater::check_launcher_update,
            updater::install_launcher_update,
            play_server,
            game_settings,
            choose_game_folder,
            choose_java_executable,
            java_settings,
            save_game_settings,
            open_game_folder,
            open_launcher_logs,
            mod_settings,
            change_local_mod,
            open_instance_folder,
            select_shaderpack,
            auth::microsoft_sign_out,
            auth::account_profile,
            auth::list_accounts,
            auth::select_account,
            auth::account_avatar,
            auth::account_appearance_preview,
            auth::account_public_appearance,
            auth::account_appearance,
            auth::appearance_texture,
            auth::change_account_skin,
            auth::change_account_cape,
            auth::microsoft_sign_in
        ])
        .build(context)
        .expect("failed to start AliceGameLand")
        .run(|_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                game::stop_attached();
            }
        });
}
