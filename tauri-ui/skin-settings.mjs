/* global createImageBitmap */
import { createSkinPreview, decodeSkin, drawThumbnail } from './skin-preview.mjs'
import { skinLibrary } from './skin-library.mjs'
import { createOptionPicker } from './option-picker.mjs'

const maxStoredTextures = 48
const maxTextureBytes = 1024 * 1024

function textureUrl(texture) {
    return 'https://textures.minecraft.net/texture/' + texture
}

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
    const file = byId('skinFile')
    const pick = byId('skinPickFile')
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
    const preparedPreviews = new Map()
    const pendingProfiles = new Map()
    const textures = new Map()
    const storedBlobs = new WeakSet()
    let textureCache
    let editor
    const capePicker = createOptionPicker(capes, byId('skinCapeOptions'), value => {
        const state = editor
        state.capeDraft = value
        announce(capeStatus)
        updateControls(state)
        void showCape(state, state.ownedCapes.find(item => item.id === value), true)
    }, drawCapeThumbnail)

    async function drawCapeThumbnail(canvas, entry) {
        canvas.dataset.texture = entry.texture ?? ''
        canvas.hidden = true
        if (!entry.texture) return
        const image = await loadCapeImage(editor, entry.texture).catch(() => null)
        if (!image || canvas.dataset.texture !== entry.texture) return
        const scale = Math.max(1, image.width / 64)
        const context = canvas.getContext('2d')
        context.imageSmoothingEnabled = false
        context.clearRect(0, 0, 10, 16)
        // The cape's outer face is the first 10 by 16 rectangle in the atlas.
        context.drawImage(image, scale, scale, 10 * scale, 16 * scale, 0, 0, 10, 16)
        canvas.hidden = false
    }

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
        remove.hidden = selected.id == null || selected === current
        remove.disabled = busy
        capes.disabled = busy || !state.ownedCapes?.length
        if (capes.disabled) capePicker.close()
        applyCape.disabled = capes.disabled || !state.confirmedCapes || capes.value === state.activeCape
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

    function openTextureCache() {
        textureCache ??= Promise.resolve()
            .then(() => document.defaultView.caches?.open('alice-appearance-textures'))
            .catch(() => null)
        return textureCache
    }

    async function readTexture(texture) {
        const cache = await openTextureCache()
        const key = textureUrl(texture)
        const stored = await cache?.match(key).catch(() => null)
        if (stored) {
            const blob = await stored.blob().catch(() => null)
            if (blob?.type === 'image/png' && blob.size > 0 && blob.size <= maxTextureBytes) {
                storedBlobs.add(blob)
                return blob
            }
            await cache.delete(key).catch(() => {})
        }
        const encoded = await invoke('appearance_texture', { texture })
        const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
        return new Blob([bytes], { type: 'image/png' })
    }

    function rememberTexture(texture, blob) {
        if (storedBlobs.has(blob) || blob.size > maxTextureBytes) return
        storedBlobs.add(blob)
        // Store validated PNGs separately from the user's skin library.
        void openTextureCache().then(async cache => {
            if (!cache) return
            await cache.put(textureUrl(texture), new Response(blob))
            const keys = await cache.keys()
            if (keys.length > maxStoredTextures) {
                await Promise.all(keys.slice(0, keys.length - maxStoredTextures).map(key => cache.delete(key)))
            }
        }).catch(() => {})
    }

    async function forgetTexture(texture) {
        if (!texture) return
        textures.delete(texture)
        const cache = await openTextureCache()
        await cache?.delete(textureUrl(texture)).catch(() => {})
    }

    function textureBlob(texture) {
        const cached = textures.get(texture)
        const request = cached ?? readTexture(texture).catch(error => {
            if (textures.get(texture) === request) textures.delete(texture)
            throw error
        })
        // Texture hashes are immutable. Keep recent PNGs across editor openings.
        textures.delete(texture)
        textures.set(texture, request)
        if (textures.size > 24) textures.delete(textures.keys().next().value)
        return request
    }

    function preparePreview(accountId) {
        const previous = preparedPreviews.get(accountId)
        if (previous && previous.expiresAt > Date.now()) return previous

        const saved = invoke('account_appearance_preview', { accountId })
        let publicRequest
        // Older installs may need the public profile for both the skin and the equipped cape.
        const publicProfile = () => publicRequest ??= invoke('account_public_appearance', { accountId })
        const skin = saved.then(async data => {
            const current = data.skin ?? (await publicProfile()).skin
            return current && { ...current, blob: await textureBlob(current.texture) }
        })
        const capePreview = saved.then(async data => {
            if (data.capes) return { owned: data.capes }
            const { cape } = await publicProfile()
            return { equipped: cape ? { texture: cape } : null }
        })
        const prepared = { skin, capes: capePreview, expiresAt: Date.now() + 30_000 }
        preparedPreviews.delete(accountId)
        preparedPreviews.set(accountId, prepared)
        if (preparedPreviews.size > 8) preparedPreviews.delete(preparedPreviews.keys().next().value)
        void Promise.allSettled([skin, capePreview]).then(results => {
            if (preparedPreviews.get(accountId) === prepared && results.some(result => result.status === 'rejected')) {
                preparedPreviews.delete(accountId)
            }
        })
        return prepared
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
                await forgetTexture(skin.texture)
                throw new Error(copy.textureError)
            }
            rememberTexture(skin.texture, blob)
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
        const owned = state.ownedCapes
        const empty = owned ? (owned.length ? copy.noCape : copy.noOwnedCapes)
            : (state.loadingProfile ? copy.loading : copy.capeUnavailable)
        const entries = [{ id: '', name: empty }, ...(owned ?? [])]
        capePicker.setOptions(entries.map(entry => {
            const name = entry.name || copy.unnamedCape
            return { ...entry, name: entry.active ? name + ' (' + copy.equipped + ')' : name }
        }), state.capeDraft ?? state.activeCape)
    }

    function setCapeOptions(state, owned) {
        const previous = state.ownedCapes
        const sameOptions = previous?.length === owned.length && owned.every((cape, index) => {
            const before = previous[index]
            return cape.id === before.id && cape.name === before.name &&
                cape.active === before.active && cape.texture === before.texture
        })
        state.ownedCapes = owned
        state.activeCape = owned.find(cape => cape.active)?.id ?? ''
        if (state.capeDraft && !owned.some(cape => cape.id === state.capeDraft)) state.capeDraft = undefined
        if (!sameOptions) renderCapes(state)
        updateControls(state)

        const selected = owned.find(cape => cape.id === capes.value)
        void showCape(state, selected)
        // Warm a few alternatives after requesting the texture currently displayed.
        const nearby = owned.filter(cape => cape.texture && cape !== selected).slice(0, 4)
        for (const cape of nearby) void textureBlob(cape.texture).catch(() => {})
    }

    function loadCapeImage(state, texture) {
        const previous = state.capeImages.get(texture)
        if (previous) return previous
        const request = textureBlob(texture).then(async blob => {
            const image = await createImageBitmap(blob)
            if (editor !== state) {
                image.close()
                return null
            }
            const resolution = Math.max(1, image.width / 64)
            if (!Number.isInteger(resolution) || image.width < 22 || image.height < 17 * resolution) {
                image.close()
                throw new Error()
            }
            rememberTexture(texture, blob)
            state.images.add(image)
            return image
        }).catch(async error => {
            state.capeImages.delete(texture)
            if (editor === state) await forgetTexture(texture)
            throw error
        })
        state.capeImages.set(texture, request)
        return request
    }

    async function showCape(state, cape, revealBack = false) {
        if (revealBack && cape) preview.showBack()
        const texture = cape?.texture ?? null
        if (state.capeTexture === texture && (texture || !cape)) return
        state.capeTexture = texture
        const revision = ++state.capeRevision
        if (!cape) {
            state.capeImage = null
            renderPreview(state)
            return
        }

        try {
            if (!texture) throw new Error()
            const image = await loadCapeImage(state, texture)
            if (editor !== state || state.capeRevision !== revision) return
            state.capeImage = image
            renderPreview(state)
        } catch {
            if (editor !== state || state.capeRevision !== revision) return
            state.capeTexture = undefined
            state.capeImage = null
            renderPreview(state)
            announce(capeStatus, copy.capePreviewError, 'error')
        }
    }

    async function loadAppearance(state) {
        state.loadingProfile = true
        state.confirmedCapes = false
        retry.hidden = true
        announce(profileStatus)
        if (!state.ownedCapes) renderCapes(state)
        updateControls(state)
        try {
            const accountId = state.profile.id
            const appearance = await requestOnce(pendingProfiles, accountId, () => invoke('account_appearance', { accountId }))
            preparedPreviews.delete(accountId)
            if (editor !== state) return
            state.confirmedCapes = true
            announce(capeStatus)
            setCapeOptions(state, appearance.capes)
            await setCurrentSkin(state, appearance.skin, true)
        } catch (error) {
            if (editor !== state) return
            state.current.failed = !state.current.ready
            announce(profileStatus, typeof error === 'string' ? error : (error.message || copy.profileError), 'error')
            retry.hidden = false
        } finally {
            if (editor === state) {
                state.loadingProfile = false
                if (!state.ownedCapes) renderCapes(state)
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
    bindAction(remove, libraryStatus, async state => {
        const entry = state.selected
        await skinLibrary.remove(entry.id).catch(() => { throw copy.libraryError })
        state.saved.delete(entry.id)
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
        preparedPreviews.delete(state.profile.id)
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
        preparedPreviews.delete(state.profile.id)
        state.capeDraft = undefined
        const updated = state.ownedCapes.map(cape => ({ ...cape, active: cape.id === capeId }))
        setCapeOptions(state, updated)
        announce(capeStatus, copy.capeSuccess, 'success')
    })

    return {
        prefetch(accountId) {
            const { capes } = preparePreview(accountId)
            void capes.then(({ owned, equipped }) => {
                const cape = owned ? owned.find(item => item.active) : equipped
                if (cape?.texture) return textureBlob(cape.texture)
            }).catch(() => {})
        },
        forget(accountId) {
            preparedPreviews.delete(accountId)
        },
        open(profile, button, onApplied) {
            const current = { name: copy.currentSkin, model: 'classic' }
            const state = {
                profile, onApplied, current, selected: current, activeCape: '', capeRevision: 0,
                saved: new Map(), cards: new Map(), capeImages: new Map(), images: new Set(),
                confirmedSkin: false, confirmedCapes: false, loadingProfile: true, loadingLibrary: true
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
                capePicker.close()
                preview.clear()
                for (const image of state.images) image.close()
            })
            // Start the skin and equipped cape together while ownership is refreshed.
            const prepared = preparePreview(profile.id)
            void prepared.skin.then(skin => setCurrentSkin(state, skin, false)).catch(() => {})
            void prepared.capes.then(({ owned, equipped }) => {
                if (editor !== state || state.confirmedCapes) return
                if (owned) setCapeOptions(state, owned)
                else return showCape(state, equipped)
            }).catch(() => {})
            void loadLibrary(state)
            void loadAppearance(state)
        }
    }
}
