use std::{sync::LazyLock, time::Duration};

use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{login_client, random_parameter, Profile, Result};

const SKINS_URL: &str = "https://api.minecraftservices.com/minecraft/profile/skins";
const CAPES_URL: &str = "https://api.minecraftservices.com/minecraft/profile/capes/active";
const TEXTURES_URL: &str = "https://textures.minecraft.net/texture/";
const PUBLIC_PROFILE_URL: &str = "https://sessionserver.mojang.com/session/minecraft/profile/";
const PNG_HEADER: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR";
const MAX_FILE_BYTES: usize = 1024 * 1024;
static PREVIEW_CLIENT: LazyLock<Result<Client>> = LazyLock::new(login_client);
const INVALID_PNG: &str =
    "64×64 또는 64×32 크기의 PNG 스킨을 선택해 주세요. 최대 1MB까지 지원해요.";

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    Classic,
    Slim,
}

#[derive(Deserialize)]
pub(super) struct ServiceCape {
    id: String,
    state: String,
    #[serde(default)]
    alias: String,
    #[serde(default)]
    url: String,
}

#[derive(Serialize)]
pub struct Appearance {
    pub(super) skin: Option<CurrentSkin>,
    capes: Vec<Cape>,
}

#[derive(Serialize)]
pub struct AppearancePreview {
    pub(super) skin: Option<CurrentSkin>,
    pub(super) capes: Option<Vec<Cape>>,
}

#[derive(Default, Serialize)]
pub struct PublicAppearance {
    skin: Option<CurrentSkin>,
    cape: Option<String>,
}

#[derive(Eq, PartialEq, Serialize)]
pub struct CurrentSkin {
    texture: String,
    model: Model,
}

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Cape {
    pub(super) id: String,
    name: String,
    texture: Option<String>,
    pub(super) active: bool,
}

impl From<ServiceCape> for Cape {
    fn from(cape: ServiceCape) -> Self {
        Self {
            id: cape.id,
            name: cape.alias.replace('_', " "),
            texture: texture_id(&cape.url).map(str::to_owned),
            active: cape.state == "ACTIVE",
        }
    }
}

impl CurrentSkin {
    pub(super) fn from_profile(profile: &Profile) -> Option<Self> {
        profile.skins.iter().find_map(|skin| {
            if skin.state != "ACTIVE" {
                return None;
            }
            Self::from_url(&skin.url, skin.variant.as_deref())
        })
    }

    fn from_url(url: &str, variant: Option<&str>) -> Option<Self> {
        let texture = texture_id(url)?.to_owned();
        let model = match variant {
            Some(variant) if variant.eq_ignore_ascii_case("slim") => Model::Slim,
            _ => Model::Classic,
        };
        Some(Self { texture, model })
    }
}

impl Appearance {
    pub(super) fn new(profile: &Profile, capes: Vec<Cape>) -> Self {
        Self {
            skin: CurrentSkin::from_profile(profile),
            capes,
        }
    }
}

