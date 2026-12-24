use std::{
    fs::{self, File},
    io::{self, BufReader, Write},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

use super::{skin::Cape, Profile, Result, SavedAccount};

const SERVICE: &str = "kr.dreamcraft.alicegameland.launcher";
const LEGACY_USER: &str = "microsoft-tauri";
const CAPE_CACHE_LIMIT: u64 = 256 * 1024;

#[derive(Clone, Deserialize, Serialize)]
pub struct Account {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
struct AccountIndex {
    selected: Option<String>,
    accounts: Vec<Account>,
}

impl AccountIndex {
    fn remember(&mut self, profile: &Profile) {
        let entry = Account {
            id: profile.id.clone(),
            name: profile.name.clone(),
        };
        if let Some(previous) = self.accounts.iter_mut().find(|item| item.id == entry.id) {
            *previous = entry;
        } else {
            self.accounts.push(entry);
        }
        self.selected = Some(profile.id.clone());
    }

    fn has(&self, id: &str) -> bool {
        self.accounts.iter().any(|entry| entry.id == id)
    }
}

pub(super) struct AccountStore {
    profile: PathBuf,
    data_root: PathBuf,
    user: String,
}

pub(super) async fn with_store<T: Send + 'static>(
    app: &AppHandle,
    action: impl FnOnce(&AccountStore) -> Result<T> + Send + 'static,
) -> Result<T> {
    let store = AccountStore::new(app)?;
    tauri::async_runtime::spawn_blocking(move || action(&store))
        .await
        .map_err(|_| "계정 저장소 작업이 중단됐어요.")?
}

fn write_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::from(io::ErrorKind::InvalidInput))?;
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(&mut file, value)?;
    file.flush()?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

impl AccountStore {
    fn new(app: &AppHandle) -> Result<Self> {
        if let Some(profile) =
            crate::test_profile().map_err(|_| "테스트 프로필을 확인하지 못했어요.")?
        {
            let user = format!(
                "test-{:x}",
                Sha256::digest(profile.as_os_str().as_encoded_bytes())
            );
            return Ok(Self {
                data_root: profile.clone(),
                profile,
                user,
            });
        }
        Ok(Self {
            profile: app
                .path()
                .app_data_dir()
                .map_err(|_| "런처 설정 위치를 찾지 못했어요.")?,
            data_root: app
                .path()
                .data_dir()
                .map_err(|_| "기존 계정 위치를 찾지 못했어요.")?,
            user: LEGACY_USER.into(),
        })
    }

    fn credential(&self, id: Option<&str>) -> Result<keyring::Entry> {
        let user = match id {
            Some(id) => format!("{}-{}", self.user, compact_uuid(id)?),
            None => self.user.clone(),
        };
        keyring::Entry::new(SERVICE, &user)
            .map_err(|_| "운영체제의 계정 보관함을 열지 못했어요.".into())
    }

    fn read_credential(&self, id: Option<&str>) -> Result<Option<SavedAccount>> {
        match self.credential(id)?.get_password() {
            Ok(saved) => serde_json::from_str(&saved)
                .map(Some)
                .map_err(|_| "저장된 계정 정보를 읽지 못했어요.".into()),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("운영체제의 계정 보관함을 읽지 못했어요.".into()),
        }
    }

    pub(super) fn write_credential(&self, account: &SavedAccount) -> Result<()> {
        let stored =
            serde_json::to_string(account).map_err(|_| "계정 정보를 저장하지 못했어요.")?;
        self.credential(Some(&account.profile.id))?
            .set_password(&stored)
            .map_err(|_| "운영체제의 계정 보관함에 저장하지 못했어요.".into())
    }

    fn delete_credential(&self, id: Option<&str>) -> Result<()> {
        match self.credential(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err("운영체제의 계정 보관함에서 계정을 삭제하지 못했어요.".into()),
        }
    }

    fn save_index(&self, index: &AccountIndex) -> Result<()> {
        write_json(&self.profile.join("accounts.json"), index)
            .map_err(|_| "계정 목록을 저장하지 못했어요.".into())
    }

    fn cape_file(&self, compact_id: &str) -> PathBuf {
        self.profile
            .join("cape-previews")
            .join(format!("{compact_id}.json"))
    }

    pub(super) fn cached_capes(&self, id: &str) -> Option<Vec<Cape>> {
        let id = compact_uuid(id).ok()?;
        let file = File::open(self.cape_file(&id)).ok()?;
        if file.metadata().ok()?.len() > CAPE_CACHE_LIMIT {
            return None;
        }
        serde_json::from_reader(BufReader::new(file)).ok()
    }

