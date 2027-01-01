const test = require('node:test')
const assert = require('node:assert/strict')

function element(){
    return {
        children: [], dataset: {}, style: { setProperty(){} },
        addEventListener(name, listener){ this[name] = listener },
        append(child){ this.children.push(child) },
        replaceChildren(...children){ this.children = children },
        hasAttribute(name){ return name in this },
        setAttribute(name, value){ this[name] = value },
        removeAttribute(name){ delete this[name] },
        toggleAttribute(name, on){ if(on) this[name] = true; else delete this[name] }
    }
}

test('The shader picker skips unavailable packs and only saves confirmed changes', async () => {
    const { createOptionPicker } = await import('../tauri-ui/option-picker.mjs')
    const panel = { ...element(), getBoundingClientRect: () => ({ top: 48, bottom: 480 }) }
    const trigger = {
        ...element(), ownerDocument: { ...element(), createElement: element, defaultView: element() },
        closest: () => panel, querySelector: name => name === 'span' ? {} : null,
        getBoundingClientRect: () => ({ top: 400, bottom: 440 })
    }
    const list = { ...element(), id: 'packs', hidden: true }
    const saved = []
    const picker = createOptionPicker(trigger, list, value => saved.push(value))
    const press = key => trigger.keydown({ key, preventDefault(){} })
    const options = [
        { id: '', name: '끄기' },
        { id: 'A.zip', name: 'A.zip' },
        { id: 'B.zip', name: 'B.zip', disabled: true }
    ]
    picker.setOptions(options, 'B.zip')
    assert.equal(trigger.value, 'B.zip')
    press('End')
    assert.equal(list['data-above'], true)
    assert.equal(trigger['aria-activedescendant'], 'packs-1')
    press('Escape')
    assert.equal(list.hidden, true)
    assert.equal(trigger.value, 'B.zip')
    assert.deepEqual(saved, [])
    press('a')
    press('Enter')
    assert.equal(trigger.value, 'A.zip')
    press('ArrowDown')
    press('ArrowDown')
    press('Enter')
    assert.deepEqual(saved, ['A.zip'])
    press('Home')
    press(' ')
    assert.deepEqual(saved, ['A.zip', ''])
    picker.setValue('A.zip')
    assert.equal(list.children[1]['aria-selected'], 'true')
    press('ArrowUp')
    press('Tab')
    assert.equal(trigger['aria-expanded'], 'false')
    assert.equal(trigger['aria-activedescendant'], undefined)
})