fn valid_texture_id(id: &str) -> bool {
    (32..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(super) fn texture_id(url: &str) -> Option<&str> {
    let id = url
        .strip_prefix(TEXTURES_URL)
        .or_else(|| url.strip_prefix("http://textures.minecraft.net/texture/"))?;
    valid_texture_id(id).then_some(id)
}

fn public_appearance(profile: &Value, account_id: &str) -> Option<PublicAppearance> {
    if profile["id"].as_str()? != account_id {
        return None;
    }
    let property = profile["properties"]
        .as_array()?
        .iter()
        .find(|item| item["name"] == "textures")?;
    let payload = STANDARD.decode(property["value"].as_str()?).ok()?;
    let textures: Value = serde_json::from_slice(&payload).ok()?;
    let textures = &textures["textures"];
    let skin = &textures["SKIN"];
    Some(PublicAppearance {
        skin: skin["url"]
            .as_str()
            .and_then(|url| CurrentSkin::from_url(url, skin["metadata"]["model"].as_str())),
        cape: textures["CAPE"]["url"]
            .as_str()
            .and_then(texture_id)
            .map(str::to_owned),
    })
}

pub(super) async fn public_preview(account_id: &str) -> Result<PublicAppearance> {
    let message = "공개 Minecraft 외형을 불러오지 못했어요.";
    let response = PREVIEW_CLIENT
        .as_ref()
        .map_err(Clone::clone)?
        .get(format!("{PUBLIC_PROFILE_URL}{account_id}"))
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|_| message)?;
    match response.status() {
        StatusCode::NOT_FOUND | StatusCode::NO_CONTENT => Ok(PublicAppearance::default()),
        StatusCode::OK => {
            let bytes = limited_bytes(response, 64 * 1024, message).await?;
            let profile = serde_json::from_slice(&bytes).map_err(|_| message)?;
            Ok(public_appearance(&profile, account_id).unwrap_or_default())
        }
        _ => Err(message.into()),
    }
}

pub(super) async fn fetch_texture(id: &str) -> Result<String> {
    if !valid_texture_id(id) {
        return Err("Minecraft 텍스처 주소가 올바르지 않아요.".into());
    }
    let message = "Minecraft 텍스처를 불러오지 못했어요.";
    let response = PREVIEW_CLIENT
        .as_ref()
        .map_err(Clone::clone)?
        .get(format!("{TEXTURES_URL}{id}"))
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(|_| message)?;
    if response.status() != StatusCode::OK {
        return Err(message.into());
    }
    let png = limited_bytes(response, MAX_FILE_BYTES, message).await?;
    let Some((width, height)) = dimensions(&png) else {
        return Err(message.into());
    };
    if !(1..=512).contains(&width) || !(1..=512).contains(&height) {
        return Err(message.into());
    }
    Ok(STANDARD.encode(png))
}

async fn limited_bytes(mut response: Response, limit: usize, message: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| message)? {
        if bytes.len() + chunk.len() > limit {
            return Err(message.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn dimensions(png: &[u8]) -> Option<(u32, u32)> {
    if png.len() < 33 || !png.starts_with(PNG_HEADER) {
        return None;
    }
    let width = u32::from_be_bytes(png[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(png[20..24].try_into().unwrap());
    Some((width, height))
}

pub(super) fn validate(png: &[u8], model: Model) -> Result<()> {
    if png.len() > MAX_FILE_BYTES {
        return Err(INVALID_PNG.into());
    }
    let (width, height) = dimensions(png).ok_or(INVALID_PNG)?;
    match (width, height, model) {
        (64, 64, _) | (64, 32, Model::Classic) => Ok(()),
        (64, 32, Model::Slim) => Err("64×32 스킨은 기본형 팔을 사용해요.".into()),
        _ => Err(INVALID_PNG.into()),
    }
}

pub(super) fn owned_cape<'a>(capes: &'a [Cape], selected: Option<&str>) -> Result<Option<&'a str>> {
    let Some(id) = selected else { return Ok(None) };
    capes
        .iter()
        .find(|cape| cape.id == id)
        .map(|cape| Some(cape.id.as_str()))
        .ok_or_else(|| "이 계정에서 보유한 망토를 선택해 주세요.".into())
}

fn cape_request(client: &Client, access_token: &str, cape_id: Option<&str>) -> RequestBuilder {
    let request = match cape_id {
        Some(id) => client
            .put(CAPES_URL)
            .json(&serde_json::json!({ "capeId": id })),
        None => client.delete(CAPES_URL),
    };
    request.bearer_auth(access_token)
}

pub(super) async fn change_cape(
    client: &Client,
    access_token: &str,
    cape_id: Option<&str>,
) -> Result<()> {
    let status = cape_request(client, access_token, cape_id)
        .send()
        .await
        .map_err(|_| "망토 적용을 확인하지 못했어요. 인터넷 연결을 확인해 주세요.")?
        .status();
    match status {
        status if status.is_success() => Ok(()),
        StatusCode::UNAUTHORIZED => Err("이 Microsoft 계정으로 다시 로그인해 주세요.".into()),
        StatusCode::TOO_MANY_REQUESTS => Err("요청이 많아요. 잠시 후 다시 시도해 주세요.".into()),
        _ => Err(format!(
            "망토를 적용하지 못했어요. (HTTP {})",
            status.as_u16()
        )),
    }
}

fn multipart(boundary: &str, png: &[u8], model: Model) -> Vec<u8> {
    let variant = match model {
        Model::Classic => "classic",
        Model::Slim => "slim",
    };
    // Use a fixed filename so the user's local filename stays on the device.
    let prefix = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"variant\"\r\n\r\n{variant}\r\n\
         --{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"skin.png\"\r\n\
         Content-Type: image/png\r\n\r\n"
    );
    let suffix = format!("\r\n--{boundary}--\r\n");
    [prefix.as_bytes(), png, suffix.as_bytes()].concat()
}

pub(super) async fn upload(
    client: &Client,
    access_token: &str,
    png: Vec<u8>,
    model: Model,
) -> Result<Profile> {
    let boundary = format!("AliceSkin-{}", random_parameter()?);
    let response = client
        .post(SKINS_URL)
        .bearer_auth(access_token)
        .header("accept", "application/json")
        .header(
            "content-type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(multipart(&boundary, &png, model))
        .send()
        .await
        .map_err(|_| "스킨 적용을 확인하지 못했어요. 인터넷 연결을 확인해 주세요.")?;
    match response.status() {
        StatusCode::OK => response
            .json()
            .await
            .map_err(|_| "Minecraft 스킨 응답을 확인하지 못했어요.".into()),
        StatusCode::BAD_REQUEST
        | StatusCode::PAYLOAD_TOO_LARGE
        | StatusCode::UNSUPPORTED_MEDIA_TYPE => Err(
            "Minecraft에서 이 스킨을 받아들이지 않았어요. PNG 파일과 팔 모양을 확인해 주세요."
                .into(),
        ),
        StatusCode::UNAUTHORIZED => Err("이 Microsoft 계정으로 다시 로그인해 주세요.".into()),
        StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
            Err("이 계정의 Minecraft 프로필에서 스킨을 변경할 수 없어요.".into())
        }
        StatusCode::TOO_MANY_REQUESTS => Err("요청이 많아요. 잠시 후 다시 시도해 주세요.".into()),
        status => Err(format!(
            "스킨 적용을 확인하지 못했어요. (HTTP {})",
            status.as_u16()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_saved_accounts_public_textures_from_the_official_host() {
        let account_id = "a".repeat(32);
        let texture = "b".repeat(64);
        let cape_texture = "c".repeat(64);
        let cape_url = format!("{TEXTURES_URL}{cape_texture}");
        let profile = |url: String, cape: &str| {
            let data = serde_json::json!({
                "textures": {
                    "SKIN": { "url": url, "metadata": { "model": "slim" } },
                    "CAPE": { "url": cape }
                }
            });
            serde_json::json!({
                "id": account_id,
                "properties": [{"name": "textures", "value": STANDARD.encode(data.to_string())}]
            })
        };
        let official = profile(
            format!("http://textures.minecraft.net/texture/{texture}"),
            &cape_url,
        );
        let appearance = public_appearance(&official, &account_id).unwrap();
        let skin = appearance.skin.unwrap();
        assert_eq!(skin.texture, texture);
        assert!(matches!(skin.model, Model::Slim));
        assert_eq!(appearance.cape.unwrap(), cape_texture);
        assert!(public_appearance(&official, &"d".repeat(32)).is_none());

        let foreign = profile(
            format!("https://example.com/texture/{texture}"),
            "https://example.com/ignored",
        );
        let appearance = public_appearance(&foreign, &account_id).unwrap();
        assert!(appearance.skin.is_none());
        assert!(appearance.cape.is_none());
    }

    #[test]
    fn exposes_the_current_skin_and_owned_capes_without_credentials() {
        let texture = "a".repeat(64);
        let url = format!("http://textures.minecraft.net/texture/{texture}");
        let service: super::super::ServiceProfile = serde_json::from_value(serde_json::json!({
            "id": "a".repeat(32), "name": "Fixture",
            "skins": [{"state": "ACTIVE", "variant": "SLIM", "url": url}],
            "capes": [
                {"id": "owned", "state": "ACTIVE", "alias": "Fixture_Cape", "url": url},
                {"id": "other", "state": "INACTIVE", "url": "https://example.com/texture"}
            ]
        }))
        .unwrap();
        let capes = service
            .capes
            .into_iter()
            .map(Cape::from)
            .collect::<Vec<_>>();
        assert_eq!(owned_cape(&capes, Some("owned")).unwrap(), Some("owned"));
        assert_eq!(owned_cape(&capes, None).unwrap(), None);
        assert!(owned_cape(&capes, Some("missing")).is_err());
        let result = serde_json::to_value(Appearance::new(&service.profile, capes)).unwrap();
        assert_eq!(
            result["skin"],
            serde_json::json!({"texture": texture, "model": "slim"})
        );
        assert_eq!(result["capes"][0]["name"], "Fixture Cape");
        assert_eq!(result["capes"][0]["active"], true);
        assert!(result["capes"][1]["texture"].is_null());
        assert!(texture_id(&format!("{url}?invalid")).is_none());
    }

    #[test]
    fn uses_put_for_an_owned_cape_and_delete_to_hide_it() {
        let client = Client::new();
        let equip = cape_request(&client, "fixture", Some("owned"))
            .build()
            .unwrap();
        let hide = cape_request(&client, "fixture", None).build().unwrap();
        assert_eq!(equip.method(), reqwest::Method::PUT);
        assert_eq!(equip.url().as_str(), CAPES_URL);
        assert_eq!(
            equip.body().unwrap().as_bytes().unwrap(),
            br#"{"capeId":"owned"}"#
        );
        assert_eq!(hide.method(), reqwest::Method::DELETE);
        assert_eq!(hide.url().as_str(), CAPES_URL);
        assert!(hide.body().is_none());
    }

    #[test]
    fn accepts_java_skin_dimensions_and_limits_legacy_to_classic() {
        let mut png = Vec::from(PNG_HEADER);
        png.extend_from_slice(&64u32.to_be_bytes());
        png.extend_from_slice(&64u32.to_be_bytes());
        png.resize(33, 0);
        assert!(validate(&png, Model::Classic).is_ok());
        assert!(validate(&png, Model::Slim).is_ok());
        png[23] = 32;
        assert!(validate(&png, Model::Classic).is_ok());
        assert!(validate(&png, Model::Slim).is_err());
        png[19] = 128;
        assert!(validate(&png, Model::Classic).is_err());
        assert!(validate(b"not a PNG", Model::Classic).is_err());
    }

    #[test]
    fn multipart_upload_preserves_binary_png() {
        let png = b"\x89PNG\r\n\x1a\n\xff";
        let body = multipart("boundary", png, Model::Slim);
        let file_start = b"Content-Type: image/png\r\n\r\n";
        let start = body
            .windows(file_start.len())
            .position(|bytes| bytes == file_start)
            .unwrap();
        assert_eq!(&body[start + file_start.len()..][..png.len()], png);
        assert!(body.starts_with(
            b"--boundary\r\nContent-Disposition: form-data; name=\"variant\"\r\n\r\nslim\r\n"
        ));
        assert!(body.ends_with(b"\r\n--boundary--\r\n"));
    }
}
