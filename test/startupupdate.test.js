const test = require('node:test')
const assert = require('node:assert/strict')

async function simulate(versions, actions = []) {
    const { runStartupUpdate } = await import('../tauri-ui/startup-update.mjs')
    const calls = []
    const stages = []
    const bar = { style: { setProperty(name, value){ this[name] = value } }, classList: { add(){}, remove(){} } }
    const elements = {
        loadingTitle: { textContent: 'Alice' }, loadingSubtitle: { textContent: 'starting' }, loadingBar: bar, updateRecovery: { hidden: true },
        updateRetry: { focus(){ elements[actions.shift()].onclick() } }, updateSkip: {}
    }
    const core = {
        Channel: class {},
        async invoke(command, options){
            calls.push([command, options?.version])
            if(command === 'check_launcher_update'){
                const version = versions.shift()
                if(version === 'offline') throw new Error()
                return version && { version }
            }
            options.progress.onmessage({ received: 5, total: 10 })
            stages.push([elements.loadingTitle.textContent, elements.loadingSubtitle.textContent, bar.style['--received']])
            if(actions.length) throw 'download failed'
            options.progress.onmessage({ received: 10, total: 10 })
            stages.push([elements.loadingTitle.textContent, elements.loadingSubtitle.textContent])
            options.restartNotice.onmessage(null)
            options.progress.onmessage({ received: 10, total: 10 })
        }
    }
    await runStartupUpdate(core, id => elements[id])
    return { calls, elements, bar, stages }
}

test('startup installs only the advertised version and shows real progress', async () => {
    const { calls, bar, elements, stages } = await simulate(['1.1.0'])
    assert.deepEqual(calls, [['check_launcher_update', undefined], ['install_launcher_update', '1.1.0']])
    const notice = elements.loadingSubtitle.textContent
    assert.equal(notice, '업데이트가 완료되면 런처가 자동으로 다시 시작돼요.')
    assert.deepEqual(stages, [['v1.1.0 업데이트 중  50%', notice, '50%'], ['업데이트 파일 확인 중…', notice]])
    assert.equal(elements.loadingTitle.textContent, '잠시 후 업데이트를 적용해요')
    assert.equal(bar.style['--received'], '100%')
})

test('offline or current versions proceed to login', async () => {
    for(const version of ['offline', null]){
        const { calls, elements } = await simulate([version])
        assert.equal(calls.length, 1)
        assert.equal(elements.loadingSubtitle.textContent, 'starting')
    }
})

test('a retry rechecks the release and skip restores the launcher', async () => {
    const { calls, elements } = await simulate(['1.1.0','1.1.1'], ['updateRetry','updateSkip'])
    assert.deepEqual(calls.map(call => call[1]), [undefined, '1.1.0', undefined, '1.1.1'])
    assert.equal(elements.updateRecovery.hidden, true)
    assert.equal(elements.loadingTitle.textContent, 'Alice')
    assert.equal(elements.loadingSubtitle.textContent, 'starting')
})
