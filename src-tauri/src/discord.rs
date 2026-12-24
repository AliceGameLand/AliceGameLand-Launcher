use serde_json::{json, Value};
use std::{
    io,
    sync::OnceLock,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    sync::watch,
    time::{sleep, timeout},
};

const CLIENT_ID: &str = "1552647446025216110";
const RETRY: Duration = Duration::from_secs(15);

#[derive(Clone)]
struct Activity {
    pid: u32,
    name: String,
    icon: Option<String>,
    started: u64,
}

impl Activity {
    fn command(&self) -> Value {
        let mut activity = json!({
            "details": format!("{} 플레이 중", self.name),
            "timestamps": {"start": self.started}
        });
        if let Some(icon) = self.icon.as_ref().filter(|url| url.starts_with("https://")) {
            activity["assets"] = json!({"large_image": icon, "large_text": self.name});
        }
        json!({"cmd":"SET_ACTIVITY", "nonce":self.pid.to_string(),
               "args":{"pid": self.pid, "activity":activity}})
    }
}

static GAMES: OnceLock<watch::Sender<Vec<Activity>>> = OnceLock::new();

pub struct Session(u32);

pub fn start(pid: u32, name: String, icon: Option<String>) -> Session {
    let games = GAMES.get_or_init(|| {
        let (tx, rx) = watch::channel(Vec::new());
        tauri::async_runtime::spawn(monitor(rx));
        tx
    });
    games.send_modify(|list| {
        list.push(Activity {
            pid,
            name,
            icon,
            started: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
        })
    });
    Session(pid)
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(games) = GAMES.get() {
            games.send_if_modified(|list| remove_game(list, self.0));
        }
    }
}

// Only reconnect when the foreground game changes. Dropping IPC clears its activity.
fn remove_game(list: &mut Vec<Activity>, pid: u32) -> bool {
    let current = list.last().is_some_and(|game| game.pid == pid);
    list.retain(|game| game.pid != pid);
    current
}

async fn monitor(mut games: watch::Receiver<Vec<Activity>>) {
    loop {
        let current = games.borrow_and_update().last().cloned();
        tokio::select! {
            changed = games.changed() => if changed.is_err() {return},
            _ = async {
                if let Some(game) = current {
                    let _ = connect(&game).await;
                    sleep(RETRY).await;
                } else {
                    std::future::pending::<()>().await;
                }
            } => {}
        }
    }
}

async fn connect(game: &Activity) -> io::Result<()> {
    for index in 0..10 {
        #[cfg(windows)]
        let stream = tokio::net::windows::named_pipe::ClientOptions::new()
            .open(format!(r"\\.\pipe\discord-ipc-{index}"));
        #[cfg(unix)]
        let stream = tokio::net::UnixStream::connect(
            std::env::temp_dir().join(format!("discord-ipc-{index}")),
        )
        .await;
        if let Ok(stream) = stream {
            return publish(stream, game).await;
        }
    }
    Err(io::ErrorKind::NotConnected.into())
}

async fn send(stream: &mut (impl AsyncWrite + Unpin), op: u32, data: &[u8]) -> io::Result<()> {
    stream.write_u32_le(op).await?;
    stream.write_u32_le(data.len() as u32).await?;
    stream.write_all(data).await
}

async fn read(stream: &mut (impl AsyncRead + Unpin)) -> io::Result<(u32, Vec<u8>)> {
    let op = stream.read_u32_le().await?;
    let length = stream.read_u32_le().await?;
    if length > 65536 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut data = vec![0; length as usize];
    stream.read_exact(&mut data).await?;
    Ok((op, data))
}

async fn publish(
    mut stream: impl AsyncRead + AsyncWrite + Unpin,
    game: &Activity,
) -> io::Result<()> {
    timeout(Duration::from_secs(5), async {
        send(
            &mut stream,
            0,
            json!({"v":1,"client_id":CLIENT_ID}).to_string().as_bytes(),
        )
        .await?;
        let (op, data) = read(&mut stream).await?;
        if op != 1 || serde_json::from_slice::<Value>(&data)?["evt"] != "READY" {
            return Err(io::ErrorKind::InvalidData.into());
        }
        send(&mut stream, 1, game.command().to_string().as_bytes()).await
    })
    .await??;
    loop {
        let (op, data) = read(&mut stream).await?;
        match op {
            2 => return Ok(()),
            3 => send(&mut stream, 4, &data).await?,
            1 if serde_json::from_slice::<Value>(&data)?["evt"] == "ERROR" => {
                return Err(io::ErrorKind::InvalidData.into())
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game(pid: u32, name: &str) -> Activity {
        Activity {
            pid,
            name: name.into(),
            icon: None,
            started: 1234,
        }
    }

    #[test]
    fn latest_running_server_wins() {
        let mut games = vec![
            game(1, "첫 서버"),
            game(2, "눈내린마을"),
            game(3, "크라임씬"),
        ];
        assert!(!remove_game(&mut games, 1));
        assert!(remove_game(&mut games, 3));
        assert_eq!(games.last().unwrap().name, "눈내린마을");
        assert!(remove_game(&mut games, 2));
        assert!(games.is_empty());
    }

    #[test]
    fn bundled_servers_have_distinct_details() {
        let manifest: Value =
            serde_json::from_str(include_str!("../../app/assets/distribution.json")).unwrap();
        assert_eq!(manifest["discord"]["clientId"], CLIENT_ID);
        let mut details = std::collections::HashSet::new();
        for server in manifest["servers"].as_array().unwrap() {
            let mut g = game(1, server["name"].as_str().unwrap());
            g.icon = server["icon"].as_str().map(String::from);
            let cmd = g.command();
            let activity = &cmd["args"]["activity"];
            assert!(details.insert(activity["details"].clone()));
            assert_eq!(activity["assets"]["large_image"], server["icon"]);
        }
    }

    #[tokio::test]
    async fn desktop_handshake_activity_ping_and_close() {
        let (client, mut desktop) = tokio::io::duplex(4096);
        let g = game(42, "눈내린마을");
        let mock = async {
            let (op, data) = read(&mut desktop).await.unwrap();
            assert_eq!(op, 0);
            assert_eq!(
                serde_json::from_slice::<Value>(&data).unwrap()["client_id"],
                CLIENT_ID
            );
            send(&mut desktop, 1, br#"{"evt":"READY"}"#).await.unwrap();
            let (op, data) = read(&mut desktop).await.unwrap();
            assert_eq!(op, 1);
            let cmd = serde_json::from_slice::<Value>(&data).unwrap();
            assert_eq!(cmd["cmd"], "SET_ACTIVITY");
            assert_eq!(
                cmd["args"],
                json!({"pid":42,"activity":{"details":"눈내린마을 플레이 중","timestamps":{"start":1234}}})
            );
            send(&mut desktop, 3, b"ping").await.unwrap();
            assert_eq!(read(&mut desktop).await.unwrap(), (4, b"ping".to_vec()));
            send(&mut desktop, 2, b"{}").await.unwrap();
        };
        let (result, ()) = tokio::join!(publish(client, &g), mock);
        result.unwrap();
    }
}
