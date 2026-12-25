// Only the pre-login check may start an automatic installation.
export async function runStartupUpdate(core, byId) {
    const title = byId('loadingTitle')
    const originalTitle = title.textContent
    const subtitle = byId('loadingSubtitle')
    const original = subtitle.textContent
    const bar = byId('loadingBar')
    const actions = byId('updateRecovery')
    const retry = byId('updateRetry')
    const skip = byId('updateSkip')
    while (true) {
        subtitle.textContent = '업데이트 확인 중…'
        let release
        try {
            release = await core.invoke('check_launcher_update')
        } catch {
            // Offline startup must still reach the existing launcher.
            break
        }
        if (!release) break
        const updating = 'v' + release.version + ' 업데이트 중'
        title.textContent = updating + '…'
        subtitle.textContent = '설치를 위해 런처가 잠시 닫혀요. 설치가 끝나면 자동으로 다시 열려요.'
        const progress = new core.Channel()
        progress.onmessage = ({ received, total }) => {
            if (!total) return
            const percent = Math.min(100, Math.floor(received / total * 100))
            bar.style.setProperty('--received', percent + '%')
            bar.classList.add('determinate')
            title.textContent = percent < 100 ? updating + '  ' + percent + '%' : '업데이트 파일 확인 중…'
        }
        const restartNotice = new core.Channel()
        restartNotice.onmessage = () => {
            progress.onmessage = () => {}
            title.textContent = '잠시 후 업데이트를 적용해요'
            bar.style.setProperty('--received', '100%')
            bar.classList.add('determinate')
        }
        try {
            await core.invoke('install_launcher_update', { version: release.version, progress, restartNotice })
            return
        } catch (error) {
            progress.onmessage = restartNotice.onmessage = () => {}
            title.textContent = originalTitle
            bar.classList.remove('determinate')
            bar.hidden = true
            subtitle.textContent = typeof error === 'string' ? error : '업데이트를 완료하지 못했어요.'
            actions.hidden = false
            const again = await new Promise(resolve => {
                retry.onclick = () => resolve(true)
                skip.onclick = () => resolve(false)
                retry.focus()
            })
            retry.onclick = skip.onclick = null
            actions.hidden = true
            bar.hidden = false
            if (!again) break
        }
    }
    subtitle.textContent = original
}
