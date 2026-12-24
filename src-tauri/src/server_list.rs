use std::{
    collections::HashMap,
    fs,
    io::{self, Write},
    path::Path,
};

use fastnbt::Value;

use crate::artifacts::Result;

const OLD_SNOW_VILLAGE: &str = "175.213.169.48:25624";
const PREVIOUS_SNOW_VILLAGE: &str = "snow-village.dreamcraft.kr:50001";

pub fn update_snow_village(path: &Path, name: &str, address: &str) -> Result<()> {
    let original = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error.into()),
    };
    let mut root: HashMap<String, Value> = if original.is_empty() {
        HashMap::new()
    } else {
        fastnbt::from_bytes(&original)?
    };
    let Value::List(servers) = root
        .entry("servers".into())
        .or_insert_with(|| Value::List(Vec::new()))
    else {
        return Err("Minecraft 서버 목록을 읽지 못했어요.".into());
    };
    if !update_entries(servers, name, address) {
        return Ok(());
    }
    let mut stage =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing game directory")?)?;
    stage.write_all(&fastnbt::to_bytes(&root)?)?;
    stage.as_file().sync_all()?;
    stage.persist(path)?;
    Ok(())
}

fn update_entries(servers: &mut Vec<Value>, name: &str, address: &str) -> bool {
    let matches_address = |entry: &Value, target: &str| {
        matches!(entry, Value::Compound(fields)
            if matches!(fields.get("ip"), Some(Value::String(ip)) if ip.eq_ignore_ascii_case(target)))
    };
    // Keep the same literal address as Quick Play and migrate its former default-port variant.
    let previous_address = if let Some(bare) = address.strip_suffix(":25565") {
        bare.to_owned()
    } else if !address.contains(':') {
        format!("{address}:25565")
    } else {
        address.to_owned()
    };
    let existing = servers
        .iter()
        .position(|entry| matches_address(entry, address))
        .or_else(|| {
            servers.iter().position(|entry| matches_address(entry, &previous_address))
        })
        .or_else(|| {
            servers.iter().position(|entry| {
                matches_address(entry, OLD_SNOW_VILLAGE)
                    || matches_address(entry, PREVIOUS_SNOW_VILLAGE)
            })
        });
    let visible_name = Value::String(name.into());
    let new_address = Value::String(address.into());
    let hidden = Value::Byte(0);
    let mut changed = false;
    if let Some(index) = existing {
        let Value::Compound(fields) = &mut servers[index] else {
            unreachable!()
        };
        if fields.get("name") != Some(&visible_name)
            || fields.get("ip") != Some(&new_address)
            || fields.get("acceptTextures") != Some(&Value::Byte(1))
            || fields.get("hidden") != Some(&hidden)
        {
            fields.insert("name".into(), visible_name);
            fields.insert("ip".into(), new_address);
            fields.insert("acceptTextures".into(), Value::Byte(1));
            fields.insert("hidden".into(), hidden);
            changed = true;
        }
    } else {
        servers.push(Value::Compound(HashMap::from([
            ("name".into(), visible_name),
            ("ip".into(), new_address),
            ("acceptTextures".into(), Value::Byte(1)),
            ("hidden".into(), hidden),
        ])));
        changed = true;
    }
    // Remove obsolete managed entries when a previous launch already added the current address.
    let before = servers.len();
    servers.retain(|entry| {
        matches_address(entry, address)
            || !(matches_address(entry, &previous_address)
                || matches_address(entry, OLD_SNOW_VILLAGE)
                || matches_address(entry, PREVIOUS_SNOW_VILLAGE))
    });
    changed || servers.len() != before
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_previous_host_and_removes_obsolete_duplicate() {
        let entry = |ip: &str| {
            Value::Compound(HashMap::from([
                ("name".into(), Value::String("눈내린마을".into())),
                ("ip".into(), Value::String(ip.into())),
                ("hidden".into(), Value::Byte(0)),
            ]))
        };
        let address = "new.example.com:25565";
        let other = entry("localhost");
        let mut entries = vec![other.clone(), entry(PREVIOUS_SNOW_VILLAGE)];
        let mut expected = entry(address);
        let Value::Compound(fields) = &mut expected else { unreachable!() };
        fields.insert("acceptTextures".into(), Value::Byte(1));
        assert!(update_entries(&mut entries, "눈내린마을", address));
        assert_eq!(entries, vec![other.clone(), expected.clone()]);
        entries.push(entry(PREVIOUS_SNOW_VILLAGE));
        entries.push(entry(OLD_SNOW_VILLAGE));
        assert!(update_entries(&mut entries, "눈내린마을", address));
        assert_eq!(entries, vec![other, expected]);
        assert!(!update_entries(&mut entries, "눈내린마을", address));
    }

    #[test]
    fn accepts_pack_for_new_and_previously_declined_quick_play() {
        let mut entries = Vec::new();
        for _ in 0..2 {
            assert!(update_entries(&mut entries, "Snow", "snow.example"));
            assert_eq!(entries.len(), 1);
            let Value::Compound(fields) = &mut entries[0] else { unreachable!() };
            assert_eq!(fields["ip"], Value::String("snow.example".into()));
            assert_eq!(fields["acceptTextures"], Value::Byte(1));
            fields.insert("ip".into(), Value::String("snow.example:25565".into()));
            fields.insert("acceptTextures".into(), Value::Byte(0));
        }
    }

    #[test]
    fn removes_the_old_default_port_duplicate_without_touching_other_servers() {
        let entry = |ip: &str| {
            Value::Compound(HashMap::from([
                ("name".into(), Value::String("Snow".into())),
                ("ip".into(), Value::String(ip.into())),
            ]))
        };
        let other = entry("other.example:25565");
        let mut entries = vec![
            entry("snow.example:25565"),
            other.clone(),
            entry("snow.example"),
        ];
        assert!(update_entries(&mut entries, "Snow", "snow.example"));
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0], other);
        let Value::Compound(fields) = &entries[1] else { unreachable!() };
        assert_eq!(fields["ip"], Value::String("snow.example".into()));
        assert_eq!(fields["hidden"], Value::Byte(0));
        assert_eq!(fields["acceptTextures"], Value::Byte(1));
        assert!(!update_entries(&mut entries, "Snow", "snow.example"));
    }

    #[test]
    fn migrates_hidden_entry_and_preserves_other_servers() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("servers.dat");
        let other = Value::Compound(HashMap::from([(
            "ip".into(),
            Value::String("localhost".into()),
        )]));
        let old = Value::Compound(HashMap::from([
            ("ip".into(), Value::String(OLD_SNOW_VILLAGE.into())),
            ("hidden".into(), Value::Byte(1)),
            ("acceptTextures".into(), Value::Byte(1)),
        ]));
        fs::write(
            &path,
            fastnbt::to_bytes(&HashMap::from([(
                "servers",
                Value::List(vec![other.clone(), old]),
            )]))?,
        )?;
        let address = "snow-village.dreamcraft.kr:50001";
        update_snow_village(&path, "눈내린마을", address)?;
        let saved = fs::read(&path)?;
        let root: HashMap<String, Value> = fastnbt::from_bytes(&saved)?;
        let Value::List(servers) = &root["servers"] else {
            panic!("missing server list")
        };
        assert_eq!(servers.len(), 2);
        assert_eq!(servers[0], other);
        let Value::Compound(fields) = &servers[1] else {
            panic!("missing Snow Village")
        };
        assert_eq!(fields["name"], Value::String("눈내린마을".into()));
        assert_eq!(fields["ip"], Value::String(address.into()));
        assert_eq!(fields["hidden"], Value::Byte(0));
        assert_eq!(fields["acceptTextures"], Value::Byte(1));
        update_snow_village(&path, "눈내린마을", address)?;
        assert_eq!(fs::read(&path)?, saved);
        Ok(())
    }
}
