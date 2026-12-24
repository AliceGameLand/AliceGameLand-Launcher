use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use reqwest::{Client, RequestBuilder, Url};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::sync::oneshot;

mod accounts;
mod skin;

use accounts::{compact_uuid, with_store, Account, AccountStore};

const IDENTITY_ORIGIN: &str = "https://login.microsoftonline.com";
const REDIRECT: &str = "https://login.microsoftonline.com/common/oauth2/nativeclient";
const TOKEN_ENDPOINT: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const SCOPE: &str = "XboxLive.signin offline_access";
const WINDOW_LABEL: &str = "microsoft-login";
const CLIENT_CONFIG: &str = include_str!("../../app/assets/config/auth.json");
static LOGIN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

type Result<T> = std::result::Result<T, String>;
type LoginCallback = Arc<Mutex<Option<oneshot::Sender<Result<String>>>>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClientConfig {
    azure_client_id: String,
}

#[derive(Deserialize, Serialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub(crate) skins: Vec<ProfileSkin>,
}

#[derive(Deserialize, Serialize)]
pub(crate) struct ProfileSkin {
    state: String,
    url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    variant: Option<String>,
}

pub struct GameSession {
    pub profile: Profile,
    pub access_token: String,
    pub client_id: String,
    pub xuid: Option<String>,
}

#[derive(Deserialize)]
struct ServiceProfile {
    #[serde(flatten)]
    profile: Profile,
    #[serde(default)]
    capes: Vec<skin::ServiceCape>,
}

#[derive(Deserialize, Serialize)]
struct SavedAccount {
    profile: Profile,
    refresh_token: String,
}

#[derive(Deserialize)]
struct MicrosoftToken {
    access_token: String,
    refresh_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct XboxToken {
    token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct XstsToken {
    token: String,
    display_claims: DisplayClaims,
}

#[derive(Deserialize)]
struct DisplayClaims {
    xui: Vec<UserClaim>,
}

#[derive(Deserialize)]
struct UserClaim {
    uhs: String,
    xid: Option<String>,
}

#[derive(Deserialize)]
struct MinecraftToken {
    access_token: String,
}

fn random_parameter() -> Result<String> {
    let mut random = [0; 32];
    getrandom::fill(&mut random).map_err(|_| "로그인 보안 값을 생성하지 못했어요.")?;
    Ok(URL_SAFE_NO_PAD.encode(random))
}

fn handle_redirect(url: &Url, expected_state: &str) -> Option<Result<String>> {
    if url.origin().ascii_serialization() != IDENTITY_ORIGIN
        || url.path() != "/common/oauth2/nativeclient"
    {
        return None;
    }

    let mut state = None;
    let mut code = None;
    for (key, value) in url.query_pairs() {
        let destination = match key.as_ref() {
            "state" => &mut state,
            "code" => &mut code,
            _ => continue,
        };
        if destination.replace(value.into_owned()).is_some() {
            return Some(Err("로그인 응답이 올바르지 않아요.".into()));
        }
    }

    if state.as_deref() != Some(expected_state) {
        return Some(Err("로그인 요청을 확인하지 못했어요.".into()));
    }
    Some(
        code.filter(|value| !value.is_empty())
            .ok_or_else(|| "Microsoft 로그인이 완료되지 않았어요.".into()),
    )
}

fn send_once(callback: &LoginCallback, result: Result<String>) {
    if let Ok(mut pending) = callback.lock() {
        if let Some(sender) = pending.take() {
            let _ = sender.send(result);
        }
    }
}

async fn authorize(app: &AppHandle, client_id: &str) -> Result<(String, String)> {
    let state = random_parameter()?;
    let verifier = random_parameter()?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse("https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize")
        .map_err(|_| "로그인 주소가 올바르지 않아요.")?;
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id),
        ("response_type", "code"),
        ("response_mode", "query"),
        ("redirect_uri", REDIRECT),
        ("scope", SCOPE),
        ("prompt", "select_account"),
        ("state", &state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
    ]);

