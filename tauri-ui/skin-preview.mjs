/* global createImageBitmap */
const maxPngBytes = 1024 * 1024
const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]

export async function decodeSkin(blob) {
    if (blob.size < 33 || blob.size > maxPngBytes) return null
    const bytes = new Uint8Array(await blob.slice(0, 24).arrayBuffer())
    if (!pngHeader.every((byte, index) => bytes[index] === byte)) return null
    const header = new DataView(bytes.buffer)
    const height = header.getUint32(20)
    if (header.getUint32(16) !== 64 || (height !== 32 && height !== 64)) return null
    const image = await createImageBitmap(blob).catch(() => null)
    if (image?.width === 64 && image.height === height) return image
    image?.close()
    return null
}

function parts(model, legacy) {
    const arm = model === 'slim' && !legacy ? 3 : 4
    const armX = 4 + arm / 2
    // Positions are relative to the center of the 32-pixel-tall player model.
    return [
        { x: 0, y: -12, size: [8, 8, 8], uv: [0, 0], layer: [32, 0], inflate: .5, color: '#b2b5b4' },
        { x: 0, y: -2, size: [8, 12, 4], uv: [16, 16], layer: [16, 32], color: '#8e9ba7' },
        { x: -armX, y: -2, size: [arm, 12, 4], uv: [40, 16], layer: [40, 32], color: '#8e9ba7' },
        { x: armX, y: -2, size: [arm, 12, 4], uv: legacy ? [40, 16] : [32, 48], layer: [48, 48], mirror: legacy, color: '#8e9ba7' },
        { x: -2, y: 10, size: [4, 12, 4], uv: [0, 16], layer: [0, 32], color: '#6c7988' },
        { x: 2, y: 10, size: [4, 12, 4], uv: legacy ? [0, 16] : [16, 48], layer: [0, 48], mirror: legacy, color: '#6c7988' }
    ]
}

function paint(context, image, rect, left, top, mirror, color, resolution = 1) {
    const [x, y, width, height] = rect
    if (!image) {
        context.fillStyle = color
        context.fillRect(left, top, width, height)
        return
    }
    context.save()
    if (mirror) {
        context.translate(left + width, top)
        context.scale(-1, 1)
        left = top = 0
    }
    context.imageSmoothingEnabled = false
    context.drawImage(image, x * resolution, y * resolution, width * resolution, height * resolution, left, top, width, height)
    context.restore()
}

export function drawThumbnail(canvas, image, model) {
    const context = canvas.getContext('2d')
    const legacy = image?.height === 32
    context.clearRect(0, 0, 16, 32)
    for (const part of parts(model, legacy)) {
        const [width, height, depth] = part.size
        const [u, v] = part.uv
        const left = 8 + part.x - width / 2
        const top = 16 + part.y - height / 2
        paint(context, image, [u + depth, v + depth, width, height], left, top, part.mirror, part.color)
        if (image && (!legacy || part.inflate)) {
            const [overlayU, overlayV] = part.layer
            paint(context, image, [overlayU + depth, overlayV + depth, width, height], left, top)
        }
    }
}

