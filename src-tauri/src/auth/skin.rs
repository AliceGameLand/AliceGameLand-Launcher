use reqwest::{Client, StatusCode};
use serde::Deserialize;

use super::{random_parameter, Profile, Result};

const SKINS_URL: &str = "https://api.minecraftservices.com/minecraft/profile/skins";
const PNG_HEADER: &[u8] = b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR";
const MAX_FILE_BYTES: usize = 1024 * 1024;
const INVALID_PNG: &str =
    "64×64 또는 64×32 크기의 PNG 스킨을 선택해 주세요. 최대 1MB까지 지원해요.";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    Classic,
    Slim,
}

pub(super) fn validate(png: &[u8], model: Model) -> Result<()> {
    if !(33..=MAX_FILE_BYTES).contains(&png.len()) || !png.starts_with(PNG_HEADER) {
        return Err(INVALID_PNG.into());
    }
    let width = u32::from_be_bytes(png[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(png[20..24].try_into().unwrap());
    match (width, height, model) {
        (64, 64, _) | (64, 32, Model::Classic) => Ok(()),
        (64, 32, Model::Slim) => Err("64×32 스킨은 기본형 팔을 사용해요.".into()),
        _ => Err(INVALID_PNG.into()),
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
