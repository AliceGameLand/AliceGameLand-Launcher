const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { getServerIcon } = require('../app/assets/js/servericon')

test('all supported server icons are bundled even with missing or broken remote icons', () => {
    const ids = [
        'AliceTalk',
        'AliceDiamond-26.2',
        'AliceVrMinigames-26.2',
        'BurcomPvP-26.3',
        'AliceTailTag-26.2',
        'AliceGameLand-26.2',
        'AliceCrimeScene-26.2',
        'AliceCrimeScene2-26.2',
        'AliceMimesis-26.2',
        'AliceSnowVillage-26.2'
    ]
    const icons = ids.map(id => getServerIcon({ id, icon: 'https://invalid.example/missing.png' }))
    assert.equal(new Set(icons).size, ids.length)
    for(const icon of icons){
        const bytes = fs.readFileSync(path.join(__dirname, '../app', icon))
        assert.equal(bytes.subarray(1, 4).toString(), 'PNG')
    }
})

test('unknown servers retain custom icons and absent icons use the mascot', () => {
    assert.equal(getServerIcon({ id: 'custom', icon: 'custom.png' }), 'custom.png')
    for(const id of ['custom', '__proto__', 'toString']){
        assert.equal(getServerIcon({ id }), 'assets/images/SealCircle.png')
    }
})

test('Only a sole playable server or a remembered choice skips setup', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../tauri-ui/launcher.mjs'), 'utf8')
    const profile = {}
    const first = { id: 'one', mainServer: true }
    const second = { id: 'two' }
    const snapshot = { servers: [], showAliceTalk: true }
    const focusable = { focus(){} }
    let view, chosen, choices
    const context = {
        core: { invoke: async () => snapshot }, homeInitialized: true, activeProfile: profile,
        activeServer: undefined, clearServerChoices(){}, byId: () => ({}),
        homeList: { replaceChildren(...items){ choices = items } }, makeChoice: server => server,
        setupList: { replaceChildren(){}, firstElementChild: focusable },
        retryVisibility: focusable, changeServerAccount: focusable, showSavedProfileChoices(){},
        showView(id){ view = id }, setActiveServer(server){ chosen = server }
    }
    const login = require('node:vm').runInNewContext(source.slice(source.indexOf('async function showAuthenticated('),
        source.indexOf('async function accountAction(')) + '\nshowAuthenticated', context)
    await login(profile)
    assert.equal(view, 'serverSetupContainer')
    assert.equal(chosen, undefined)
    snapshot.servers = [first]
    snapshot.selectedServer = 'removed'
    await login(profile)
    assert.equal(view, 'landingContainer')
    assert.equal(chosen, first)
    assert.equal(choices[1].name, '로스타시티 고민상담')
    assert.equal(choices[1].previewOnly, true)
    snapshot.servers.push(second)
    await login(profile)
    assert.equal(view, 'serverSetupContainer')
    snapshot.selectedServer = second.id
    await login(profile)
    assert.equal(view, 'landingContainer')
    assert.equal(chosen, second)
})

test('Alice Talk opens on both screens without connecting and restores play on a real server', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../tauri-ui/launcher.mjs'), 'utf8')
    const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)))
    function element(tag){
        return {
            tag, dataset: {}, children: [], append(...nodes){ this.children.push(...nodes) },
            prepend(node){ this.children.unshift(node) },
            addEventListener(event, handler){ this[event] = handler },
            setAttribute(key, value){ this[key] = value },
            querySelectorAll(){ return this.children }, querySelector(){ return null }
        }
    }
    const real = { id: 'AliceDiamond-26.2', name: 'Diamond', minecraftVersion: '26.2' }
    const talk = { id: 'AliceTalk', name: '로스타시티 고민상담', minecraftVersion: '1.21.8', previewOnly: true }
    const calls = []
    const title = element('h1')
    const meta = element('p')
    const context = {
        document: { createElement: element, createElementNS: (_, tag) => element(tag) },
        serverIcon: { getServerIcon }, serverArt: require('../app/assets/js/serverart'),
        homeList: element('div'), setupList: element('div'), homeStatus: element('p'),
        playButton: {}, setArtwork(){}, defaultArtworkAlt: '', activeServer: real,
        byId: id => id === 'homeServerName' ? title : meta, showView(){},
        statusRequest: 0, visibleView: 'landingContainer',
        core: { invoke: async (command, args) => calls.push([command, args.serverId]) }
    }
    const { makeChoice, refreshServerStatus } = require('node:vm').runInNewContext(
        section('function makeChoice(', 'function initializeHome(') +
        section('function setActiveServer(', 'function formatDownloadSize(') +
        section('async function refreshServerStatus(', 'window.setInterval(') +
        '\n;({ makeChoice, refreshServerStatus })', context)
    for(const setup of [true, false]){
        context.needsServerSelection = setup
        calls.length = 0
        const item = makeChoice(talk, setup)
        const other = makeChoice(real)
        context.homeList.children = [item, other]
        assert.equal(item.tag, 'button')
        assert.equal(item.children[1].children.length, 0)
        await item.click()
        await refreshServerStatus()
        assert.equal(item['aria-pressed'], 'true')
        assert.equal(title.textContent, talk.name)
        assert.equal(title.children.length, 0)
        assert.equal(item.children[0].src, 'assets/images/server-icons/alice-talk.png')
        assert.equal(context.playButton.disabled, true)
        assert.equal(context.homeStatus.hidden, false)
        assert.equal(context.homeStatus.textContent, '접속 불가')
        assert.equal(context.homeStatus.dataset.state, 'offline')
        assert.equal(meta.hidden, false)
        assert.equal(meta.textContent, 'Minecraft 1.21.8')
        assert.equal(context.activeServer, real)
        assert.deepEqual(calls, [])
        await other.click()
        assert.equal(context.playButton.disabled, false)
        assert.equal(context.homeStatus.hidden, false)
        assert.equal(item['aria-pressed'], 'false')
        assert.deepEqual(calls, [['select_server', real.id], ['server_status', real.id]])
    }
})
