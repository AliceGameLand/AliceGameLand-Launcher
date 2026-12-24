const test = require('node:test')
const assert = require('node:assert/strict')

async function simulate(versions, actions = []) {
    const { runStartupUpdate } = await import('../tauri-ui/startup-update.mjs')
    const calls = []
    const bar = { style: { setProperty(name, value){ this[name] = value } }, classList: { add(){}, remove(){} } }
    const elements = {
        loadingSubtitle: { textContent: 'starting' }, loadingBar: bar, updateRecovery: { hidden: true },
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
            if(actions.length) throw 'download failed'
        }
    }
    await runStartupUpdate(core, id => elements[id])
    return { calls, elements, bar }
}

test('startup installs only the advertised version and shows real progress', async () => {
    const { calls, bar } = await simulate(['1.1.0'])
    assert.deepEqual(calls, [['check_launcher_update', undefined], ['install_launcher_update', '1.1.0']])
    assert.equal(bar.style['--received'], '50%')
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
    assert.equal(elements.loadingSubtitle.textContent, 'starting')
})
