const icons = Object.freeze({
    'AliceTalk': 'alice-talk.png',
    'AliceDiamond-26.2': 'diamond.png',
    'AliceVrMinigames-26.2': 'minigames.png',
    'BurcomPvP-26.3': 'pvp.png',
    'AliceTailTag-26.2': 'hyean-minigames-2.png',
    'AliceGameLand-26.2': 'alice.png',
    'AliceCrimeScene-26.2': 'crime-scene.png',
    'AliceCrimeScene2-26.2': 'crime-scene-2.png',
    'AliceMimesis-26.2': 'mimesis.png',
    'AliceSnowVillage-26.2': 'snow-village.png'
})

// Home and settings must resolve the same bundled icon, including offline use.
exports.getServerIcon = function(server){
    return Object.hasOwn(icons, server.id)
        ? 'assets/images/server-icons/' + icons[server.id]
        : server.icon || 'assets/images/SealCircle.png'
}
