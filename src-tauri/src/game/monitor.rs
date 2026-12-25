use super::{Channel, Child, ExitStatus, LaunchProgress};
use std::{
    io::{BufRead, BufReader, Read},
    sync::{mpsc, Arc, Mutex},
    time::Duration,
};

#[derive(Default)]
struct Monitor {
    stage: u8,
    advice: Option<&'static str>,
    exited: bool,
}

impl Monitor {
    fn line(&mut self, line: &str) -> Option<LaunchProgress> {
        if self.exited {
            return None;
        }
        if let Some(reason) = diagnosis(line) {
            self.advice = Some(reason);
        }
        if self.stage == 4 {
            return None;
        }
        let (stage, message) = if (line.contains("Created: ") && line.contains("blocks.png"))
            || line.contains("Connecting to ")
            || line.contains("Joining world")
        {
            (4, "")
        } else if line.contains("Reloading ResourceManager") {
            (3, "리소스 불러오는 중")
        } else if line.contains("Backend library:") || line.contains("OpenGL Vendor") {
            (2, "그래픽 초기화 중")
        } else if line.contains("ModLauncher running")
            || line.contains(" mods:")
            || line.contains("Loading Minecraft")
            || line.contains("FMLLoader")
        {
            (1, "모드 불러오는 중")
        } else {
            return None;
        };
        if stage <= self.stage {
            return None;
        }
        self.stage = stage;
        Some(if stage == 4 {
            LaunchProgress::Ready
        } else {
            LaunchProgress::Status { message }
        })
    }

    fn exit(&mut self, status: Option<ExitStatus>) -> LaunchProgress {
        self.exited = true;
        let advice = status.filter(|s| !s.success()).map(|_| {
            self.advice.unwrap_or("원인을 확인하지 못했어요. 다시 실행해 보고 문제가 반복되면 게임 폴더의 logs/latest.log와 종료 코드를 운영진에게 알려 주세요.")
        });
        LaunchProgress::Exited {
            code: status.and_then(|s| s.code()),
            advice,
        }
    }
}

fn diagnosis(line: &str) -> Option<&'static str> {
    let has = |patterns: &[&str]| patterns.iter().any(|p| line.contains(*p));
    Some(
        if has(&[
            "OutOfMemoryError: Java heap space",
            "GC overhead limit exceeded",
        ]) {
            "게임에 할당한 메모리가 부족해 보여요. 런처 Java 설정에서 최대 메모리를 조금 늘려 보세요."
        } else if has(&[
            "Could not reserve enough space",
            "insufficient memory",
            "Native memory allocation",
            "unable to create native thread",
            "Could not commit memory",
        ]) {
            "Java가 메모리를 확보하지 못했어요. 다른 프로그램을 닫거나 게임에 할당한 메모리를 줄여 보세요."
        } else if has(&[
            "GLFW error 65542",
            "GLFW error 65543",
            "does not appear to support OpenGL",
            "Failed to create GLFW window",
        ]) {
            "그래픽 초기화에 실패했어요. 그래픽 드라이버를 업데이트하고 OpenGL 지원 여부를 확인해 주세요."
        } else if has(&[
            "UnsupportedClassVersionError",
            "Unrecognized VM option",
            "Invalid maximum heap size",
            "Invalid initial heap size",
            "Could not start Java:",
        ]) {
            "Java 버전이나 실행 옵션을 확인해 주세요. 런처에서 기본 Java와 기본 실행 옵션으로 다시 시도해 보세요."
        } else if has(&[
            "Incompatible mods found",
            "ModResolutionException",
            "ModLoadingException",
            "MixinApplyError",
            "InvalidMixinException",
            "Missing or unsupported mandatory dependencies",
            "DuplicateModsFoundException",
        ]) {
            "모드 호환성이나 필수 모드 문제일 수 있어요. 개인 모드를 끄고 다시 실행해 보세요."
        } else if has(&[
            "No space left on device",
            "There is not enough space on the disk",
        ]) {
            "저장 공간이 부족해요. 게임이 설치된 드라이브에 여유 공간을 확보해 주세요."
        } else {
            return None;
        },
    )
}

