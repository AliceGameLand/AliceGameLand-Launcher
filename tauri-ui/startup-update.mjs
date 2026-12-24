// Only the pre-login check may start an automatic installation.
export async function runStartupUpdate(core, byId) {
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
        subtitle.textContent = 'v' + release.version + ' 업데이트를 받는 중…'
        const progress = new core.Channel()
        progress.onmessage = ({ received, total }) => {
            if (!total) return
            const percent = Math.min(100, Math.floor(received / total * 100))
            bar.style.setProperty('--received', percent + '%')
            bar.classList.add('determinate')
            subtitle.textContent = percent < 100
                ? 'v' + release.version + ' 업데이트 중  ' + percent + '%'
                : '서명을 확인하고 런처를 다시 시작합니다…'
        }
        try {
            await core.invoke('install_launcher_update', { version: release.version, progress })
            return
        } catch (error) {
            progress.onmessage = () => {}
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