    pub(super) fn save_capes(&self, id: &str, capes: &[Cape]) -> Result<()> {
        let id = compact_uuid(id)?;
        if self.cached_capes(&id).as_deref() == Some(capes) {
            return Ok(());
        }
        write_json(&self.cape_file(&id), &capes)
            .map_err(|_| "망토 미리보기를 저장하지 못했어요.".into())
    }

    fn stored_index(&self) -> Result<Option<AccountIndex>> {
        match File::open(self.profile.join("accounts.json")) {
            Ok(file) => serde_json::from_reader(file)
                .map(Some)
                .map_err(|_| "계정 목록을 읽지 못했어요.".into()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err("계정 목록을 읽지 못했어요.".into()),
        }
    }

    fn index(&self) -> Result<AccountIndex> {
        if let Some(index) = self.stored_index()? {
            return Ok(index);
        }
        let mut index = AccountIndex::default();
        let previous = self.read_credential(None)?;
        let from_tauri = previous.is_some();
        // Respect sign-out markers from any previous client before importing an account.
        let signed_out = fs::read_dir(&self.profile)
            .map(|mut entries| {
                entries.any(|entry| {
                    entry.map_or(true, |item| {
                        item.file_name()
                            .to_string_lossy()
                            .ends_with("-account-signed-out")
                    })
                })
            })
            .or_else(|error| match error.kind() {
                io::ErrorKind::NotFound => Ok(false),
                _ => Err(error),
            })
            .map_err(|_| "계정 이전 상태를 확인하지 못했어요.")?;
        let account = if from_tauri || signed_out {
            previous
        } else {
            read_legacy_account(&self.data_root)
                .map_err(|_| "기존 Microsoft 계정을 읽지 못했어요.")?
        };
        if let Some(mut account) = account {
            account.profile.id = compact_uuid(&account.profile.id)?;
            self.write_credential(&account)?;
            index.remember(&account.profile);
            self.save_index(&index)?;
            // The old credential is needed until the per-account entry and index are both durable.
            if from_tauri {
                let _ = self.delete_credential(None);
            }
        }
        Ok(index)
    }

    pub(super) fn list(&self) -> Result<Vec<Account>> {
        Ok(self.index()?.accounts)
    }

    pub(super) fn selected(&self) -> Result<Option<SavedAccount>> {
        let index = self.index()?;
        match index.selected {
            Some(id) => self.read_credential(Some(&id)),
            None => Ok(None),
        }
    }

    pub(super) fn save(&self, mut account: SavedAccount) -> Result<Profile> {
        let mut index = self.index()?;
        account.profile.id = compact_uuid(&account.profile.id)?;
        self.write_credential(&account)?;
        index.remember(&account.profile);
        self.save_index(&index)?;
        Ok(account.profile)
    }

    fn read_member(&self, index: &AccountIndex, id: &str) -> Result<SavedAccount> {
        if !index.has(id) {
            return Err("저장된 계정을 찾지 못했어요.".into());
        }
        self.read_credential(Some(id))?
            .ok_or_else(|| "이 계정으로 다시 로그인해 주세요.".into())
    }

    pub(super) fn account(&self, id: &str) -> Result<SavedAccount> {
        let index = self.stored_index()?.ok_or("저장된 계정을 찾지 못했어요.")?;
        let id = compact_uuid(id)?;
        let account = self.read_member(&index, &id)?;
        if account.profile.id != id {
            return Err("저장된 Minecraft 계정과 일치하지 않아요. 다시 로그인해 주세요.".into());
        }
        Ok(account)
    }

    pub(super) fn select(&self, id: &str) -> Result<Profile> {
        let mut index = self.index()?;
        let id = compact_uuid(id)?;
        let account = self.read_member(&index, &id)?;
        index.selected = Some(id);
        self.save_index(&index)?;
        Ok(account.profile)
    }

    pub(super) fn remove(&self, id: &str) -> Result<Option<Profile>> {
        let id = compact_uuid(id)?;
        let previous = self.index()?;
        if !previous.has(&id) {
            return Err("저장된 계정을 찾지 못했어요.".into());
        }
        let mut index = previous.clone();
        index.accounts.retain(|account| account.id != id);
        index.selected = None;
        // Keep the active account when removing another one. Otherwise select the first usable one.
        let remaining = previous
            .selected
            .as_deref()
            .filter(|selected| *selected != id)
            .into_iter()
            .chain(index.accounts.iter().map(|account| account.id.as_str()));
        let mut active = None;
        for candidate in remaining {
            if let Some(account) = self.read_credential(Some(candidate))? {
                index.selected = Some(candidate.to_owned());
                active = Some(account.profile);
                break;
            }
        }
        self.save_index(&index)?;
        if let Err(error) = self.delete_credential(Some(&id)) {
            self.save_index(&previous)?;
            return Err(error);
        }
        let _ = fs::remove_file(self.cape_file(&id));
        Ok(active)
    }
}

pub(super) fn compact_uuid(id: &str) -> Result<String> {
    let id = id.replace('-', "").to_ascii_lowercase();
    if id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(id)
    } else {
        Err("계정 UUID가 올바르지 않아요.".into())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyAccounts {
    selected_account: Option<String>,
    #[serde(default)]
    authentication_database: std::collections::BTreeMap<String, serde_json::Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyAccount {
    #[serde(rename = "type")]
    kind: String,
    display_name: String,
    uuid: String,
    microsoft: LegacyMicrosoft,
}

#[derive(Deserialize)]
struct LegacyMicrosoft {
    refresh_token: String,
}

pub(super) fn read_legacy_account(data_root: &Path) -> io::Result<Option<SavedAccount>> {
    for path in crate::preferences::legacy_configs(data_root) {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        let source: LegacyAccounts = serde_json::from_reader(file)?;
        let Some(account) = source
            .selected_account
            .and_then(|id| source.authentication_database.get(&id))
            .and_then(|account| LegacyAccount::deserialize(account).ok())
        else {
            return Ok(None);
        };
        let name = account.display_name.trim();
        let Ok(id) = compact_uuid(&account.uuid) else {
            return Ok(None);
        };
        if account.kind != "microsoft"
            || name.is_empty()
            || account.microsoft.refresh_token.trim().is_empty()
        {
            return Ok(None);
        }
        return Ok(Some(SavedAccount {
            profile: Profile {
                id,
                name: name.to_owned(),
                skins: Vec::new(),
            },
            refresh_token: account.microsoft.refresh_token,
        }));
    }
    Ok(None)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn stores_separate_credentials_and_persists_selection_and_sign_out() {
        let root = tempfile::tempdir().unwrap();
        let store = AccountStore {
            data_root: root.path().into(),
            profile: root.path().into(),
            user: format!(
                "test-{:x}",
                Sha256::digest(root.path().as_os_str().as_encoded_bytes())
            ),
        };
        let first = "11111111111141118111111111111111";
        let second = "22222222222242228222222222222222";
        let account = |id: &str, name: &str| SavedAccount {
            profile: Profile {
                id: id.into(),
                name: name.into(),
                skins: Vec::new(),
            },
            refresh_token: format!("fixture-{id}"),
        };
        let fixture = serde_json::to_string(&account(first, "First")).unwrap();
        store
            .credential(None)
            .unwrap()
            .set_password(&fixture)
            .unwrap();
        assert_eq!(store.selected().unwrap().unwrap().profile.id, first);
        assert!(store.read_credential(None).unwrap().is_none());
        store.save(account(second, "Second")).unwrap();
        store.save(account(second, "Updated")).unwrap();
        let first_capes: Vec<Cape> = serde_json::from_value(serde_json::json!([{
            "id": "fixture-cape", "name": "Fixture", "texture": "c".repeat(64), "active": true
        }]))
        .unwrap();
        store.save_capes(first, &first_capes).unwrap();
        store.save_capes(second, &[]).unwrap();
        assert!(store.cached_capes(first).as_deref() == Some(first_capes.as_slice()));
        assert!(store.cached_capes(second).unwrap().is_empty());
        assert!(store.cached_capes("../outside").is_none());

        assert_eq!(store.list().unwrap().len(), 2);
        assert_eq!(store.account(first).unwrap().profile.name, "First");
        assert_eq!(store.selected().unwrap().unwrap().profile.name, "Updated");
        assert_eq!(store.select(first).unwrap().name, "First");
        assert_eq!(
            store.selected().unwrap().unwrap().refresh_token,
            format!("fixture-{first}")
        );
        assert_eq!(store.remove(second).unwrap().unwrap().id, first);
        assert!(store.read_credential(Some(second)).unwrap().is_none());
        assert!(store.account(second).is_err());
        assert!(store.cached_capes(second).is_none());
        assert!(store.remove(first).unwrap().is_none());
        assert!(store.cached_capes(first).is_none());
        assert!(store.selected().unwrap().is_none());
        assert!(store.list().unwrap().is_empty());
    }
}
