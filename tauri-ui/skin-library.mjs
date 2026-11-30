/* global indexedDB */
let database

function openLibrary() {
    if (database) return database
    database = new Promise((resolve, reject) => {
        const request = indexedDB.open('alice-skin-library', 1)
        request.onupgradeneeded = () => request.result.createObjectStore('skins', { keyPath: 'id', autoIncrement: true })
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
            const db = request.result
            db.onversionchange = () => {
                db.close()
                database = undefined
            }
            resolve(db)
        }
    }).catch(error => {
        database = undefined
        throw error
    })
    return database
}

async function access(mode, operation) {
    const db = await openLibrary()
    return new Promise((resolve, reject) => {
        const transaction = db.transaction('skins', mode)
        const request = operation(transaction.objectStore('skins'))
        transaction.oncomplete = () => resolve(request.result)
        transaction.onabort = () => reject(transaction.error ?? request.error)
    })
}

export const skinLibrary = {
    list() {
        return access('readonly', store => store.getAll())
    },
    add(name, blob, model) {
        return access('readwrite', store => store.add({ name, blob, model }))
    },
    setModel(id, model) {
        return access('readwrite', store => {
            const request = store.get(id)
            request.onsuccess = () => {
                if (request.result) store.put({ ...request.result, model })
            }
            return request
        })
    },
    remove(id) {
        return access('readwrite', store => store.delete(id))
    }
}
