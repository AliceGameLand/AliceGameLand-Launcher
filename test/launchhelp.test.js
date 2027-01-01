const test = require('node:test')
const assert = require('node:assert/strict')

const server = { name: 'Test', minecraftVersion: '26.2' }

test('Launch help distinguishes system and game memory, graphics, authentication and mods', async () => {
    const { launchHelp } = await import('../tauri-ui/launch-help.mjs')
    const help = error => launchHelp({ server, error }, 'v1.0.99')
    assert.match(help('Could not reserve enough space for object heap').hint, /줄여/)
    assert.match(help('java.lang.OutOfMemoryError: Java heap space').hint, /늘려/)
    assert.equal(help('Java 25 실행 파일을 선택해 주세요.').target, 'advanced')
    assert.equal(help('OpenGL error').target, 'game')
    assert.equal(help('로그인이 만료됐어요.').target, 'account')
    assert.equal(help('모드 호환성 문제').target, 'mods')
    assert.equal(help('HTTP status 503').target, undefined)
})

test('Launch reports include safe metadata and numeric error codes only', async () => {
    const { launchHelp } = await import('../tauri-ui/launch-help.mjs')
    const message = 'C:/Users/private/file.txt user@example.org ?token=secret (os error 32)'
    const failure = launchHelp({ server, error: message }, 'v1.0.99')
    assert.match(failure.diagnostic, /시스템 오류 32/)
    assert.match(failure.diagnostic, /게임 준비 중/)
    const crash = launchHelp({ server, advice: message, code: -1 }, 'v1.0.99')
    assert.match(crash.diagnostic, /게임 실행 중\n종료 코드 -1/)
    for(const result of [failure, crash]){
        assert.match(result.diagnostic, /Test\nMinecraft 26\.2\n런처 v1\.0\.99/)
        assert.doesNotMatch(JSON.stringify(result), /private|example|token|secret/)
    }
})