    let (sender, receiver) = oneshot::channel();
    let callback = Arc::new(Mutex::new(Some(sender)));
    let navigation = Arc::clone(&callback);
    // This remote window has no launcher capability or access to account storage.
    let mut window = WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::External(url))
        .title("Microsoft 로그인")
        .inner_size(520.0, 600.0)
        .incognito(true)
        .on_navigation(move |url| {
            if let Some(result) = handle_redirect(url, &state) {
                send_once(&navigation, result);
                return false;
            }
            url.scheme() == "https"
        });
    let test_page_loaded = if app.state::<crate::Launcher>().verify_oauth {
        let loaded = Arc::new(tokio::sync::Notify::new());
        let page = Arc::clone(&loaded);
        window = window.on_page_load(move |_, event| {
            if event.event() == tauri::webview::PageLoadEvent::Finished
                && event.url().scheme() == "https"
                && event.url().host_str() == Some("login.live.com")
            {
                page.notify_one();
            }
        });
        Some(loaded)
    } else {
        None
    };
    let window = window
        .build()
        .map_err(|_| "Microsoft 로그인 창을 열지 못했어요.")?;
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            send_once(&callback, Err("Microsoft 로그인 창이 닫혔어요.".into()));
        }
    });
    if let Some(loaded) = test_page_loaded {
        let result = tokio::time::timeout(Duration::from_secs(30), loaded.notified()).await;
        let _ = window.destroy();
        result.map_err(|_| "Microsoft 로그인 페이지를 확인하지 못했어요.")?;
    }
    let response = tokio::time::timeout(Duration::from_secs(600), receiver).await;
    if app.get_webview_window(WINDOW_LABEL).is_some() {
        let _ = window.destroy();
    }
    let code = response
        .map_err(|_| "Microsoft 로그인 시간이 초과됐어요.")?
        .map_err(|_| "Microsoft 로그인이 중단됐어요.")??;
    Ok((code, verifier))
}

async fn read_response<T: DeserializeOwned>(request: RequestBuilder, stage: &str) -> Result<T> {
    let response = request
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|_| format!("{stage} 요청에 연결하지 못했어요."))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("{stage}에 실패했어요. (HTTP {})", status.as_u16()));
    }
    response
        .json()
        .await
        .map_err(|_| format!("{stage} 응답이 올바르지 않아요."))
}

fn login_client() -> Result<Client> {
    Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "로그인 네트워크를 준비하지 못했어요.".into())
}

fn client_id() -> Result<String> {
    let config: ClientConfig = serde_json::from_str(CLIENT_CONFIG)
        .map_err(|_| "Microsoft 로그인 설정을 읽지 못했어요.")?;
    Ok(std::env::var("ALICE_MS_CLIENT_ID").unwrap_or(config.azure_client_id))
}

async fn exchange(
    client: &Client,
    client_id: String,
    microsoft_access_token: &str,
) -> Result<(GameSession, Vec<skin::Cape>)> {
    let xbox: XboxToken = read_response(
        client.post("https://user.auth.xboxlive.com/user/authenticate").json(&json!({
            "Properties": {"AuthMethod":"RPS", "SiteName":"user.auth.xboxlive.com", "RpsTicket":format!("d={microsoft_access_token}")},
            "RelyingParty":"http://auth.xboxlive.com", "TokenType":"JWT"
        })),
        "Xbox Live 인증",
    ).await?;
    let xsts: XstsToken = read_response(
        client
            .post("https://xsts.auth.xboxlive.com/xsts/authorize")
            .json(&json!({
                "Properties": {"SandboxId":"RETAIL", "UserTokens":[xbox.token]},
                "RelyingParty":"rp://api.minecraftservices.com/", "TokenType":"JWT"
            })),
        "Xbox 보안 토큰 확인",
    )
    .await?;
    let claim = xsts
        .display_claims
        .xui
        .first()
        .ok_or("Xbox 사용자 정보를 확인하지 못했어요.")?;
    let minecraft: MinecraftToken = read_response(
        client
            .post("https://api.minecraftservices.com/authentication/login_with_xbox")
            .json(&json!({
                "identityToken":format!("XBL3.0 x={};{}", claim.uhs, xsts.token)
            })),
        "Minecraft 인증",
    )
    .await?;
    let appearance: ServiceProfile = read_response(
        client
            .get("https://api.minecraftservices.com/minecraft/profile")
            .bearer_auth(&minecraft.access_token),
        "Minecraft 프로필 확인",
    )
    .await?;
    let session = GameSession {
        profile: appearance.profile,
        access_token: minecraft.access_token,
        xuid: claim.xid.clone(),
        client_id,
    };
    Ok((
        session,
        appearance.capes.into_iter().map(skin::Cape::from).collect(),
    ))
}

