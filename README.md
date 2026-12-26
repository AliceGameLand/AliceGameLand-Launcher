<p align="center"><img src="./app/assets/images/SealCircle.png" width="120" height="120" alt="앨리스의 게임랜드 로고"></p>

<h1 align="center">앨리스의 게임랜드 런처</h1>

<p align="center">앨리스와 함께하는 Minecraft 콘텐츠를 한곳에서 즐겨보세요.</p>

<p align="center">
  <a href="https://github.com/AliceGameLand/AliceGameLand-Launcher/releases/latest">최신 버전 다운로드</a> ·
  <a href="https://github.com/AliceGameLand/AliceGameLand-Launcher/releases">업데이트 내역</a> ·
  <a href="https://github.com/AliceGameLand/AliceGameLand-Launcher/issues">문제 신고</a>
</p>

## 설치 및 시작

Windows x64용 설치파일은 [최신 릴리스](https://github.com/AliceGameLand/AliceGameLand-Launcher/releases/latest)에서 받을 수 있습니다.

1. `alice-gameland-setup-버전.exe`를 내려받아 실행합니다.
2. 설치 위치를 확인하고 런처를 설치합니다. Java는 게임을 처음 실행할 때 준비합니다.
3. 런처를 열고 Minecraft Java Edition을 보유한 Microsoft 계정으로 로그인합니다.
4. 플레이할 서버를 선택한 뒤 **플레이**를 누릅니다.

게임 파일과 서버별 모드는 플레이할 때 확인하고, 필요한 파일을 자동으로 내려받습니다. 처음 실행할 때는 다운로드에 시간이 걸릴 수 있습니다.

## 주요 기능

- **서버 선택** — 서버별 Minecraft 버전과 로더에 맞는 실행 환경을 준비합니다.
- **Microsoft 계정 관리** — 여러 계정을 등록하고 전환할 수 있습니다.
- **게임 파일 관리** — 실행 전 파일을 확인하고 누락되거나 손상된 파일을 다시 내려받습니다. 정상 확인한 파일은 캐시를 사용해 반복 검사 부담을 줄입니다.
- **서버별 설정** — 게임 해상도·전체 화면·모드·Java 및 메모리 설정을 관리합니다.
- **여러 게임 실행** — 게임 준비가 끝나면 다시 **플레이**를 눌러 다른 게임 창을 실행할 수 있습니다.
- **빠른 접근** — 홈에서 게임 폴더를 열거나 문제를 신고할 수 있습니다.

## 런처 업데이트

런처를 시작할 때 새 버전을 확인합니다. 새 버전이 있으면 다운로드와 서명 검증을 거쳐 설치한 뒤 다시 시작합니다. 다운로드에 실패하면 다시 시도하거나 현재 버전으로 실행할 수 있습니다. 사용 중 발견한 업데이트는 알림만 표시하며 게임을 모두 종료한 뒤 설치할 수 있습니다.

업데이트와 설치파일 재실행 시 기존 설치 위치를 인식합니다. 게임 데이터는 프로그램 설치 폴더와 별도로 관리하며, 기존 계정과 설정을 유지하도록 구성되어 있습니다.

## 게임 데이터와 문제 신고

Windows의 기본 게임 데이터 경로는 `%APPDATA%\.alicegameland`이며, 설정에서 저장 위치를 변경할 수 있습니다. 서버별 게임 파일은 그 아래 `instances/<서버 ID>`에 저장됩니다. 홈의 **게임 폴더 열기**로 해당 서버의 폴더를 확인할 수 있습니다.

문제가 발생하면 홈의 **문제 신고** 또는 [GitHub Issues](https://github.com/AliceGameLand/AliceGameLand-Launcher/issues)를 이용해 주세요. 런처 버전, 선택한 서버, 재현 순서와 오류 화면을 함께 남겨주시면 확인에 도움이 됩니다. 로그인 토큰 등 인증 정보는 공개하지 마세요.

## 개발

Node.js 22와 Rust stable을 사용합니다. Windows x64 빌드에는 MSVC 빌드 도구와 WebView2가 필요합니다.

```powershell
npm ci
npm start
npm run lint
npm test
npm run dist:win
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

- `app/`의 EJS와 공용 리소스를 `scripts/build-tauri-ui.mjs`에서 정적 화면으로 만듭니다.
- `tauri-ui/`에는 런처와 설치 화면의 동작을, `src-tauri/src/`에는 게임 실행과 계정, 업데이트 처리를 구현합니다.
- `build/launcher.nsi`는 Tauri의 Windows 설치 템플릿입니다. 설치와 제거 화면은 `installer/`를 사용합니다.
- Windows 정식 빌드는 `src-tauri/updater.pub`의 공개키를 포함합니다. macOS 정식 빌드에는 `ALICE_TAURI_UPDATE_PUBLIC_KEY`가 필요합니다. 배포 시 `scripts/prepare-tauri-update.mjs`로 업데이트 파일에 서명합니다.

런처 자체의 설치파일과 업데이트는 이 저장소의 GitHub Releases에서 제공합니다. 서버 목록·모드·리소스팩 등 게임 배포 정보는 [AliceGameLand-Distribution](https://github.com/AliceGameLand/AliceGameLand-Distribution)에서 별도로 관리합니다.

## 기반 프로젝트 및 저작권

이 런처는 [Helios Launcher](https://github.com/dscalzi/HeliosLauncher)를 기반으로 앨리스의 게임랜드에 맞게 개발한 독립 프로젝트입니다. 원본 코드의 저작권과 MIT 라이선스 고지는 [LICENSE.txt](LICENSE.txt)에 보존합니다. 포함된 이미지·폰트 등 개별 자산의 권리는 각 권리자에게 있습니다.

Minecraft는 Mojang 및 Microsoft의 상표입니다. 이 프로젝트는 Mojang 또는 Microsoft의 공식 제품이 아닙니다.