function cube(document, part, image, uv, inflate, resolution = 1) {
    const [width, height, depth] = part.size
    const [u, v] = uv
    const faces = [
        [u + depth, v + depth, width, height, '', depth / 2, 1],
        [u + width + 2 * depth, v + depth, width, height, 'rotateY(180deg)', depth / 2, .94],
        [part.mirror ? u + depth + width : u, v + depth, depth, height, 'rotateY(-90deg)', width / 2, .86],
        [part.mirror ? u : u + depth + width, v + depth, depth, height, 'rotateY(90deg)', width / 2, .9],
        [u + depth, v, width, depth, 'rotateX(90deg)', height / 2, 1.04],
        [u + depth + width, v, width, depth, 'rotateX(-90deg)', height / 2, .78]
    ]
    const pixels = value => 'calc(' + value + 'px * var(--skin-scale))'
    const box = document.createElement('div')
    box.className = 'skin-cube'
    box.style.transform = 'translate3d(' + [part.x, part.y, part.z ?? 0].map(pixels).join(',') + ') ' + (part.rotation ?? '')
    for (const [x, y, w, h, rotation, distance, light] of faces) {
        const face = document.createElement('canvas')
        // Expand texels before the browser projects the face in 3D.
        face.width = w * 8
        face.height = h * 8
        face.style.width = pixels(w + 2 * inflate)
        face.style.height = pixels(h + 2 * inflate)
        face.style.left = pixels(-(w / 2 + inflate))
        face.style.top = pixels(-(h / 2 + inflate))
        face.style.transform = rotation + ' translateZ(' + pixels(distance + inflate) + ')'
        face.style.filter = 'brightness(' + light + ')'
        const context = face.getContext('2d')
        context.scale(8, 8)
        paint(context, image, [x, y, w, h], 0, 0, part.mirror, part.color, resolution)
        box.append(face)
    }
    return box
}

export function createSkinPreview(stage, figure) {
    const document = figure.ownerDocument
    let yaw, pitch, drag
    let renderedSkin, renderedModel, renderedCape, capeNode
    const rotate = () => {
        figure.style.transform = 'rotateX(' + pitch + 'deg) rotateY(' + yaw + 'deg)'
    }
    function reset() {
        yaw = -23
        pitch = -9
        rotate()
    }
    function turn(horizontal, vertical) {
        yaw = (yaw + horizontal) % 360
        pitch = Math.max(-85, Math.min(85, pitch + vertical))
        rotate()
    }
    stage.addEventListener('pointerdown', event => {
        if (event.button !== 0 || drag) return
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
        stage.setPointerCapture(event.pointerId)
        stage.dataset.dragging = ''
        stage.focus({ preventScroll: true })
    })
    stage.addEventListener('pointermove', event => {
        if (drag?.id !== event.pointerId) return
        turn((event.clientX - drag.x) * .8, (drag.y - event.clientY) * .65)
        drag.x = event.clientX
        drag.y = event.clientY
    })
    stage.addEventListener('lostpointercapture', event => {
        if (drag?.id !== event.pointerId) return
        drag = null
        delete stage.dataset.dragging
    })
    stage.addEventListener('keydown', event => {
        const turns = { ArrowLeft: [-15, 0], ArrowRight: [15, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }
        if (event.key === 'Home') reset()
        else if (Object.hasOwn(turns, event.key)) turn(...turns[event.key])
        else return
        event.preventDefault()
    })
    reset()
    return {
        reset,
        showBack() {
            yaw = 160
            pitch = -8
            rotate()
        },
        render(image, model, cape) {
            if (renderedSkin !== image || renderedModel !== model) {
                const legacy = image?.height === 32
                const nodes = []
                for (const part of parts(model, legacy)) {
                    nodes.push(cube(document, part, image, part.uv, 0))
                    if (image && (!legacy || part.inflate)) {
                        nodes.push(cube(document, part, image, part.layer, part.inflate ?? .25))
                    }
                }
                if (capeNode) nodes.push(capeNode)
                figure.replaceChildren(...nodes)
                renderedSkin = image
                renderedModel = model
            }
            if (renderedCape !== cape) {
                capeNode?.remove()
                capeNode = null
                if (cape) {
                    // Rotate the cape's texture front outward and let its hem trail behind the shoulders.
                    const part = { x: 0, y: 0, z: -4.25, size: [10, 16, 1], rotation: 'rotateX(-11deg) rotateY(180deg)' }
                    capeNode = cube(document, part, cape, [0, 0], 0, Math.max(1, cape.width / 64))
                    figure.append(capeNode)
                }
                renderedCape = cape
            }
        },
        clear() {
            if (renderedModel === undefined) return
            figure.replaceChildren()
            renderedSkin = undefined
            renderedModel = undefined
            renderedCape = undefined
            capeNode = null
        }
    }
}