#[tauri::command]
pub async fn account_profile(app: AppHandle) -> Result<Option<Profile>> {
    let _login = LOGIN.lock().await;
    Ok(with_store(&app, AccountStore::selected).await?.map(|account| account.profile))
}

#[tauri::command]
pub async fn list_accounts(app: AppHandle) -> Result<Vec<Account>> {
    let _login = LOGIN.lock().await;
    with_store(&app, AccountStore::list).await
}

#[tauri::command]
pub async fn select_account(app: AppHandle, account_id: String) -> Result<Profile> {
    let _login = LOGIN.try_lock().map_err(|_| "Microsoft 계정을 확인 중이에요.")?;
    with_store(&app, move |store| store.select(&account_id)).await
}

async fn fetch_avatar(id: &str) -> Result<String> {
    if !(32..=64).contains(&id.len()) || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("스킨 식별자가 올바르지 않아요.".into());
    }
    let mut response = login_client()?
        .get(format!("https://mc-heads.net/head/{id}/48"))
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|_| "스킨 이미지를 받지 못했어요.")?;
    let mut png = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "스킨 이미지를 받지 못했어요.")?
    {
        if png.len() + chunk.len() > 64 * 1024 {
            return Err("스킨 이미지가 너무 커요.".into());
        }
        png.extend_from_slice(&chunk);
    }
    if !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("스킨 이미지 형식이 올바르지 않아요.".into());
    }
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(png)))
}

#[tauri::command]
pub async fn account_avatar(app: AppHandle, account_id: String) -> Result<String> {
    let profile = with_store(&app, move |store| store.account(&account_id))
        .await?
        .profile;
    if let Some(texture) = profile
        .skins
        .iter()
        .filter(|skin| skin.state == "ACTIVE")
        .find_map(|skin| skin::texture_id(&skin.url))
    {
        if let Ok(avatar) = fetch_avatar(texture).await {
            return Ok(avatar);
        }
    }
    fetch_avatar(&profile.id.replace('-', "")).await
}

#[tauri::command]
pub async fn microsoft_sign_in(app: AppHandle) -> Result<Profile> {
    let _login = LOGIN
        .try_lock()
        .map_err(|_| "이미 Microsoft 로그인이 진행 중이에요.")?;
    let client_id = client_id()?;
    let (code, verifier) = authorize(&app, &client_id).await?;
    let client = login_client()?;
    let microsoft: MicrosoftToken = read_response(
        client.post(TOKEN_ENDPOINT).form(&[
            ("grant_type", "authorization_code"),
            ("client_id", client_id.as_str()),
            ("code", &code),
            ("code_verifier", &verifier),
            ("redirect_uri", REDIRECT),
            ("scope", SCOPE),
        ]),
        "Microsoft 인증",
    )
    .await?;
    let (session, capes) = exchange(&client, client_id, &microsoft.access_token).await?;
    with_store(&app, move |store| {
        let profile = store.save(SavedAccount {
            profile: session.profile,
            refresh_token: microsoft.refresh_token,
        })?;
        let _ = store.save_capes(&profile.id, &capes);
        Ok(profile)
    })
    .await
}

#[tauri::command]
pub async fn microsoft_sign_out(app: AppHandle, account_id: String) -> Result<Option<Profile>> {
    let _login = LOGIN.try_lock().map_err(|_| "Microsoft 계정을 확인 중이에요.")?;
    with_store(&app, move |store| store.remove(&account_id)).await
}

