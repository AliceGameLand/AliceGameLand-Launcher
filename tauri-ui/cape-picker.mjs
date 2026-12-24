export function createCapePicker(trigger, list, loadImage, onChoose) {
    const document = trigger.ownerDocument
    const label = trigger.querySelector('span')
    let entries = []
    let selected = 0
    let active = 0

    function close() {
        list.hidden = true
        trigger.setAttribute('aria-expanded', 'false')
        trigger.removeAttribute('aria-activedescendant')
    }

    async function draw(canvas, entry) {
        canvas.hidden = true
        if (!entry.texture) return
        const image = await loadImage(entry.texture).catch(() => null)
        if (!image || canvas.dataset.texture !== entry.texture) return
        const scale = Math.max(1, image.width / 64)
        const context = canvas.getContext('2d')
        context.imageSmoothingEnabled = false
        context.clearRect(0, 0, 10, 16)
        // The cape's outer face is the first 10 by 16 rectangle in the atlas.
        context.drawImage(image, scale, scale, 10 * scale, 16 * scale, 0, 0, 10, 16)
        canvas.hidden = false
    }

    function showValue() {
        const entry = entries[selected]
        label.textContent = entry.name
        trigger.value = entry.id
        const canvas = trigger.querySelector('canvas')
        canvas.dataset.texture = entry.texture ?? ''
        void draw(canvas, entry)
        for (const [index, option] of Array.from(list.children).entries()) {
            option.setAttribute('aria-selected', String(index === selected))
        }
    }

    function highlight(index) {
        active = Math.max(0, Math.min(index, entries.length - 1))
        for (const [position, option] of Array.from(list.children).entries()) {
            option.toggleAttribute('data-active', position === active)
        }
        const option = list.children[active]
        trigger.setAttribute('aria-activedescendant', option.id)
        option.scrollIntoView({ block: 'nearest' })
    }

    function showOptions(index) {
        list.hidden = false
        trigger.setAttribute('aria-expanded', 'true')
        highlight(index)
        for (const [position, option] of Array.from(list.children).entries()) {
            const canvas = option.firstElementChild
            if (canvas.hidden) void draw(canvas, entries[position])
        }
    }

    function choose(index) {
        selected = index
        showValue()
        close()
        onChoose(trigger.value)
    }

    trigger.addEventListener('click', () => {
        if (list.hidden) showOptions(selected)
        else close()
    })
    trigger.addEventListener('keydown', event => {
        const { key } = event
        if (key === 'Tab') {
            close()
            return
        }
        if (key === 'Escape' && !list.hidden) close()
        else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
            const index = key === 'Home' ? 0 : key === 'End' ? entries.length - 1
                : (list.hidden ? selected : active + (key === 'ArrowDown' ? 1 : -1))
            if (list.hidden) showOptions(index)
            else highlight(index)
        } else if (!list.hidden && (key === 'Enter' || key === ' ')) choose(active)
        else return
        event.preventDefault()
    })
    trigger.addEventListener('blur', close)
    list.addEventListener('pointerdown', event => event.preventDefault())
    list.addEventListener('click', event => {
        const option = event.target.closest('[role="option"]')
        if (option) choose(Number(option.dataset.index))
    })
    document.addEventListener('pointerdown', event => {
        if (!trigger.parentElement.contains(event.target)) close()
    })

    return {
        close,
        setOptions(options, value) {
            const wasOpen = !list.hidden
            const highlighted = entries[active]?.id
            entries = options
            selected = Math.max(0, entries.findIndex(entry => entry.id === value))
            list.replaceChildren(...entries.map((entry, index) => {
                const option = document.createElement('li')
                option.id = list.id + '-' + index
                option.dataset.index = index
                option.setAttribute('role', 'option')
                const canvas = document.createElement('canvas')
                canvas.width = 10
                canvas.height = 16
                canvas.hidden = true
                canvas.setAttribute('aria-hidden', 'true')
                canvas.dataset.texture = entry.texture ?? ''
                option.append(canvas, entry.name)
                return option
            }))
            showValue()
            if (wasOpen) {
                const next = entries.findIndex(entry => entry.id === highlighted)
                showOptions(next < 0 ? selected : next)
            }
        }
    }
}
