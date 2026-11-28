use std::{
    fs, io::{self, Write},
    path::{Path, PathBuf},
};

use crate::{artifacts::{self, Result}, server_visibility::normalize_uuid};

/// The first account keeps the existing server folder. Both layouts stay two levels below
/// the data root because Java and the mod loaders resolve shared libraries via ../...
pub fn directory(root: &Path, server_id: &str, account_id: &str) -> Result<PathBuf> {
    if !root.is_absolute() || !artifacts::safe_segment(server_id) {
        return Err("게임 폴더 경로를 확인할 수 없어요.".into());
    }
    let account = normalize_uuid(account_id).ok_or("계정 UUID가 올바르지 않아요.")?;
    fs::create_dir_all(root)?;
    let root = root.canonicalize()?;
    let marker = artifacts::canonical_target(
        &root, &Path::new("account-instances/owners").join(server_id),
    )?;
    let owner = match fs::read_to_string(&marker) {
        Ok(owner) => owner,
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            let mut stage = tempfile::NamedTempFile::new_in(marker.parent().unwrap())?;
            stage.write_all(account.as_bytes())?;
            stage.as_file().sync_all()?;
            match stage.persist_noclobber(&marker) {
                Ok(_) => account.clone(),
                Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists => fs::read_to_string(&marker)?,
                Err(err) => return Err(err.error.into()),
            }
        }
        Err(err) => return Err(err.into()),
    };
    let owner = normalize_uuid(&owner).ok_or("게임 폴더의 계정 정보를 읽지 못했어요.")?;
    let relative = if owner == account {
        Path::new("instances").join(server_id)
    } else {
        Path::new("account-instances").join(format!("{account}-{server_id}"))
    };
    artifacts::canonical_target(&root, &relative.join("options.txt"))?;
    Ok(relative)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_legacy_options_and_isolates_additional_accounts() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let server = "AliceGameLand-26.2";
        let primary = Path::new("instances").join(server);
        fs::create_dir_all(root.join(&primary)).unwrap();
        fs::write(root.join(&primary).join("options.txt"), "guiScale:3").unwrap();
        let a = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let b = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        assert_eq!(directory(root, server, a).unwrap(), primary);
        let second = directory(root, server, b).unwrap();
        assert_ne!(primary, second);
        assert_eq!(second.components().count(), 2);
        fs::write(root.join(&second).join("options.txt"), "guiScale:2").unwrap();
        assert_eq!(fs::read_to_string(root.join(&primary).join("options.txt")).unwrap(), "guiScale:3");
        assert_eq!(directory(root, server, &b.to_uppercase()).unwrap(), second);
        assert!(directory(root, "../escape", b).is_err());
    }
}