pub async fn game_session(app: &AppHandle, expected_profile: &str) -> Result<GameSession> {
    let _login = LOGIN
        .try_lock()
        .map_err(|_| "이미 Microsoft 로그인이 진행 중이에요.")?;
    let account = with_store(app, AccountStore::selected).await?
        .ok_or("Microsoft 계정에 로그인해 주세요.")?;
    if account.profile.id != expected_profile {
        return Err("선택된 계정이 바뀌었어요. 다시 실행해 주세요.".into());
    }
    let client = login_client()?;
    refresh_session(app, &client, account, expected_profile)
        .await
        .map(|(session, _)| session)
}

#[tauri::command]
pub async fn account_appearance_preview(
    app: AppHandle,
    account_id: String,
) -> Result<skin::AppearancePreview> {
    with_store(&app, move |store| {
        let account = store.account(&account_id)?;
        Ok(skin::AppearancePreview {
            skin: skin::CurrentSkin::from_profile(&account.profile),
            capes: store.cached_capes(&account.profile.id),
        })
    })
    .await
}

#[tauri::command]
pub async fn account_public_appearance(
    app: AppHandle,
    account_id: String,
) -> Result<skin::PublicAppearance> {
    let account = with_store(&app, move |store| store.account(&account_id)).await?;
    skin::public_preview(&account.profile.id).await
}

#[tauri::command]
pub async fn account_appearance(app: AppHandle, account_id: String) -> Result<skin::Appearance> {
    let _login = LOGIN
        .try_lock()
        .map_err(|_| "Microsoft 계정을 확인 중이에요. 잠시 후 다시 시도해 주세요.")?;
    let client = login_client()?;
    let account = with_store(&app, move |store| store.account(&account_id)).await?;
    let saved_skin = skin::CurrentSkin::from_profile(&account.profile);
    let expected = account.profile.id.clone();
    let (session, capes) = refresh_session(&app, &client, account, &expected).await?;
    let appearance = skin::Appearance::new(&session.profile, capes);
    if appearance.skin != saved_skin {
        cache_profile_skins(&app, session.profile).await;
    }
    Ok(appearance)
}

#[tauri::command]
pub async fn appearance_texture(texture: String) -> Result<String> {
    skin::fetch_texture(&texture).await
}

#[tauri::command]
pub async fn change_account_cape(
    app: AppHandle,
    account_id: String,
    cape_id: Option<String>,
) -> Result<()> {
    let _login = LOGIN
        .try_lock()
        .map_err(|_| "Microsoft 계정을 확인 중이에요. 잠시 후 다시 시도해 주세요.")?;
    let client = login_client()?;
    let (session, mut capes) = appearance_session(&app, &client, account_id).await?;
    let cape = skin::owned_cape(&capes, cape_id.as_deref())?;
    skin::change_cape(&client, &session.access_token, cape).await?;
    for cape in &mut capes {
        cape.active = Some(cape.id.as_str()) == cape_id.as_deref();
    }
    cache_capes(&app, &session.profile.id, &capes).await;
    Ok(())
}

#[tauri::command]
pub async fn change_account_skin(
    app: AppHandle,
    account_id: String,
    png: Vec<u8>,
    variant: skin::Model,
) -> Result<()> {
    skin::validate(&png, variant)?;
    let _login = LOGIN
        .try_lock()
        .map_err(|_| "Microsoft 계정을 확인 중이에요. 잠시 후 다시 시도해 주세요.")?;
    let client = login_client()?;
    let (session, _) = appearance_session(&app, &client, account_id).await?;
    let account_id = session.profile.id;
    let profile = skin::upload(&client, &session.access_token, png, variant).await?;
    if compact_uuid(&profile.id)? != account_id {
        return Err("Minecraft 스킨을 적용한 계정을 확인하지 못했어요.".into());
    }

    cache_profile_skins(&app, profile).await;
    Ok(())
}

async fn cache_profile_skins(app: &AppHandle, profile: Profile) {
    // Refresh the local preview without changing which account is selected.
    if with_store(app, move |store| {
        let mut saved = store.account(&profile.id)?;
        saved.profile.skins = profile.skins;
        store.write_credential(&saved)
    })
    .await
    .is_err()
    {
        app.state::<crate::Launcher>()
            .log("Could not cache the updated Minecraft skin");
    }
}

