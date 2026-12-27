use std::{
    fs,
    io::{self, Read, Seek, Write},
    path::Path,
};

use serde_json::Value;

use crate::artifacts::{self, PlannedArtifact, Result};

const SODIUM_OPTIONS: &str = "config/sodium-options.json";
const PLASMO_OPTIONS: &str = "config/plasmovoice/client.toml";
const CRIME_SCENE: &str = "AliceCrimeScene-26.2";
const CRIME_SCENE_VOICE_ID: &str = "3896b890-ce75-4f38-9727-ae7f23ce5987";
const PROXIMITY_ID: &str = "4aec07ba-d109-3345-9a0a-92022a116cd0";

pub struct ClientDefaults {
    sodium: bool,
    plasmo_voice: bool,
}

impl ClientDefaults {
    pub fn prepare(instance: &Path, files: &mut [PlannedArtifact]) -> Self {
        let sodium_options = instance.join(SODIUM_OPTIONS);
        let plasmo_options = instance.join(PLASMO_OPTIONS);
        let mut defaults = Self {
            sodium: false,
            plasmo_voice: false,
        };
        for file in files {
            if file.relative_path == sodium_options || file.relative_path == plasmo_options {
                // These files belong to the player once installed, even in older manifests.
                file.download.hash = None;
            }
            let name = file
                .relative_path
                .file_name()
                .and_then(|name| name.to_str());
            if let Some(name) = name.filter(|name| name.ends_with(".jar")) {
                defaults.sodium |=
                    name.starts_with("sodium-neoforge-") || name.starts_with("sodium-fabric-");
                defaults.plasmo_voice |= name.starts_with("plasmovoice-");
            }
        }
        defaults
    }

    pub fn apply(&self, root: &Path, instance: &Path, server_id: &str) -> Result<()> {
        if self.sodium {
            let path = artifacts::canonical_target(root, &instance.join(SODIUM_OPTIONS))?;
            hide_sodium_donations(&path)?;
        }
        if self.plasmo_voice {
            let path = artifacts::canonical_target(root, &instance.join(PLASMO_OPTIONS))?;
            write_plasmo_defaults(&path, server_id)?;
        }
        Ok(())
    }
}

// Only called on an unpublished download, never on a player's saved options.
pub fn seed_game_options(stage: &mut fs::File) -> Result<()> {
    stage.rewind()?;
    let mut template = String::new();
    stage.read_to_string(&mut template)?;
    let mut needs_newline = !template.is_empty() && !template.ends_with('\n');
    let newline = if template.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    for line in [
        "fov:0.5", // Minecraft stores (degrees - 70) / 40.
        "soundCategory_music:0.0",
        "lang:ko_kr",
        "maxFps:140",
        "skipMultiplayerWarning:true",
        "realmsNotifications:false",
    ] {
        let (key, _) = line.split_once(':').unwrap();
        if template
            .lines()
            .any(|old| old.split_once(':').is_some_and(|(name, _)| name == key))
        {
            continue;
        }
        if needs_newline {
            stage.write_all(newline.as_bytes())?;
            needs_newline = false;
        }
        write!(stage, "{line}{newline}")?;
    }
    Ok(())
}

fn hide_sodium_donations(path: &Path) -> Result<()> {
    let mut options = match fs::read(path) {
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(Value::Object(options)) => options,
            // Leave Sodium's own corrupted-config recovery available in game.
            _ => return Ok(()),
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => serde_json::Map::new(),
        Err(error) => return Err(error.into()),
    };
    let Some(notifications) = options
        .entry("notifications")
        .or_insert_with(|| Value::Object(serde_json::Map::new()))
        .as_object_mut()
    else {
        return Ok(());
    };
    let flags = ["has_cleared_donation_button", "has_seen_donation_prompt"];
    if flags
        .iter()
        .all(|key| notifications.get(*key) == Some(&Value::Bool(true)))
    {
        return Ok(());
    }
    for key in flags {
        notifications.insert(key.into(), Value::Bool(true));
    }
    let mut stage =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing config directory")?)?;
    serde_json::to_writer_pretty(&mut stage, &options)?;
    stage.as_file().sync_all()?;
    stage.persist(path)?;
    Ok(())
}