// Read each process separately because several accounts can share the same latest.log.
// Only send predefined messages to the UI. Console lines may contain credentials.
pub(super) fn observe(
    child: &mut Child,
    progress: Option<Channel<LaunchProgress>>,
) -> impl FnOnce(Option<ExitStatus>) + Send + 'static {
    let state = Arc::new(Mutex::new(Monitor::default()));
    let (done, readers) = mpsc::channel::<()>();
    let streams: [Box<dyn Read + Send>; 2] = [
        Box::new(child.stdout.take().unwrap()),
        Box::new(child.stderr.take().unwrap()),
    ];
    for stream in streams {
        let guard = done.clone();
        let state = state.clone();
        let progress = progress.clone();
        std::thread::spawn(move || {
            let _guard = guard;
            let mut reader = BufReader::new(stream);
            let mut buffer = Vec::new();
            loop {
                buffer.clear();
                if !matches!(
                    reader.by_ref().take(65536).read_until(b'\n', &mut buffer),
                    Ok(1..)
                ) {
                    break;
                }
                let mut monitor = state.lock().unwrap();
                if monitor.exited {
                    break;
                }
                if let Some(event) = monitor.line(&String::from_utf8_lossy(&buffer)) {
                    if let Some(channel) = &progress {
                        let _ = channel.send(event);
                    }
                }
            }
        });
    }
    drop(done);
    move |status| {
        // Drain final errors without hanging on handles inherited by grandchildren.
        let _ = readers.recv_timeout(Duration::from_millis(500));
        let event = state.lock().unwrap().exit(status);
        if let Some(channel) = progress {
            let _ = channel.send(event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_only_advance_once() {
        let mut game = Monitor::default();
        assert!(matches!(
            game.line("Backend library: LWJGL"),
            Some(LaunchProgress::Status { .. })
        ));
        assert!(game.line("Loading Minecraft").is_none());
        assert!(game.line("Reloading ResourceManager").is_some());
        assert!(matches!(
            game.line("Created: 2048x2048 minecraft:textures/atlas/blocks.png-atlas"),
            Some(LaunchProgress::Ready)
        ));
        assert!(game.line("Connecting to localhost").is_none());
        assert!(game.line("Reloading ResourceManager").is_none());
    }

    #[test]
    fn advice_distinguishes_heap_and_system_memory() {
        let heap = diagnosis("java.lang.OutOfMemoryError: Java heap space").unwrap();
        let system = diagnosis("Could not reserve enough space for object heap").unwrap();
        assert_ne!(heap, system);
        assert!(diagnosis("GLFW error 65542").is_some());
        assert!(diagnosis("ModResolutionException").is_some());
        assert!(diagnosis("UnsupportedClassVersionError").is_some());
        assert!(diagnosis("WARN optional mod missing").is_none());
    }

    #[cfg(windows)]
    #[test]
    fn exit_only_reports_failures_and_keeps_games_separate() {
        use std::os::windows::process::ExitStatusExt;
        let mut a = Monitor::default();
        let mut b = Monitor::default();
        a.line("Connecting to server");
        a.line("MixinApplyError");
        assert!(
            matches!(b.exit(Some(ExitStatus::from_raw(1))), LaunchProgress::Exited { advice: Some(s), .. } if s.contains("원인을 확인"))
        );
        assert!(
            matches!(a.exit(Some(ExitStatus::from_raw(1))), LaunchProgress::Exited { advice: Some(s), .. } if s.contains("모드"))
        );
        let mut normal = Monitor::default();
        normal.line("MixinApplyError");
        assert!(matches!(
            normal.exit(Some(ExitStatus::from_raw(0))),
            LaunchProgress::Exited { advice: None, .. }
        ));
    }
}
