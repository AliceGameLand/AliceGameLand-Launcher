use super::{fs, instance_settings, io, BTreeMap, Path, Result, Write};
use serde::{Deserialize, Serialize};

const LIMITS: [(&str, u32); 2] = [("renderDistance", 8), ("maxFps", 60)];

#[derive(Clone, Default, Deserialize, Serialize, PartialEq)]
struct Backup {
    options: BTreeMap<String, Option<u32>>,
    enabled_pack: Option<String>,
}

// None removes a key that was absent before low-spec mode.
fn replace_option(text: &mut String, key: &str, value: Option<&str>) {
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut updated = String::new();
    let mut found = false;
    for line in text.split_inclusive('\n') {
        if line.split_once(':').is_some_and(|(name, _)| name == key) {
            found = true;
            if let Some(value) = value {
                let setting = line.trim_end_matches(['\r', '\n']);
                updated.push_str(&format!("{key}:{value}{}", &line[setting.len()..]));
            }
        } else {
            updated.push_str(line);
        }
    }
    if let Some(value) = value.filter(|_| !found) {
        if !updated.is_empty() && !updated.ends_with('\n') {
            updated.push_str(newline);
        }
        updated.push_str(&format!("{key}:{value}{newline}"));
    }
    *text = updated;
}

fn save(path: &Path, contents: &[u8]) -> Result<()> {
    let mut stage = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    stage.write_all(contents)?;
    stage.as_file().sync_all()?;
    stage.persist(path)?;
    Ok(())
}

pub(super) fn apply(instance: &Path, fullscreen: bool, low_spec: bool) -> Result<()> {
    let path = instance.join("options.txt");
    let original = match fs::read_to_string(&path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error.into()),
    };
    let mut updated = original.clone();
    replace_option(&mut updated, "tutorialStep", Some("none"));
    replace_option(
        &mut updated,
        "fullscreen",
        Some(if fullscreen { "true" } else { "false" }),
    );

    let backup_path = instance.join(instance_settings::LOW_SPEC_BACKUP);
    let restoring = !low_spec && backup_path.try_exists()?;
    if low_spec || restoring {
        let saved: Option<Backup> = match fs::read(&backup_path) {
            Ok(bytes) => Some(
                serde_json::from_slice(&bytes)
                    .map_err(|_| "저사양 모드의 이전 설정을 읽지 못했어요.")?,
            ),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        let mut backup = saved.clone().unwrap_or_default();
        for (key, limit) in LIMITS {
            let value = original
                .lines()
                .filter_map(|line| line.split_once(':'))
                .find(|(name, _)| *name == key)
                .map(|(_, value)| value);
            let Ok(current) = value.map(str::parse::<u32>).transpose() else {
                continue;
            };
            if low_spec {
                if current.is_none_or(|v| v > limit) {
                    backup.options.insert(key.to_owned(), current);
                    replace_option(&mut updated, key, Some(&limit.to_string()));
                } else if current != Some(limit) {
                    backup.options.remove(key);
                }
            } else if current == Some(limit) {
                // Keep edits made in game since the last launch.
                if let Some(previous) = backup.options.get(key) {
                    let previous = previous.map(|v| v.to_string());
                    replace_option(&mut updated, key, previous.as_deref());
                }
            }
        }
        let shader = instance_settings::shader_state(instance)?;
        if low_spec {
            if let Some((pack, true)) = &shader {
                backup.enabled_pack = Some(pack.clone());
            }
            // Save before touching either file so an interrupted launch can recover.
            if saved.as_ref() != Some(&backup) {
                save(&backup_path, &serde_json::to_vec(&backup)?)?;
            }
            if matches!(shader, Some((_, true))) {
                instance_settings::write_shader(instance, None, false)?;
            }
        } else if let Some((pack, false)) = shader {
            if backup.enabled_pack.as_ref() == Some(&pack) {
                instance_settings::write_shader(instance, None, true)?;
            }
        }
    }
    if updated != original {
        save(&path, updated.as_bytes())?;
    }
    if restoring {
        fs::remove_file(backup_path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn low_spec_is_reversible_and_does_not_reset_player_edits() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let instance = dir.path();
        let options = instance.join("options.txt");
        let iris = instance.join("config/iris.properties");
        fs::create_dir(instance.join("config"))?;
        fs::write(
            &iris,
            "enableShaders=true\nshaderPack=my.zip\ncustom=keep\n",
        )?;
        fs::write(
            &options,
            "renderDistance:20\r\nmaxFps:140\r\nlang:ko_kr\r\n",
        )?;
        for _ in 0..2 {
            apply(instance, false, true)?;
            let low = fs::read_to_string(&options)?;
            assert!(low.starts_with("renderDistance:8\r\nmaxFps:60\r\nlang:ko_kr\r\n"));
            assert_eq!(
                instance_settings::shader_state(instance)?,
                Some(("my.zip".into(), false))
            );
        }
        fs::write(
            &options,
            fs::read_to_string(&options)?.replace("maxFps:60", "maxFps:45"),
        )?;
        apply(instance, false, false)?;
        assert!(fs::read_to_string(&options)?
            .starts_with("renderDistance:20\r\nmaxFps:45\r\nlang:ko_kr\r\n"));
        assert_eq!(
            instance_settings::shader_state(instance)?,
            Some(("my.zip".into(), true))
        );
        assert!(fs::read_to_string(iris)?.contains("custom=keep"));
        assert!(!instance.join(instance_settings::LOW_SPEC_BACKUP).exists());
        Ok(())
    }

    #[test]
    fn low_spec_handles_new_options_and_disabled_or_missing_iris() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let instance = dir.path();
        let path = instance.join("options.txt");
        fs::write(&path, "renderDistance:5\n")?;
        apply(instance, false, true)?;
        assert!(fs::read_to_string(&path)?.contains("maxFps:60"));
        fs::create_dir(instance.join("config"))?;
        let iris = instance.join("config/iris.properties");
        fs::write(&iris, "enableShaders=false\nshaderPack=chosen.zip\n")?;
        apply(instance, false, true)?;
        apply(instance, false, false)?;
        assert_eq!(
            fs::read_to_string(path)?,
            "renderDistance:5\ntutorialStep:none\nfullscreen:false\n"
        );
        assert_eq!(
            fs::read_to_string(iris)?,
            "enableShaders=false\nshaderPack=chosen.zip\n"
        );
        Ok(())
    }
}