fn write_plasmo_defaults(path: &Path, server_id: &str) -> Result<()> {
    if path.try_exists()? {
        // Do not reformat or replace a player's values, including explicit mute and zero gain.
        let contents = fs::read(path)?;
        let Some(mut doc) = std::str::from_utf8(&contents)
            .ok()
            .and_then(|s| s.parse::<toml_edit::DocumentMut>().ok())
        else {
            return Ok(());
        };
        let Some(voice) = doc
            .entry("voice")
            .or_insert(toml_edit::table())
            .as_table_like_mut()
        else {
            return Ok(());
        };
        if voice.contains_key("activation_threshold") && voice.contains_key("microphone_volume") {
            return Ok(());
        }
        voice
            .entry("activation_threshold")
            .or_insert(toml_edit::value(-60.0));
        voice
            .entry("microphone_volume")
            .or_insert(toml_edit::value(2.0));
        let mut stage =
            tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing config directory")?)?;
        stage.write_all(doc.to_string().as_bytes())?;
        stage.as_file().sync_all()?;
        stage.persist(path)?;
        return Ok(());
    }
    let mut stage =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing config directory")?)?;
    stage.write_all(include_bytes!("defaults/plasmo-client.toml"))?;
    // The other distributed voice servers already advertise 32 as their default.
    if matches!(server_id, CRIME_SCENE | "AliceMimesis-26.2") {
        writeln!(
            stage,
            "\n[servers.{CRIME_SCENE_VOICE_ID}.distances]\n{PROXIMITY_ID} = 32"
        )?;
    }
    stage.as_file().sync_all()?;
    match stage.persist_noclobber(path) {
        Ok(_) => Ok(()),
        Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hides_sodium_notifications_without_resetting_video_settings() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("sodium-options.json");
        fs::write(
            &path,
            r#"{"quality":{"pixel_filtering_mode":"NEAREST"},"notifications":{"has_edited_fullscreen_option":true,"has_cleared_donation_button":false}}"#,
        )?;
        hide_sodium_donations(&path)?;
        let saved: Value = serde_json::from_slice(&fs::read(path)?)?;
        assert_eq!(saved["quality"]["pixel_filtering_mode"], "NEAREST");
        assert_eq!(saved["notifications"]["has_edited_fullscreen_option"], true);
        assert_eq!(saved["notifications"]["has_cleared_donation_button"], true);
        assert_eq!(saved["notifications"]["has_seen_donation_prompt"], true);
        Ok(())
    }

    #[test]
    fn fills_only_missing_voice_values() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("client.toml");
        fs::write(
            &path,
            "[voice]\nactivation_threshold = -38.0 # custom\n[advanced]\nvolume = 1\n",
        )?;
        write_plasmo_defaults(&path, CRIME_SCENE)?;
        let text = fs::read_to_string(&path)?;
        assert!(text.contains("activation_threshold = -38.0 # custom"));
        assert!(text.contains("microphone_volume = 2.0"));
        assert!(text.contains("[advanced]\nvolume = 1"));
        Ok(())
    }

    #[test]
    fn initializes_voice_once_and_preserves_later_mute() -> Result<()> {
        let directory = tempfile::tempdir()?;
        let path = directory.path().join("client.toml");
        write_plasmo_defaults(&path, CRIME_SCENE)?;
        let saved = fs::read_to_string(&path)?;
        let normalized = saved.replace("\r\n", "\n");
        assert!(normalized.contains(&format!("[activations.{PROXIMITY_ID}]\ntype = \"VOICE\"")));
        assert!(saved.contains("microphone_disabled = false"));
        assert!(saved.contains(&format!(
            "[servers.{CRIME_SCENE_VOICE_ID}.distances]\n{PROXIMITY_ID} = 32"
        )));
        assert!(saved.contains("activation_threshold = -60.0"));
        assert!(saved.contains("microphone_volume = 2.0"));
        let saved = saved.replace("-60.0", "-45.0").replace("2.0", "0.0");
        let muted = saved.replace("microphone_disabled = false", "microphone_disabled = true");
        fs::write(&path, &muted)?;
        write_plasmo_defaults(&path, CRIME_SCENE)?;
        assert_eq!(fs::read_to_string(path)?, muted);
        Ok(())
    }
}
