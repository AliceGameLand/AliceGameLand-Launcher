const DEFAULT_BACKGROUND = 'assets/images/backgrounds/0.jpg'
const SNOW_VILLAGE_BACKGROUND = 'assets/images/backgrounds/servers/snow-village.png'

function getServerBackground(serverId){
    return serverId === 'AliceSnowVillage-26.2' ? SNOW_VILLAGE_BACKGROUND : DEFAULT_BACKGROUND
}

module.exports = { DEFAULT_BACKGROUND, getServerBackground }
