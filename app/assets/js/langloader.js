const fs = require('node:fs')
const path = require('node:path')
const toml = require('toml')

// Later files override individual labels while retaining English fallbacks.
const labels = new Map()
for (const id of ['en_US', 'ko_KR', '_custom']) {
    const file = path.join(__dirname, '..', 'lang', `${id}.toml`)
    const { ejs } = toml.parse(fs.readFileSync(file, 'utf8'))
    for (const [section, entries] of Object.entries(ejs)) {
        for (const [key, value] of Object.entries(entries)) {
            labels.set(`${section}.${key}`, value)
        }
    }
}

exports.queryEJS = function(id, placeholders = {}){
    let text = labels.get(id)
    if (text === undefined) throw new Error(`Missing translation: ${id}`)
    for (const [key, value] of Object.entries(placeholders)) {
        text = text.replace(`{${key}}`, value)
    }
    return text
}
