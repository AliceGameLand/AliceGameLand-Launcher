/* global createImageBitmap */
const maxPngBytes = 1024 * 1024
const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]

function pngHeight(bytes) {
    if (bytes.length < 33 || !pngHeader.every((byte, index) => bytes[index] === byte)) return 0
    const header = new DataView(bytes.buffer)
    const height = header.getUint32(20)
    return header.getUint32(16) === 64 && (height === 32 || height === 64) ? height : 0
}

function drawPreview(canvas, image, model) {
    const context = canvas.getContext('2d')
    context.clearRect(0, 0, canvas.width, canvas.height)
    const arm = model === 'slim' ? 3 : 4
    const draw = (x, y, width, height, left, top) => context.drawImage(image, x, y, width, height, left, top, width, height)
    draw(8, 8, 8, 8, 4, 0)
    draw(40, 8, 8, 8, 4, 0)
    draw(20, 20, 8, 12, 4, 8)
    draw(44, 20, arm, 12, 4 - arm, 8)
    draw(4, 20, 4, 12, 4, 20)

    if (image.height === 32) {
        // Legacy skins mirror the same limb textures on the other side.
        context.save()
        context.translate(canvas.width, 0)
        context.scale(-1, 1)
        draw(44, 20, arm, 12, 4 - arm, 8)
        draw(4, 20, 4, 12, 4, 20)
        context.restore()
    } else {
        draw(36, 52, arm, 12, 12, 8)
        draw(20, 52, 4, 12, 8, 20)
        draw(20, 36, 8, 12, 4, 8)
        draw(44, 36, arm, 12, 4 - arm, 8)
        draw(52, 52, arm, 12, 12, 8)
        draw(4, 36, 4, 12, 4, 20)
        draw(4, 52, 4, 12, 8, 20)
    }
}

export function createSkinSettings(document, openDialog, upload) {
    const byId = id => document.getElementById(id)
    const panel = byId('skinChangeContent')
    const form = byId('skinChangeForm')
    const model = form.elements.skinModel
    const preview = byId('skinPreview')
    const previewEmpty = byId('skinPreviewEmpty')
    const file = byId('skinFile')
    const filename = byId('skinFilename')
    const pick = byId('skinPickFile')
    const models = byId('skinModels')
    const slim = byId('skinSlim')
    const legacyNote = byId('skinLegacyNote')
    const close = byId('skinChangeClose')
    const apply = byId('skinChangeApply')
    const status = byId('skinChangeStatus')
    let editor

    function showStatus(text = '', kind = '') {
        status.textContent = text
        status.dataset.kind = kind
    }

    function updateControls() {
        const { draft, applying } = editor
        pick.disabled = models.disabled = close.disabled = applying
        apply.disabled = applying || !draft?.image || draft.appliedModel === model.value
    }

    function resetPreview(name = '') {
        filename.textContent = filename.title = name
        preview.hidden = legacyNote.hidden = true
        previewEmpty.hidden = false
        slim.disabled = false
        showStatus()
        updateControls()
    }

    pick.addEventListener('click', () => file.click())
    file.addEventListener('change', async () => {
        const selected = file.files[0]
        file.value = ''
        if (!selected || !editor || editor.applying) return

        editor.draft?.image?.close()
        const draft = {}
        editor.draft = draft
        resetPreview(selected.name)
        if (selected.size > maxPngBytes) {
            showStatus(panel.dataset.invalidFile, 'error')
            return
        }

        const buffer = await selected.arrayBuffer().catch(() => null)
        if (editor?.draft !== draft) return
        if (!buffer) {
            showStatus(panel.dataset.readError, 'error')
            return
        }

        const png = new Uint8Array(buffer)
        const height = pngHeight(png)
        const image = height ? await createImageBitmap(new Blob([png], { type: 'image/png' })).catch(() => null) : null
        if (editor?.draft !== draft) {
            image?.close()
            return
        }
        if (!image || image.width !== 64 || image.height !== height) {
            image?.close()
            showStatus(panel.dataset.invalidFile, 'error')
            return
        }

        draft.png = png
        draft.image = image
        if (height === 32) model.value = 'classic'
        slim.disabled = height === 32
        legacyNote.hidden = height !== 32
        drawPreview(preview, image, model.value)
        preview.hidden = false
        previewEmpty.hidden = true
        updateControls()
    })

    models.addEventListener('change', () => {
        const draft = editor?.draft
        if (!draft?.image) return
        const applied = draft.appliedModel === model.value
        showStatus(applied ? panel.dataset.success : '', applied ? 'success' : '')
        drawPreview(preview, draft.image, model.value)
        updateControls()
    })

    apply.addEventListener('click', async () => {
        const { draft, profile, onApplied } = editor
        const variant = model.value
        editor.applying = true
        updateControls()
        panel.focus()
        showStatus(panel.dataset.applying)
        try {
            await upload(profile.id, draft.png, variant)
        } catch (error) {
            editor.applying = false
            updateControls()
            showStatus(typeof error === 'string' ? error : panel.dataset.unavailable, 'error')
            apply.focus()
            return
        }
        draft.appliedModel = variant
        editor.applying = false
        updateControls()
        showStatus(panel.dataset.success, 'success')
        onApplied()
        close.focus()
    })

    return {
        open(profile, button, onApplied) {
            editor = { profile, onApplied, applying: false }
            form.reset()
            byId('skinChangeAccountName').textContent = profile.name
            resetPreview()
            openDialog(panel, button, close, () => {
                editor.draft?.image?.close()
                editor = null
            })
        }
    }
}
