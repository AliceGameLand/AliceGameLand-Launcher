// Only known messages enter the report. Raw launch errors can contain paths or tokens.
const causes = [
    [/저장 공간|디스크 공간|no space left|not enough space on the disk|os error (112|28)\b/i,
        '저장 공간이 부족해요', '게임이 설치된 드라이브에 여유 공간을 확보한 뒤 다시 시도해 주세요.'],
    [/메모리를 확보|insufficient memory|could not reserve|os error 1455\b/i,
        '컴퓨터의 여유 메모리가 부족해요', '사용하지 않는 프로그램을 닫아 주세요. 계속되면 고급 설정에서 게임에 할당한 메모리를 줄여 보세요.', 'advanced'],
    [/할당한 메모리가 부족|java heap space|outofmemoryerror/i,
        '게임에 할당한 메모리가 부족해요', '컴퓨터에 여유 메모리가 있다면 고급 설정에서 최대 RAM을 조금 늘려 보세요.', 'advanced'],
    [/그래픽 초기화|OpenGL|GLFW/i,
        '그래픽을 시작할 수 없어요', '그래픽 드라이버를 확인해 주세요. 셰이더를 사용 중이라면 게임 설정에서 저사양 모드를 켜고 다시 시도해 보세요.', 'game'],
    [/저사양 모드의 이전 설정|Iris settings/i,
        '그래픽 설정을 읽지 못했어요', '게임을 완전히 종료한 뒤 다시 시도해 주세요. 문제가 반복되면 아래 오류 정보를 복사해 문의해 주세요.'],
    [/모드 호환|모드 문제|incompatible mods|mixinapply|modloading/i,
        '모드가 충돌했을 수 있어요', '사용자가 추가한 모드를 먼저 끄고 실행해 보세요. 서버 필수 모드는 그대로 유지돼요.', 'mods'],
    [/이 계정에서 실행|접근할 수 없는 서버/,
        '이 계정으로는 접속할 수 없어요', '서버에 등록한 마인크래프트 계정인지 확인해 주세요.', 'account'],
    [/연결하지 못|네트워크|timed? out|dns error|connection|error sending request|os error 100\d{2}/i,
        '서버에 연결하지 못했어요', '인터넷 연결을 확인한 뒤 다시 시도해 주세요. 연결이 정상이면 잠시 후 시도해 주세요.'],
    [/로그인|Microsoft|Xbox|인증|세션|계정|invalid_grant/i,
        '계정을 확인하지 못했어요', '계정 설정에서 Microsoft 계정 추가를 눌러 같은 계정으로 다시 로그인해 주세요.', 'account'],
    [/액세스가 거부|사용 중인 파일|permission denied|access is denied|os error (5|13|32)\b/i,
        '게임 파일에 접근할 수 없어요', '실행 중인 게임을 종료하고 게임 저장 폴더에 파일을 쓸 수 있는지 확인해 주세요.', 'launcher'],
    [/무결성|integrity|unexpected size|did not match|sha-256/i,
        '받은 파일을 확인하지 못했어요', '다시 시도하면 게임 파일을 다시 확인해요. 같은 문제가 계속되면 오류 정보를 복사해 문의해 주세요.'],
    [/다운로드|배포 목록|download|HTTP status/i,
        '게임 파일을 준비하지 못했어요', '인터넷 연결을 확인하고 다시 시도해 주세요. 문제가 반복되면 오류 정보를 복사해 문의해 주세요.'],
    [/Java|JDK|JVM/i,
        'Java 실행 설정을 확인해 주세요', '고급 설정에서 직접 지정한 Java를 자동 선택으로 바꾸고 추가한 JVM 인수를 확인해 주세요.', 'advanced'],
    [/업데이트를 마친|파일을 준비하고/,
        '다른 작업이 진행 중이에요', '업데이트나 게임 준비가 끝난 뒤 다시 시도해 주세요.']
]

export function launchHelp({ server, error, advice, code }, version) {
    const message = String(error ?? advice ?? '')
    const match = causes.find(([pattern]) => pattern.test(message))
    const [, title, hint, target] = match ?? [
        null, advice ? '게임이 예기치 않게 종료됐어요' : '게임을 시작하지 못했어요',
        '다시 시도해 주세요. 문제가 반복되면 아래 오류 정보를 복사해 운영진에게 알려 주세요.'
    ]
    const report = [
        title, server.name, 'Minecraft ' + server.minecraftVersion, '런처 ' + version,
        advice ? '게임 실행 중' : '게임 준비 중'
    ]
    if (Number.isInteger(code)) report.push('종료 코드 ' + code)
    const systemCode = /\bos error (\d{1,5})\b/i.exec(message)
    if (systemCode) report.push('시스템 오류 ' + systemCode[1])
    return { title, hint, target, diagnostic: report.join('\n') }
}
