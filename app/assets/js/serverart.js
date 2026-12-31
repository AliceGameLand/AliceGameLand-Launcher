const DEFAULT_BACKGROUND = 'assets/images/backgrounds/0.jpg'
const SNOW_VILLAGE_BACKGROUND = 'assets/images/backgrounds/servers/snow-village.png'

function getServerBackground(serverId){
    return serverId === 'AliceSnowVillage-26.2' ? SNOW_VILLAGE_BACKGROUND : DEFAULT_BACKGROUND
}

// Keep the previous picture until the most recent selection has decoded.
function createArtworkTransition(artwork){
    const view = artwork.ownerDocument.defaultView
    let revision = 0
    let outgoing
    return async function(background, alt, animate){
        const current = ++revision
        if(!animate){
            outgoing?.remove()
            artwork.src = background
            artwork.alt = alt
            return
        }
        if(artwork.getAttribute('src') === background) return
        const next = new view.Image()
        next.src = background
        try { await next.decode() } catch { return }
        if(current !== revision) return

        // If the player switches back mid-fade, continue from the visible blend.
        const opacity = outgoing?.getAttribute('src') === background
            ? 1 - Number(view.getComputedStyle(outgoing).opacity) : 1
        outgoing?.remove()
        const previous = artwork.cloneNode(false)
        previous.classList.add('home-art-outgoing')
        previous.alt = ''
        artwork.after(previous)
        outgoing = previous
        artwork.src = background
        artwork.alt = alt
        const duration = view.matchMedia('(prefers-reduced-motion: reduce)').matches ? 80 : 220
        const fade = previous.animate([{ opacity }, { opacity: 0 }], {
            duration: duration * opacity, easing: 'ease-in-out', fill: 'forwards'
        })
        await fade.finished.catch(() => {})
        previous.remove()
        if(outgoing === previous) outgoing = null
    }
}

module.exports = { DEFAULT_BACKGROUND, getServerBackground, createArtworkTransition }
