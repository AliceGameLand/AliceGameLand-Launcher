const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const serverArt = require('../app/assets/js/serverart')
const { DEFAULT_BACKGROUND, getServerBackground } = serverArt
const { servers } = require('../app/assets/distribution.json')
const snowId = 'AliceSnowVillage-26.2'

test('only Snow Village has a dedicated home image', () => {
    for(const id of [...servers.map(server => server.id).filter(id => id !== snowId), 'new-server', null, undefined, 'toString', '__proto__']){
        assert.equal(getServerBackground(id), DEFAULT_BACKGROUND)
    }
    const file = getServerBackground(snowId)
    assert.equal(file, 'assets/images/backgrounds/servers/snow-village.png')
    const bytes = fs.readFileSync(path.join(__dirname, '../app', file))
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG')
    assert.equal(bytes.readUInt32BE(16), 1672)
    assert.equal(bytes.readUInt32BE(20), 941)
})

test('Tauri server selection switches the home image and restores the garden', () => {
    const source = fs.readFileSync(path.join(__dirname, '../tauri-ui/launcher.mjs'), 'utf8')
    const homeArtwork = { src: DEFAULT_BACKGROUND, alt: 'Garden', ownerDocument: {} }
    const elements = new Map()
    const context = {
        serverArt, setArtwork: serverArt.createArtworkTransition(homeArtwork), defaultArtworkAlt: 'Garden', activeServer: undefined,
        playButton: {}, needsServerSelection: false, statusRequest: 0,
        byId(id){
            if(!elements.has(id)) elements.set(id, {})
            return elements.get(id)
        },
        homeList: { querySelector: () => null, querySelectorAll: selector => {
            assert.equal(selector, 'button')
            return []
        } }, homeStatus: { dataset: {} }, visibleView: undefined
    }
    const select = vm.runInNewContext(source.slice(source.indexOf('function setActiveServer('),
        source.indexOf('function formatDownloadSize(')) + '\nsetActiveServer', context)
    for(const server of [...servers.filter(server => server.id === snowId), ...servers.filter(server => server.id !== snowId)]){
        select(server)
        assert.equal(homeArtwork.src, getServerBackground(server.id))
        assert.equal(homeArtwork.alt, server.id === snowId ? server.name : 'Garden')
    }
})

test('a slow or failed image cannot overwrite a newer server selection', async () => {
    const pending = []
    const view = {
        Image: class {
            decode(){ return new Promise((resolve, reject) => pending.push({ resolve, reject })) }
        }
    }
    const artwork = {
        ownerDocument: { defaultView: view }, src: DEFAULT_BACKGROUND, alt: 'Garden',
        getAttribute(key){ return this[key] }
    }
    const show = serverArt.createArtworkTransition(artwork)
    const snow = show(getServerBackground(snowId), 'Snow', true)
    await show(DEFAULT_BACKGROUND, 'Garden', true)
    pending[0].resolve()
    await snow
    const broken = show('missing.png', 'Missing', true)
    pending[1].reject(new Error('decoding failed'))
    await broken
    assert.equal(pending.length, 2)
    assert.equal(artwork.src, DEFAULT_BACKGROUND)
    assert.equal(artwork.alt, 'Garden')
})