async fn cache_capes(app: &AppHandle, account_id: &str, capes: &[skin::Cape]) {
    // Persist the cape preview outside the system credential store.
    let account_id = account_id.to_owned();
    let capes = capes.to_vec();
    if with_store(app, move |store| store.save_capes(&account_id, &capes))
        .await
        .is_err()
    {
        app.state::<crate::Launcher>()
            .log("Could not cache Minecraft capes");
    }
}

async fn appearance_session(
    app: &AppHandle,
    client: &Client,
    account_id: String,
) -> Result<(GameSession, Vec<skin::Cape>)> {
    let account = with_store(app, move |store| store.account(&account_id)).await?;
    let expected = account.profile.id.clone();
    refresh_session(app, client, account, &expected).await
}

async fn refresh_session(
    app: &AppHandle,
    client: &Client,
    mut account: SavedAccount,
    expected_profile: &str,
) -> Result<(GameSession, Vec<skin::Cape>)> {
    let client_id = client_id()?;
    let microsoft: MicrosoftToken = read_response(
        client.post(TOKEN_ENDPOINT).form(&[
            ("grant_type", "refresh_token"),
            ("client_id", client_id.as_str()),
            ("refresh_token", &account.refresh_token),
            ("scope", SCOPE),
        ]),
        "Microsoft 로그인 갱신",
    )
    .await?;

    // Keep the replacement even if Xbox or Minecraft is temporarily unavailable.
    account.refresh_token = microsoft.refresh_token;
    with_store(app, move |store| store.write_credential(&account)).await?;
    let (mut session, capes) = exchange(client, client_id, &microsoft.access_token).await?;
    session.profile.id = compact_uuid(&session.profile.id)?;
    if session.profile.id != expected_profile {
        return Err("저장된 Minecraft 계정과 일치하지 않아요. 다시 로그인해 주세요.".into());
    }
    cache_capes(app, expected_profile, &capes).await;
    Ok((session, capes))
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_only_the_selected_microsoft_account_from_the_active_config() {
        use std::fs;

        let root = tempfile::tempdir().unwrap();
        let [current, old] = crate::preferences::legacy_configs(root.path());
        for path in [&current, &old] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
        }
        fs::write(
            &old,
            serde_json::to_vec(&json!({
                "selectedAccount": "active",
                "authenticationDatabase": {
                    "inactive": true,
                    "active": {
                        "type": "microsoft",
                        "displayName": " Sample ",
                        "uuid": "ABCD0000-0000-0000-0000-000000000001",
                        "microsoft": { "refresh_token": "fixture-token" }
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();
        let imported = accounts::read_legacy_account(root.path()).unwrap().unwrap();
        assert_eq!(imported.profile.name, "Sample");
        assert_eq!(imported.profile.id, "abcd0000000000000000000000000001");
        assert_eq!(imported.refresh_token, "fixture-token");

        fs::write(&current, b"{}").unwrap();
        assert!(accounts::read_legacy_account(root.path()).unwrap().is_none());
    }

    #[test]
    fn accepts_only_the_registered_origin_path_and_state() {
        let good = Url::parse(&format!("{REDIRECT}?state=match&code=verified")).unwrap();
        assert_eq!(
            handle_redirect(&good, "match").unwrap().unwrap(),
            "verified"
        );
        assert!(handle_redirect(&good, "different").unwrap().is_err());
        for url in [
            "https://login.microsoftonline.com.example.com/common/oauth2/nativeclient?state=match&code=evil",
            "https://login.microsoftonline.com/common/oauth2/nativeclient/extra?state=match&code=evil",
        ] {
            assert!(handle_redirect(&Url::parse(url).unwrap(), "match").is_none());
        }
        let duplicate = Url::parse(&format!("{REDIRECT}?state=match&code=a&code=b")).unwrap();
        assert!(handle_redirect(&duplicate, "match").unwrap().is_err());
    }
}
