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

test('Alice Talk is informational on both screens and never binds a selection handler', () => {
    const source = fs.readFileSync(path.join(__dirname, '../tauri-ui/launcher.mjs'), 'utf8')
    const document = {
        createElement(tag){
            return {
                tag, dataset: {}, children: [], append(...nodes){ this.children.push(...nodes) },
                addEventListener(event){ assert.notEqual(event, 'click') }
            }
        }
    }
    const makeChoice = require('node:vm').runInNewContext(source.slice(source.indexOf('function makeChoice('),
        source.indexOf('function initializeHome(')) + '\nmakeChoice', { document, serverIcon: { getServerIcon } })
    for(const setup of [true, false]){
        const item = makeChoice({ id: 'AliceTalk', name: '앨리스의 고민상담', archived: true }, setup)
        assert.equal(item.tag, 'div')
        assert.equal(item.children[0].src, 'assets/images/server-icons/alice-talk.png')
        assert.equal(item.children[1].textContent, '앨리스의 고민상담')
        assert.equal(item.children[1].children[0].textContent, '지난 콘텐츠')
    }
})
