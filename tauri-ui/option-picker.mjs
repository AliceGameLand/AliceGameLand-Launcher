// Keep focus on the trigger so keyboard selection also works inside the skin dialog.
export function createOptionPicker(trigger, list, onChoose, drawPreview) {
    const document = trigger.ownerDocument
    const label = trigger.querySelector('span')
    const preview = trigger.querySelector('canvas')
    const panel = trigger.closest('.settingsTab, [role="dialog"]')
    let entries = []
    let selected = 0
    let active = 0
    let prefix = ''
    let typedAt = 0

    function close() {
        prefix = ''
        list.hidden = true
        trigger.setAttribute('aria-expanded', 'false')
        trigger.removeAttribute('aria-activedescendant')
    }

    function positionList() {
        if (list.hidden) return
        const bounds = panel.getBoundingClientRect()
        const button = trigger.getBoundingClientRect()
        if (button.bottom <= bounds.top || button.top >= bounds.bottom) return close()
        const above = button.top - bounds.top
        const below = bounds.bottom - button.bottom
        list.toggleAttribute('data-above', above >= below)
        list.style.setProperty('--picker-space', Math.max(above, below) - 18 + 'px')
    }

    function setValue(value) {
        selected = Math.max(0, entries.findIndex(entry => entry.id === value))
        const entry = entries[selected]
        label.textContent = entry.name
        trigger.removeAttribute('title')
        trigger.value = entry.id
        if (preview) void drawPreview(preview, entry)
        for (const [index, option] of Array.from(list.children).entries()) {
            option.setAttribute('aria-selected', String(index === selected))
        }
    }

    function highlight(index, keyboard = true) {
        active = Math.max(0, Math.min(index, entries.length - 1))
        for (const [position, option] of Array.from(list.children).entries()) {
            option.toggleAttribute('data-active', keyboard && position === active)
        }
        const option = list.children[active]
        trigger.setAttribute('aria-activedescendant', option.id)
        // Only scroll the options, never the settings page behind them.
        if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop
        else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight
        }
    }

    function showOptions(index, keyboard = true) {
        if (trigger.disabled || trigger.hasAttribute('aria-busy')) return
        list.hidden = false
        trigger.setAttribute('aria-expanded', 'true')
        positionList()
        highlight(index, keyboard)
        if (!preview) return
        for (const [position, option] of Array.from(list.children).entries()) {
            const canvas = option.firstElementChild
            if (canvas.hidden) void drawPreview(canvas, entries[position])
        }
    }

    function choose(index) {
        if (entries[index].disabled) return
        close()
        if (index === selected) return
        setValue(entries[index].id)
        onChoose(trigger.value)
    }

    trigger.addEventListener('mouseenter', () => {
        if (label.scrollWidth > label.clientWidth) trigger.title = label.textContent
        else trigger.removeAttribute('title')
    })
    trigger.addEventListener('click', event => {
        if (list.hidden) showOptions(selected, event.detail === 0)
        else close()
    })
    trigger.addEventListener('keydown', event => {
        const { key } = event
        if (trigger.hasAttribute('aria-busy')) return
        if (key === 'Tab') {
            close()
            return
        }
        if (key === 'Escape' && !list.hidden) close()
        else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
            let index = key === 'Home' ? 0 : key === 'End' ? entries.length - 1
                : (list.hidden ? selected : active + (key === 'ArrowDown' ? 1 : -1))
            const step = key === 'Home' || key === 'ArrowDown' ? 1 : -1
            while (entries[index]?.disabled) index += step
            if (!entries[index]) index = list.hidden ? selected : active
            if (list.hidden) showOptions(index)
            else highlight(index)
        } else if (!list.hidden && (key === 'Enter' || key === ' ')) choose(active)
        else if (key.length === 1 && key !== ' ' && !event.altKey && !event.ctrlKey && !event.metaKey) {
            if (event.timeStamp - typedAt > 700) prefix = ''
            typedAt = event.timeStamp
            prefix += key.toLowerCase()
            const index = entries.findIndex(entry => !entry.disabled && entry.name.toLowerCase().startsWith(prefix))
            if (index >= 0) {
                if (list.hidden) showOptions(index)
                else highlight(index)
            }
        } else return
        event.preventDefault()
    })
    trigger.addEventListener('blur', close)
    document.defaultView.addEventListener('blur', close)
    document.defaultView.addEventListener('resize', positionList)
    panel.addEventListener('scroll', positionList)
    list.addEventListener('pointerdown', event => event.preventDefault())
    list.addEventListener('pointermove', event => {
        if (event.movementX || event.movementY) list.children[active]?.removeAttribute('data-active')
    })
    list.addEventListener('click', event => {
        const option = event.target.closest('[role="option"]')
        if (option) choose(Number(option.dataset.index))
    })
    document.addEventListener('pointerdown', event => {
        if (!trigger.parentElement.contains(event.target)) close()
    })

    return {
        close,
        setValue,
        setOptions(options, value) {
            const wasOpen = !list.hidden
            const highlighted = entries[active]?.id
            entries = options
            list.replaceChildren(...entries.map((entry, index) => {
                const option = document.createElement('li')
                option.id = list.id + '-' + index
                option.dataset.index = index
                option.setAttribute('role', 'option')
                if (entry.disabled) option.setAttribute('aria-disabled', 'true')
                if (preview) {
                    const canvas = preview.cloneNode()
                    canvas.hidden = true
                    option.append(canvas)
                }
                const text = document.createElement('span')
                text.textContent = entry.name
                option.append(text)
                return option
            }))
            setValue(value)
            if (trigger.disabled) close()
            else if (wasOpen) {
                const next = entries.findIndex(entry => entry.id === highlighted)
                showOptions(next < 0 ? selected : next)
            }
        }
    }
}
