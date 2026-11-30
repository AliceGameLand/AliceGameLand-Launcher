/* global createImageBitmap */
import { createSkinPreview, decodeSkin, drawThumbnail } from './skin-preview.mjs'
import { skinLibrary } from './skin-library.mjs'

function announce(element, message = '', kind = '') {
    element.textContent = message
    element.dataset.kind = kind
}

export function createSkinSettings(document, openDialog, invoke) {
    const byId = id => document.getElementById(id)
    const panel = byId('skinChangeContent')
    const copy = panel.dataset
    const form = byId('skinChangeForm')
    const model = form.elements.skinModel
    const models = byId('skinModels')
    const slim = byId('skinSlim')
    const stage = byId('skinPreview')
    const preview = createSkinPreview(stage, byId('skinPreviewFigure'))
    const previewState = byId('skinPreviewState')
    const reset = byId('skinResetView')
    const gallery = byId('skinLibraryGrid')
    const emptyLibrary = byId('skinLibraryEmpty')
    const file = byId('skinFile')
    const pick = byId('skinPickFile')
    const remember = byId('skinRememberCurrent')
    const remove = byId('skinRemoveSaved')
    const close = byId('skinChangeClose')
    const apply = byId('skinChangeApply')
    const skinStatus = byId('skinChangeStatus')
    const libraryStatus = byId('skinLibraryStatus')
    const profileStatus = byId('skinProfileStatus')
    const retry = byId('skinReloadAppearance')
    const capes = byId('skinCapeSelect')
    const applyCape = byId('skinCapeApply')
    const capeStatus = byId('skinCapeStatus')
    let editor

    function updateControls(state) {
        const { selected, current, busy, loadingProfile } = state
        const image = selected.image
        const alreadyApplied = selected.blob === current.blob && model.value === current.model
        const legacy = image?.height === 32
        const storeReady = !state.loadingLibrary
        const canView = selected.ready

        for (const button of state.cards.values()) button.disabled = busy
        close.disabled = busy
        pick.disabled = busy || !storeReady
        models.disabled = busy || !image
        slim.disabled = legacy
        byId('skinLegacyNote').hidden = !legacy
        reset.disabled = !canView
        apply.disabled = busy || !image || alreadyApplied || loadingProfile
        remember.hidden = selected !== current || !current.image || state.remembered === current.blob
        remember.disabled = busy || !storeReady
        remove.hidden = selected.id == null || selected === current
        remove.disabled = busy
        capes.disabled = busy || !state.appearance || !state.appearance.capes.length
        applyCape.disabled = capes.disabled || capes.value === state.activeCape
        retry.disabled = loadingProfile || busy
    }

    function renderPreview(state) {
        const selected = state.selected
        if (selected.ready) preview.render(selected.image, model.value, state.capeImage)
        else preview.clear()
        previewState.textContent = selected.ready
            ? (selected.image ? '' : copy.defaultSkin)
            : (selected.failed ? copy.textureError : '')
        previewState.hidden = !previewState.textContent
    }

    function choose(state, entry) {
        state.selected = entry
        model.value = entry.image?.height === 32 ? 'classic' : entry.model
        for (const [item, button] of state.cards) {
            button.setAttribute('aria-pressed', String(entry === item))
        }
        renderPreview(state)
        updateControls(state)
    }

    function drawCard(state, entry) {
        const canvas = state.cards.get(entry)?.querySelector('canvas')
        if (canvas) drawThumbnail(canvas, entry.image, entry.model)
    }

    function renderGallery(state) {
        const focused = [...state.cards].find(([, button]) => button === document.activeElement)?.[0]
        state.cards.clear()
        const items = [state.current, ...[...state.saved.values()].reverse()]
        if (state.temporary) items.push(state.temporary)
        const buttons = items.map(entry => {
            const button = document.createElement('button')
            button.type = 'button'
            button.className = 'skin-library-item'
            button.setAttribute('aria-pressed', String(entry === state.selected))
            button.title = entry.name
            const canvas = document.createElement('canvas')
            canvas.width = 16
            canvas.height = 32
            canvas.setAttribute('aria-hidden', 'true')
            const label = document.createElement('span')
            label.textContent = entry.name
            button.append(canvas, label)
            button.addEventListener('click', () => {
                announce(skinStatus)
                choose(state, entry)
            })
            state.cards.set(entry, button)
            drawCard(state, entry)
            return button
        })
        gallery.replaceChildren(...buttons)
        emptyLibrary.hidden = state.loadingLibrary || state.saved.size > 0
        state.cards.get(focused)?.focus({ preventScroll: true })
        updateControls(state)
    }

    async function readImage(state, entry) {
        const image = await decodeSkin(entry.blob).catch(() => null)
        if (editor !== state) {
            image?.close()
            return false
        }
        entry.image = image
        entry.ready = Boolean(image)
        entry.failed = !image
        if (image) state.images.add(image)
        if (image?.height === 32) entry.model = 'classic'
        return Boolean(image)
    }

    function textureBlob(state, texture) {
        let request = state.textures.get(texture)
        if (!request) {
            request = invoke('appearance_texture', { texture }).then(encoded => {
                const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
                return new Blob([bytes], { type: 'image/png' })
            }).catch(error => {
                state.textures.delete(texture)
                throw error
            })
            state.textures.set(texture, request)
        }
        return request
    }

    function renderCapes(state) {
        const entries = [{ id: '', name: copy.noCape }, ...(state.appearance?.capes ?? [])]
        capes.replaceChildren(...entries.map(entry => {
            const option = document.createElement('option')
            option.value = entry.id
            const name = entry.name || copy.unnamedCape
            option.textContent = entry.id && entry.id === state.activeCape
                ? name + ' (' + copy.equipped + ')'
                : name
            return option
        }))
        capes.value = state.activeCape
    }

    async function showCape(state, revealBack) {
        const revision = ++state.capeRevision
        const cape = state.appearance?.capes.find(item => item.id === capes.value)
        state.capeImage = null
        if (revealBack && cape) preview.showBack()
        renderPreview(state)
        if (!cape) return

        try {
            if (!cape.texture) throw new Error()
            let image = state.capeImages.get(cape.texture)
            if (!image) {
                image = await createImageBitmap(await textureBlob(state, cape.texture))
                if (editor !== state || state.capeRevision !== revision) {
                    image.close()
                    return
                }
                const resolution = Math.max(1, image.width / 64)
                if (!Number.isInteger(resolution) || image.width < 22 || image.height < 17 * resolution) {
                    image.close()
                    throw new Error()
                }
                state.images.add(image)
                state.capeImages.set(cape.texture, image)
            }
            state.capeImage = image
            renderPreview(state)
        } catch {
            if (editor === state && state.capeRevision === revision) announce(capeStatus, copy.capePreviewError, 'error')
        }
    }

    async function loadAppearance(state) {
        state.loadingProfile = true
        retry.hidden = true
        announce(profileStatus, copy.loading)
        updateControls(state)
        try {
            const appearance = await invoke('account_appearance', { accountId: state.profile.id })
            if (editor !== state) return
            state.appearance = appearance
            state.activeCape = appearance.capes.find(cape => cape.active)?.id ?? ''
            renderCapes(state)
            announce(capeStatus, appearance.capes.length ? '' : copy.noOwnedCapes)
            void showCape(state, false)
            const current = state.current
            if (appearance.skin) {
                current.model = appearance.skin.model
                current.blob = await textureBlob(state, appearance.skin.texture)
                if (editor !== state) return
                if (!await readImage(state, current)) {
                    if (editor === state) throw new Error(copy.textureError)
                    return
                }
            } else {
                current.ready = true
            }
            announce(profileStatus)
        } catch (error) {
            if (editor !== state) return
            state.current.failed = true
            announce(profileStatus, typeof error === 'string' ? error : (error.message || copy.profileError), 'error')
            retry.hidden = false
        } finally {
            if (editor === state) {
                state.loadingProfile = false
                drawCard(state, state.current)
                if (state.selected === state.current) choose(state, state.current)
                else updateControls(state)
            }
        }
    }

    async function loadLibrary(state) {
        try {
            const stored = await skinLibrary.list()
            if (editor !== state) return
            for (const entry of stored) {
                state.saved.set(entry.id, entry)
                void readImage(state, entry).then(() => {
                    if (editor !== state) return
                    drawCard(state, entry)
                    if (state.selected === entry) choose(state, entry)
                })
            }
        } catch {
            if (editor === state) announce(libraryStatus, copy.libraryError, 'error')
        } finally {
            if (editor === state) {
                state.loadingLibrary = false
                renderGallery(state)
            }
        }
    }

    // Serialize edits and keep the draft available after a failed request.
    function bindAction(button, status, operation) {
        button.addEventListener('click', async () => {
            const state = editor
            if (!state || state.busy) return
            state.busy = true
            updateControls(state)
            panel.focus()
            announce(status)
            try {
                await operation(state)
            } catch (error) {
                announce(status, typeof error === 'string' ? error : copy.unavailable, 'error')
            } finally {
                state.busy = false
                updateControls(state)
                const focus = button.disabled || button.hidden ? close : button
                focus.focus({ preventScroll: true })
            }
        })
    }

    pick.addEventListener('click', () => file.click())
    file.addEventListener('change', async () => {
        const [blob] = file.files
        file.value = ''
        const state = editor
        if (!state || !blob || state.busy) return
        state.busy = true
        updateControls(state)
        announce(libraryStatus)
        const entry = { name: blob.name, model: 'classic', blob }
        try {
            if (!await readImage(state, entry)) {
                announce(libraryStatus, copy.invalidFile, 'error')
                return
            }
            state.temporary = null
            try {
                entry.id = await skinLibrary.add(entry.name, blob, entry.model)
                state.saved.set(entry.id, entry)
            } catch {
                state.temporary = entry
                announce(libraryStatus, copy.libraryError, 'error')
            }
            announce(skinStatus)
            choose(state, entry)
        } finally {
            state.busy = false
            renderGallery(state)
            const focus = state.selected === entry ? state.cards.get(entry) : pick
            focus?.focus({ preventScroll: true })
        }
    })

    reset.addEventListener('click', preview.reset)
    retry.addEventListener('click', () => void loadAppearance(editor))
    models.addEventListener('change', () => {
        announce(skinStatus)
        renderPreview(editor)
        updateControls(editor)
    })
    capes.addEventListener('change', () => {
        announce(capeStatus)
        updateControls(editor)
        void showCape(editor, true)
    })

    bindAction(remember, libraryStatus, async state => {
        const current = state.current
        const name = state.profile.name
        const id = await skinLibrary.add(name, current.blob, current.model).catch(() => { throw copy.libraryError })
        state.saved.set(id, { id, name, blob: current.blob, model: current.model, image: current.image, ready: true })
        state.remembered = current.blob
        announce(libraryStatus, copy.librarySaved, 'success')
        renderGallery(state)
    })

    bindAction(remove, libraryStatus, async state => {
        const entry = state.selected
        await skinLibrary.remove(entry.id).catch(() => { throw copy.libraryError })
        state.saved.delete(entry.id)
        if (state.remembered === entry.blob) state.remembered = null
        if (![state.current, ...state.saved.values()].some(item => item.image === entry.image)) {
            state.images.delete(entry.image)
            entry.image?.close()
        }
        choose(state, state.current)
        renderGallery(state)
    })

    bindAction(apply, skinStatus, async state => {
        const entry = state.selected
        const variant = model.value
        announce(skinStatus, copy.applying)
        const png = Array.from(new Uint8Array(await entry.blob.arrayBuffer()))
        await invoke('change_account_skin', { accountId: state.profile.id, png, variant })
        Object.assign(state.current, { blob: entry.blob, image: entry.image, model: variant, ready: true, failed: false })
        entry.model = variant
        drawCard(state, entry)
        drawCard(state, state.current)
        announce(skinStatus, copy.success, 'success')
        state.onApplied()
        if (entry.id != null) {
            await skinLibrary.setModel(entry.id, variant).catch(() => announce(libraryStatus, copy.libraryError, 'error'))
        }
    })

    bindAction(applyCape, capeStatus, async state => {
        const capeId = capes.value || null
        announce(capeStatus, copy.applyingCape)
        await invoke('change_account_cape', { accountId: state.profile.id, capeId })
        state.activeCape = capeId ?? ''
        renderCapes(state)
        announce(capeStatus, copy.capeSuccess, 'success')
    })

    return {
        open(profile, button, onApplied) {
            const current = { name: copy.currentSkin, model: 'classic' }
            const state = {
                profile, onApplied, current, selected: current, activeCape: '', capeRevision: 0,
                saved: new Map(), cards: new Map(), textures: new Map(), capeImages: new Map(), images: new Set(),
                loadingProfile: true, loadingLibrary: true
            }
            editor = state
            form.reset()
            byId('skinChangeAccountName').textContent = profile.name
            announce(skinStatus)
            announce(libraryStatus)
            announce(capeStatus)
            renderCapes(state)
            renderGallery(state)
            preview.reset()
            renderPreview(state)
            openDialog(panel, button, close, () => {
                editor = null
                preview.clear()
                for (const image of state.images) image.close()
            })
            void loadLibrary(state)
            void loadAppearance(state)
        }
    }
}
