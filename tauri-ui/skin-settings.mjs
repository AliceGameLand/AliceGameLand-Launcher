/* global createImageBitmap */
import { createSkinPreview, decodeSkin, drawThumbnail } from './skin-preview.mjs'
import { skinLibrary } from './skin-library.mjs'

function announce(element, message = '', kind = '') {
    element.textContent = message
    element.dataset.kind = kind
}

function requestOnce(pending, key, load) {
    if (!pending.has(key)) pending.set(key, load().finally(() => pending.delete(key)))
    return pending.get(key)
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
    const pendingSkins = new Map()
    const pendingProfiles = new Map()
    const textures = new Map()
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
        models.disabled = busy || !image || (selected === current && loadingProfile)
        slim.disabled = legacy
        byId('skinLegacyNote').hidden = !legacy
        reset.disabled = !canView
        apply.disabled = busy || !image || alreadyApplied || loadingProfile
        remember.hidden = selected !== current || !current.image || state.remembered === current.blob
        remember.disabled = busy || !storeReady || loadingProfile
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
            : (selected.failed ? copy.textureError : copy.loading)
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
        if (canvas && entry.ready) drawThumbnail(canvas, entry.image, entry.model)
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

    function textureBlob(texture) {
        const cached = textures.get(texture)
        const request = cached ?? invoke('appearance_texture', { texture }).then(encoded => {
            const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
            return new Blob([bytes], { type: 'image/png' })
        }).catch(error => {
            if (textures.get(texture) === request) textures.delete(texture)
            throw error
        })
        // Texture hashes are immutable. Keep recent PNGs across editor openings.
        textures.delete(texture)
        textures.set(texture, request)
        if (textures.size > 24) textures.delete(textures.keys().next().value)
        return request
    }

    function savedSkin(accountId) {
        return requestOnce(pendingSkins, accountId, async () => {
            const skin = await invoke('account_skin_preview', { accountId })
            return skin && { ...skin, blob: await textureBlob(skin.texture) }
        })
    }

    async function setCurrentSkin(state, skin, verified) {
        const canUpdate = () => editor === state && (verified || !state.confirmedSkin)
        if (!canUpdate()) return
        const current = state.current
        if (skin) {
            const blob = skin.blob ?? await textureBlob(skin.texture)
            if (!canUpdate()) return
            const existingImage = current.texture === skin.texture ? current.image : null
            const image = existingImage ?? await decodeSkin(blob)
            if (!canUpdate()) {
                if (!existingImage) image?.close()
                return
            }
            if (!image) {
                textures.delete(skin.texture)
                throw new Error(copy.textureError)
            }
            state.images.add(image)
            const variant = image.height === 32 ? 'classic' : skin.model
            Object.assign(current, { texture: skin.texture, blob, image, model: variant, ready: true, failed: false })
        } else {
            Object.assign(current, { texture: null, blob: null, image: null, model: 'classic', ready: true, failed: false })
        }
        if (verified) state.confirmedSkin = true
        drawCard(state, current)
        if (state.selected === current) choose(state, current)
        else updateControls(state)
    }

    function renderCapes(state) {
        const owned = state.appearance?.capes
        const empty = owned ? (owned.length ? copy.noCape : copy.noOwnedCapes)
            : (state.loadingProfile ? copy.loading : copy.capeUnavailable)
        const entries = [{ id: '', name: empty }, ...(owned ?? [])]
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
        let image = state.capeImages.get(cape?.texture)
        state.capeImage = image ?? null
        if (revealBack && cape) preview.showBack()
        renderPreview(state)
        if (!cape || image) return

        try {
            if (!cape.texture) throw new Error()
            image = await createImageBitmap(await textureBlob(cape.texture))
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
            state.capeImage = image
            renderPreview(state)
        } catch {
            if (editor === state && state.capeRevision === revision) {
                textures.delete(cape.texture)
                announce(capeStatus, copy.capePreviewError, 'error')
            }
        }
    }

    async function loadAppearance(state) {
        state.loadingProfile = true
        retry.hidden = true
        announce(profileStatus)
        if (!state.appearance) renderCapes(state)
        updateControls(state)
        try {
            const accountId = state.profile.id
            const appearance = await requestOnce(pendingProfiles, accountId, () => invoke('account_appearance', { accountId }))
            if (editor !== state) return
            state.appearance = appearance
            state.activeCape = appearance.capes.find(cape => cape.active)?.id ?? ''
            renderCapes(state)
            void showCape(state, false)
            await setCurrentSkin(state, appearance.skin, true)
        } catch (error) {
            if (editor !== state) return
            state.current.failed = !state.current.ready
            announce(profileStatus, typeof error === 'string' ? error : (error.message || copy.profileError), 'error')
            retry.hidden = false
        } finally {
            if (editor === state) {
                state.loadingProfile = false
                if (!state.appearance) renderCapes(state)
                if (state.selected === state.current) renderPreview(state)
                updateControls(state)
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
        state.confirmedSkin = true
        Object.assign(state.current, { texture: null, blob: entry.blob, image: entry.image, model: variant, ready: true, failed: false })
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
        prefetch(accountId) {
            void savedSkin(accountId).catch(() => {})
        },
        open(profile, button, onApplied) {
            const current = { name: copy.currentSkin, model: 'classic' }
            const state = {
                profile, onApplied, current, selected: current, activeCape: '', capeRevision: 0,
                saved: new Map(), cards: new Map(), capeImages: new Map(), images: new Set(),
                confirmedSkin: false, loadingProfile: true, loadingLibrary: true
            }
            editor = state
            form.reset()
            byId('skinChangeAccount').textContent = profile.name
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
            // Render the last known skin while account ownership and capes are checked.
            void savedSkin(profile.id).then(skin => {
                if (skin) return setCurrentSkin(state, skin, false)
            }).catch(() => {})
            void loadLibrary(state)
            void loadAppearance(state)
        }
    }
}
