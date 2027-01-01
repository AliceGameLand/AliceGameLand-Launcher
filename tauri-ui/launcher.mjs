/* global document, window */
import { runStartupUpdate } from './startup-update.mjs'
import serverArt from './assets/js/serverart.js.mjs'
import serverIcon from './assets/js/servericon.js.mjs'
import uiClick from './assets/js/uiclick.js.mjs'
import { createJavaSettings } from './java-settings.mjs'
import { createSkinSettings } from './skin-settings.mjs'
import { launchHelp } from './launch-help.mjs'

const byId = id => document.getElementById(id)
const { core, window: windowApi } = window.__TAURI__
const frame = windowApi.getCurrentWindow()
const startupLoading = window.aliceUpdated ? Promise.resolve() : new Promise(resolve => window.setTimeout(resolve, 2200))
uiClick.bindUiClickSound(document, window)
const loginButton = byId('loginOptionMicrosoft')
const homeList = byId('homeServerList')
const setupList = byId('firstServerList')
const retryVisibility = byId('retryServerVisibility')
const changeServerAccount = byId('changeServerAccount')
const accountButton = byId('avatarOverlay')
const accountDropdown = byId('accountDropdown')
const overlay = byId('overlayContainer')
const acknowledge = byId('overlayAcknowledge')
const playButton = byId('launch_button')
const launchDetails = byId('launch_details')
const launchStage = byId('launch_details_text')
const initialLaunchStage = launchStage.textContent
const launchProgress = byId('launch_progress')
const launchPercent = byId('launch_progress_label')
const launchAmount = byId('launch_progress_amount')
const homeStatus = byId('homeServerStatus')
const homeArtwork = document.querySelector('.home-art')
const defaultArtworkAlt = homeArtwork.alt
const setArtwork = serverArt.createArtworkTransition(homeArtwork)
let needsServerSelection
let availableServers = []
let activeServer
let homeServer
let activeProfile
let accountActionInProgress = false
const avatarRequests = new Map()
let visibleView
let viewFade
let viewRevision = 0
let homeInitialized = false
let refreshMods
let statusRequest = 0
let selectedGameDirectory = null
const javaSettings = createJavaSettings(document,
    current => core.invoke('choose_java_executable', { current }),
    (error, opener) => showError('Java 실행 파일을 선택하지 못했어요', error, opener)
)
const skinSettings = createSkinSettings(document, openDialog, (command, args) => core.invoke(command, args))
const settingsTabs = [...document.querySelectorAll('.settingsNavItem')]
const launcherSettings = byId('settingsTabLauncher')
const gameDirectory = launcherSettings.querySelector('[cValue=DataDirectory]')
const chooseGameDirectory = launcherSettings.querySelector('.settingsFileSelButton')
const hideLauncherWhilePlaying = byId('hideLauncherWhilePlaying')
const gameFields = {
    resWidth: byId('settingsGameWidth'),
    resHeight: byId('settingsGameHeight'),
    fullscreen: document.querySelector('[cValue=Fullscreen]'),
    lowSpec: byId('lowSpec'),
    autoConnect: document.querySelector('[cValue=AutoConnect]'),
    launchDetached: document.querySelector('[cValue=LaunchDetached]')
}
const gameDefaults = { resWidth: 1280, resHeight: 720, fullscreen: false, lowSpec: false, autoConnect: true, launchDetached: true }

for (const [suffix, action] of [['close', 'close'], ['minimize', 'minimize'], ['restoredown', 'toggleMaximize']]) {
    const control = byId('frameButton_' + suffix) ?? byId('frameButtonDarwin_' + suffix)
    control.addEventListener('click', () => frame[action]())
}
const titleBar = byId('frameBar')
if (titleBar.classList.contains('frame-mac')) {
    titleBar.addEventListener('mousedown', event => {
        if (event.button !== 0 || event.ctrlKey || event.target.closest('.frame-controls, .frame-home-actions')) return
        event.preventDefault()
        if (event.detail === 2) void frame.toggleMaximize()
        else void frame.startDragging()
    })
} else {
    for (const area of titleBar.querySelectorAll('.frame-brand, .frame-spacer')) {
        area.setAttribute('data-tauri-drag-region', '')
    }
}

async function showView(id) {
    closeAccountDropdown()
    if (!visibleView) await startupLoading
    const revision = ++viewRevision
    viewFade?.cancel()
    const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (animate && visibleView && visibleView !== id) {
        viewFade = byId(visibleView).animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-in-out', fill: 'forwards' })
        await viewFade.finished.catch(() => {})
        if (revision !== viewRevision) return
        viewFade.cancel()
    }
    visibleView = id
    byId('main').style.display = 'block'
    for (const view of ['loginOptionsContainer', 'waitingContainer', 'serverSetupContainer', 'landingContainer', 'settingsContainer']) {
        byId(view).style.display = view === id ? 'grid' : 'none'
    }
    byId('frameHomeActions').hidden = id !== 'landingContainer'
    const loading = byId('loadingContainer')
    const leavingStartup = !loading.hidden
    document.body.classList.remove('launcher-starting')
    if (animate && leavingStartup) {
        const exit = loading.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: 220, easing: 'ease-out', fill: 'forwards'
        })
        await exit.finished.catch(() => {})
        loading.hidden = true
        exit.cancel()
    } else if (animate) {
        viewFade = byId(id).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-in-out' })
    }
    loading.hidden = true
    if (id === 'landingContainer') {
        homeList.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        void refreshServerStatus()
    }
}

function openDialog(panel, restoreFocus, cancel, onDismiss) {
    closeAccountDropdown()
    for (const candidate of overlay.querySelectorAll('[role="dialog"]')) {
        candidate.style.display = candidate === panel ? 'block' : 'none'
    }
    const main = byId('main')
    const frameActions = byId('frameHomeActions')
    function dismiss() {
        overlay.style.display = 'none'
        main.inert = frameActions.inert = false
        document.removeEventListener('keydown', onKey, true)
        onDismiss?.()
        restoreFocus?.focus()
        queueMicrotask(showNextCrash)
    }
    function onKey(event) {
        if (event.key === 'Escape') {
            if (event.target.matches?.('[role="combobox"][aria-expanded="true"]')) return
            event.preventDefault()
            if (!cancel.disabled) dismiss()
        } else if (event.key === 'Tab') {
            const controls = [...panel.querySelectorAll('button:enabled, select:enabled, input[type="radio"]:checked:enabled, a[href], summary, [tabindex="0"]')]
                .filter(control => control.getClientRects().length)
            const index = controls.indexOf(document.activeElement)
            if (index === -1 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
                event.preventDefault()
                const target = (event.shiftKey ? controls.at(-1) : controls[0]) ?? panel
                target.focus()
            }
        }
    }
    cancel.onclick = dismiss
    document.addEventListener('keydown', onKey, true)
    main.inert = frameActions.inert = true
    overlay.style.display = 'grid'
    const focus = panel.querySelector('[data-dialog-focus]') ?? panel.querySelector('[aria-pressed="true"]') ?? cancel
    focus.focus()
    return dismiss
}

function showError(title, message, restoreFocus) {
    byId('overlayTitle').textContent = title
    byId('overlayDesc').textContent = typeof message === 'string' ? message : '잠시 후 다시 시도해 주세요.'
    acknowledge.textContent = '확인'
    byId('overlayDismiss').style.display = 'none'
    openDialog(byId('overlayContent'), restoreFocus, acknowledge)
}

function showLaunchFailure(failure) {
    const { server, accountId } = failure
    const help = launchHelp(failure, byId('homeLauncherVersion').textContent)
    const panel = byId('launchFailureContent')
    const retry = byId('launchFailureRetry')
    const shortcut = byId('launchFailureSettings')
    const status = byId('launchFailureCopyStatus')
    const pages = {
        advanced: ['settingsTabMinecraft', '고급 설정 열기'],
        game: ['settingsTabMinecraft', '게임 설정 열기'],
        account: ['settingsTabAccount', '계정 설정 열기'],
        mods: ['settingsTabMods', '모드 및 셰이더 열기'],
        launcher: ['settingsTabLauncher', '런처 설정 열기']
    }
    const page = pages[help.target]
    // A detached game may fail after the player has switched accounts or servers.
    const sameGame = () => visibleView === 'landingContainer' && activeProfile?.id === accountId
        && homeServer?.id === server.id && !accountActionInProgress && !playButton.disabled
    retry.hidden = !sameGame()
    shortcut.hidden = !page || retry.hidden
    if (page) shortcut.textContent = page[1]
    byId('launchFailureServer').textContent = server.name
    byId('launchFailureTitle').textContent = help.title
    byId('launchFailureDesc').textContent = help.hint
    byId('launchFailureDetails').open = false
    byId('launchFailureDiagnostic').textContent = help.diagnostic
    status.textContent = ''
    byId('launchFailureCopy').onclick = async () => {
        try {
            await window.navigator.clipboard.writeText(help.diagnostic)
            status.textContent = '복사했어요.'
        } catch {
            const selection = window.getSelection()
            selection.selectAllChildren(byId('launchFailureDiagnostic'))
            status.textContent = '선택된 내용을 복사해 주세요.'
        }
    }
    const dismiss = openDialog(panel, sameGame() ? playButton : document.activeElement, byId('launchFailureClose'))
    retry.onclick = () => {
        dismiss()
        if (sameGame()) playButton.click()
    }
    shortcut.onclick = async () => {
        dismiss()
        if (!sameGame() || !page) return
        await openSettings(page[0], playButton)
        if (visibleView !== 'settingsContainer' || help.target !== 'advanced') return
        const advanced = byId('settingsTabJava')
        advanced.open = true
        advanced.querySelector('summary').focus()
        advanced.scrollIntoView({ block: 'start' })
    }
}

const crashes = []
function showNextCrash() {
    if (!crashes.length || overlay.style.display === 'grid' || !launchDetails.hidden) return
    showLaunchFailure(crashes.shift())
}

// Each channel belongs to one game, including crashes after the launch controls reset.
function monitorLaunch(progress, server, accountId) {
    let finish
    const ready = new Promise(resolve => { finish = resolve })
    let waiting = true
    progress.onmessage = event => {
        if (event.phase === 'exited' && event.advice) {
            crashes.push({ server, accountId, ...event })
            showNextCrash()
        }
        if (!waiting) return
        if (event.phase === 'ready' || event.phase === 'exited') {
            waiting = false
            finish()
        } else {
            renderLaunchProgress(event)
        }
    }
    return async () => {
        // Custom Java configurations can suppress console output.
        const timer = window.setTimeout(finish, 120000)
        await ready
        waiting = false
        window.clearTimeout(timer)
    }
}

function setActiveServer(server) {
    const previous = visibleView === 'landingContainer' ? homeList.querySelector('[aria-pressed="true"]') : null
    // A preview has no game instance. Keep settings on the last playable server.
    homeServer = server
    if (!server.previewOnly) activeServer = server
    playButton.disabled = needsServerSelection || Boolean(server.previewOnly)
    statusRequest++
    homeStatus.hidden = false
    byId('homeServerName').textContent = server.name
    const meta = byId('homeServerMeta')
    meta.textContent = 'Minecraft ' + server.minecraftVersion
    meta.hidden = false
    for (const button of homeList.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.serverId === server.id))
    }
    if (previous?.dataset.serverId !== server.id) {
        const background = serverArt.getServerBackground(server.id)
        const alt = background === serverArt.DEFAULT_BACKGROUND ? defaultArtworkAlt : server.name
        void setArtwork(background, alt, Boolean(previous))
        const selected = homeList.querySelector('[aria-pressed="true"]')
        if (previous && selected) animateServerSelection(previous, selected)
    }
    if (server.previewOnly) {
        homeStatus.dataset.state = 'offline'
        homeStatus.textContent = '접속 불가'
        return
    }
    homeStatus.dataset.state = 'checking'
    homeStatus.textContent = '상태 확인 중…'
    if (visibleView === 'landingContainer') void refreshServerStatus()
}

function animateServerSelection(previous, selected) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const from = previous.getBoundingClientRect()
    const to = selected.getBoundingClientRect()
    const offset = from.top + from.height / 2 - to.top - to.height / 2
    // 가로 목록에서는 책갈피가 다른 서버 이름을 가로지르지 않게 이동 폭을 줄인다.
    const direction = Math.sign(from.left - to.left)
    selected.style.setProperty('--bookmark-from', `${direction * 10}px ${offset}px`)
    const copy = document.querySelector('.home-server-copy')
    copy.animate([
        { opacity: 0.35, transform: `translate(${-direction * 8}px, ${-Math.sign(offset) * 6}px)` },
        { opacity: 1, transform: 'none' }
    ], { duration: 200, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' })
}

function formatDownloadSize(bytes) {
    if (bytes < 1024) return bytes + ' B'
    if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB'
    return (bytes / 1024 ** 2).toFixed(1) + ' MiB'
}

// Only changing phases should trigger a live announcement while counters update.
function renderLaunchProgress({ phase, message, current, total }) {
    let stage = message
    let amount = ''
    if (phase === 'checking') {
        stage = '게임 파일 확인 중'
        amount = current.toLocaleString('ko-KR') + ' / ' + total.toLocaleString('ko-KR') + '개'
    } else if (phase === 'downloading') {
        stage = message ?? '파일 다운로드 중'
        amount = total == null ? formatDownloadSize(current) + ' 받음' : formatDownloadSize(current) + ' / ' + formatDownloadSize(total)
    }
    const stageChanged = launchStage.textContent !== stage
    if (stageChanged) launchStage.textContent = stage
    launchAmount.textContent = amount
    launchAmount.hidden = !amount
    if (amount) launchProgress.setAttribute('aria-describedby', launchAmount.id)
    else launchProgress.removeAttribute('aria-describedby')
    if (total > 0) {
        const fraction = Math.min(1, current / total)
        // A new phase starts at its own value without sweeping back from the previous one.
        const advancing = !stageChanged && launchProgress.position >= 0 && fraction >= launchProgress.position
        launchDetails.dataset.fillMotion = advancing ? 'advance' : 'reset'
        launchDetails.style.setProperty('--launch-fraction', fraction)
        launchProgress.max = total
        launchProgress.value = current
        launchPercent.textContent = Math.floor(fraction * 100) + '%'
        launchPercent.hidden = false
    } else {
        delete launchDetails.dataset.fillMotion
        launchProgress.removeAttribute('value')
        launchPercent.hidden = true
    }
}

async function refreshServerStatus() {
    if (visibleView !== 'landingContainer' || !homeServer || homeServer.previewOnly) return
    const request = ++statusRequest
    homeStatus.hidden = false
    const players = await core.invoke('server_status', { serverId: homeServer.id }).catch(() => null)
    if (request !== statusRequest) return
    homeStatus.dataset.state = players ? 'online' : 'unknown'
    homeStatus.textContent = players ? `접속 ${players.online}/${players.max}명` : '접속 상태 확인 불가'
}

window.setInterval(refreshServerStatus, 5 * 60 * 1000)

function clearServerChoices() {
    availableServers = []
    activeServer = undefined
    homeServer = undefined
    void setArtwork(serverArt.DEFAULT_BACKGROUND, defaultArtworkAlt, false)
    needsServerSelection = true
    statusRequest++
    homeStatus.hidden = true
    playButton.disabled = true
    homeList.replaceChildren()
    setupList.replaceChildren()
}

async function showAuthenticated(profile, { returnToSettings = false, refreshVisibility = true } = {}) {
    const previousServerId = activeServer?.id
    clearServerChoices()
    if (activeProfile !== profile) setActiveProfile(profile)
    const snapshot = await core.invoke('launcher_snapshot', { refreshVisibility }).catch(() => null)
    if (snapshot && !homeInitialized) {
        initializeHome(snapshot)
        homeInitialized = true
    }

    availableServers = snapshot?.servers ?? []
    const remembered = availableServers.find(server => server.id === snapshot?.selectedServer)
    const initial = remembered ?? availableServers.find(server => server.mainServer) ?? availableServers[0]
    const unavailable = !snapshot || snapshot.visibilityUnavailable
    // 미리보기 서버는 실행 가능한 선택지에 포함하지 않는다.
    needsServerSelection = !remembered && availableServers.length !== 1
    byId('firstServerTitle').hidden = byId('firstServerDescription').hidden = !initial
    byId('firstServerAccessEmpty').hidden = Boolean(initial) || unavailable
    byId('firstServerVisibilityFailed').hidden = !unavailable
    byId('firstServerAccessActions').hidden = Boolean(initial)
    retryVisibility.hidden = !unavailable
    if (initial) {
        const entries = snapshot.showAliceTalk
            ? [...availableServers, { id: 'AliceTalk', name: '로스타시티 고민상담', minecraftVersion: '1.21.8', previewOnly: true }]
            : availableServers
        homeList.replaceChildren(...entries.map(server => makeChoice(server)))
        setupList.replaceChildren(...entries.map(server => makeChoice(server, true)))
        setActiveServer(initial)
    }

    if (!initial) await showSavedProfileChoices()
    if (!needsServerSelection && returnToSettings) {
        if (previousServerId !== activeServer.id) {
            const java = await core.invoke('java_settings', { serverId: activeServer.id })
            loadServerSettings(java)
        }
        await showSettingsAccount()
        if (visibleView !== 'settingsContainer') await showView('settingsContainer')
        return
    }
    await showView(needsServerSelection ? 'serverSetupContainer' : 'landingContainer')
    if (needsServerSelection) {
        (setupList.firstElementChild ?? (unavailable ? retryVisibility : changeServerAccount)).focus()
    }
}

async function accountAction(button, command, args, failureTitle) {
    if (accountActionInProgress) return
    accountActionInProgress = true
    const previousView = visibleView
    const signingIn = command === 'microsoft_sign_in'
    // 계정별 서버 목록을 교체하는 동안 이전 계정으로 실행하거나 설정을 열지 않는다.
    if (previousView === 'landingContainer') {
        byId('landingContainer').inert = byId('frameHomeActions').inert = true
    }
    button.disabled = true
    try {
        if (signingIn) await showView('waitingContainer')
        const profile = await core.invoke(command, args)
        if (signingIn && profile) {
            avatarRequests.delete(profile.id)
            skinSettings.forget(profile.id)
        }
        if (command === 'microsoft_sign_out') {
            avatarRequests.delete(args.accountId)
            skinSettings.forget(args.accountId)
        }
        if (profile) {
            await showAuthenticated(profile, {
                returnToSettings: previousView === 'settingsContainer',
                refreshVisibility: signingIn
            })
        } else {
            setActiveProfile(null)
            clearServerChoices()
            await showView('loginOptionsContainer')
            loginButton.focus()
        }
    } catch (error) {
        if (visibleView !== previousView) await showView(previousView ?? 'loginOptionsContainer')
        showError(failureTitle, error, button)
    } finally {
        accountActionInProgress = false
        button.disabled = false
        if (previousView === 'landingContainer') {
            byId('landingContainer').inert = false
            byId('frameHomeActions').inert = overlay.style.display === 'grid'
            if (visibleView === 'landingContainer') accountButton.focus()
        }
        if (visibleView === 'settingsContainer') {
            (button.isConnected ? button : byId('settingsAddMicrosoftAccount')).focus()
        }
    }
}

function signIn(button) {
    return accountAction(button, 'microsoft_sign_in', {}, 'Microsoft 로그인')
}

function selectSettingsTab(id, fade = false) {
    for (const tab of settingsTabs) {
        const active = tab.getAttribute('rSc') === id
        tab.toggleAttribute('selected', active)
        tab.setAttribute('aria-current', String(active))
    }
    for (const pane of document.querySelectorAll('.settingsTab')) {
        pane.style.display = pane.id === id ? '' : 'none'
    }
    if (fade && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        byId(id)?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-in-out' })
    }
}

function modRow(name, enabled, state) {
    const row = document.createElement('div')
    row.className = 'settingsBaseMod'
    row.toggleAttribute('enabled', enabled)
    const content = document.createElement('div')
    content.className = 'settingsModContent'
    const label = document.createElement('span')
    label.className = 'settingsModName'
    label.textContent = name
    content.append(label)
    if (state) {
        const status = document.createElement('span')
        status.className = 'settingsModRequired'
        status.textContent = state
        content.append(status)
    }
    row.append(content)
    return row
}

function bindMods() {
    const tab = settingsTabs.find(button => button.getAttribute('rSc') === 'settingsTabMods')
    const required = byId('settingsReqModsContent')
    const local = byId('settingsDropinModsContent')
    const shaderNote = byId('settingsShaderpackDesc')
    const shaderSelect = byId('settingsShadersSelect')
    const inventory = byId('settingsModsContainer')
    const openMods = byId('settingsDropinFileSystemButton')
    let request = 0
    let savedShader = ''
    let savingShader = false
    let changingMod = false
    function visible() {
        return visibleView === 'settingsContainer' && tab.hasAttribute('selected')
    }
    function localRow({ file, name, enabled }) {
        const row = modRow(name, enabled)
        const actions = document.createElement('div')
        actions.className = 'settingsModActions'
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.className = 'settingsDropinRemoveButton'
        remove.textContent = '삭제'
        remove.setAttribute('aria-label', name + ' 휴지통으로 이동')
        const toggle = document.createElement('label')
        toggle.className = 'toggleSwitch'
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.setAttribute('role', 'switch')
        input.setAttribute('aria-label', name)
        input.checked = enabled
        const slider = document.createElement('span')
        slider.className = 'toggleSwitchSlider'
        toggle.append(input, slider)
        actions.append(remove, toggle)
        row.firstElementChild.append(actions)

        async function update(action, control) {
            if (changingMod) return
            changingMod = true
            local.inert = true
            request++
            inventory.removeAttribute('aria-busy')
            let failure
            try {
                const updated = await core.invoke('change_local_mod', { serverId: activeServer.id, file, action })
                if (updated === null) row.remove()
                else {
                    file = updated
                    enabled = action === 'enable'
                    row.toggleAttribute('enabled', enabled)
                }
            } catch (error) {
                failure = error
            } finally {
                input.checked = enabled
                local.inert = false
                changingMod = false
            }
            if (!visible()) return
            if (failure) showError('개인 모드를 변경하지 못했어요', failure, control)
            else (control.isConnected ? control : openMods).focus()
        }

        input.addEventListener('change', () => update(input.checked ? 'enable' : 'disable', input))
        remove.addEventListener('click', () => update('trash', remove))
        return row
    }
    async function refresh() {
        if (!visible() || savingShader || changingMod) return
        const refreshId = ++request
        inventory.setAttribute('aria-busy', 'true')
        try {
            const mods = await core.invoke('mod_settings', { serverId: activeServer.id })
            if (refreshId !== request || !visible()) return
            required.replaceChildren(...mods.required.map(name => modRow(name, true, '항상 켜짐')))
            byId('requiredModsCount').textContent = mods.required.length + '개'
            local.replaceChildren(...mods.local.map(localRow))
            savedShader = mods.selectedShader ?? ''
            const options = [new window.Option('끄기', ''), ...mods.shaders.map(name => new window.Option(name, name))]
            if (savedShader && !mods.shaders.includes(savedShader)) {
                const missing = new window.Option(savedShader + ' · 파일 없음', savedShader)
                missing.disabled = true
                options.push(missing)
            }
            shaderSelect.replaceChildren(...options)
            shaderSelect.value = savedShader
            shaderSelect.disabled = !mods.shaderConfigReady || gameFields.lowSpec.checked || mods.lowSpecApplied
            if (gameFields.lowSpec.checked) {
                shaderSelect.value = ''
                shaderNote.textContent = '저사양 모드에서는 셰이더를 사용하지 않아요. 게임 설정에서 모드를 끌 수 있어요.'
            } else if (mods.lowSpecApplied) {
                shaderNote.textContent = '이 서버를 한 번 실행하면 이전 셰이더 설정이 복원되고 다시 변경할 수 있어요.'
            } else {
                shaderNote.textContent = mods.shaderConfigReady
                    ? '셰이더 선택은 이 서버에 바로 저장돼요.'
                    : '게임을 한 번 실행한 뒤 셰이더를 바꿀 수 있어요.'
            }
        } catch (error) {
            if (refreshId === request && visible()) showError('모드 설정을 열지 못했어요', error, tab)
        } finally {
            if (refreshId === request) inventory.removeAttribute('aria-busy')
        }
    }
    byId('settingsDropinRefreshNote').textContent = '모드 파일을 추가한 뒤 F5를 누르세요. 켜거나 끄면 바로 저장돼요.'
    shaderSelect.disabled = true
    shaderSelect.addEventListener('change', async () => {
        const shader = shaderSelect.value
        savingShader = true
        shaderSelect.disabled = true
        try {
            await core.invoke('select_shaderpack', { serverId: activeServer.id, shader: shader || null })
            savedShader = shader
        } catch (error) {
            shaderSelect.value = savedShader
            showError('셰이더를 변경하지 못했어요', error, shaderSelect)
        } finally {
            savingShader = false
            shaderSelect.disabled = false
        }
    })
    tab.addEventListener('click', refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('keydown', event => {
        if (event.key !== 'F5' || !visible()) return
        event.preventDefault()
        void refresh()
    })
    for (const [id, folder] of [['settingsDropinFileSystemButton', 'mods'], ['settingsShaderpackButton', 'shaderpacks']]) {
        const button = byId(id)
        button.addEventListener('click', async () => {
            try {
                await core.invoke('open_instance_folder', { serverId: activeServer.id, folder })
            } catch (error) {
                showError('폴더를 열지 못했어요', error, button)
            }
        })
    }
    return refresh
}

function bindProjectPage(link, page) {
    async function open(event) {
        event.preventDefault()
        try {
            await core.invoke('open_project_page', { page })
        } catch (error) {
            if (link.id === 'launchFailureReport') {
                byId('launchFailureDetails').open = true
                byId('launchFailureCopyStatus').textContent = '문제 신고 페이지를 열지 못했어요.'
                return
            }
            showError('링크를 열지 못했어요', error, link)
        }
    }
    link.addEventListener('click', open)
    link.addEventListener('auxclick', event => {
        if (event.button === 1) void open(event)
    })
}

function bindUpdates({ version, updatesAvailable }) {
    const panel = byId('settingsTabUpdate')
    const title = byId('settingsUpdateTitle')
    const number = byId('settingsUpdateVersionValue')
    const button = byId('settingsUpdateActionButton')
    const changelog = panel.querySelector('.settingsChangelogContainer')
    const notes = changelog.querySelector('.settingsChangelogText')
    const download = byId('settingsUpdateDownload')
    const bar = byId('settingsUpdateDownloadBar')
    const label = byId('settingsUpdateDownloadLabel')
    const percentage = byId('settingsUpdateDownloadPercent')
    const size = byId('settingsUpdateDownloadSize')
    const reminder = byId('launcherUpdateButton')
    const mib = bytes => (bytes / 1024 ** 2).toFixed(1) + ' MiB'
    let release
    let busy = false
    number.textContent = version
    changelog.hidden = true
    title.textContent = updatesAvailable ? '업데이트를 확인할 수 있어요.' : '이 빌드에는 자동 업데이트 채널이 연결되지 않았어요.'
    button.disabled = !updatesAvailable
    notes.style.whiteSpace = 'pre-wrap'
    if (!updatesAvailable) return
    reminder.addEventListener('click', () => openSettings('settingsTabAbout', reminder))

    function showRelease() {
        const current = release?.version ?? version
        byId('settingsAboutCurrentVersionValue').hidden = !release
        const prerelease = current.split('+')[0].includes('-')
        number.textContent = current
        byId('settingsUpdateVersionTitle').textContent = prerelease ? '프리릴리스' : '안정 버전'
        byId('settingsUpdateVersionTitle').toggleAttribute('data-prerelease', prerelease)
        byId('settingsUpdateVersionCheck').toggleAttribute('data-prerelease', prerelease)
        changelog.hidden = !release?.notes
        notes.textContent = release?.notes ?? ''
        reminder.hidden = !release
        button.textContent = release ? '업데이트 받기' : '업데이트 확인'
    }

    async function check() {
        if (busy) return
        busy = true
        button.disabled = true
        title.textContent = '업데이트 확인 중…'
        try {
            release = await core.invoke('check_launcher_update')
            title.textContent = release ? '새 버전이 있어요.' : '최신 버전을 사용하고 있어요.'
        } catch (error) {
            release = null
            title.textContent = typeof error === 'string' ? error : '업데이트를 확인하지 못했어요.'
        } finally {
            showRelease()
            busy = false
            button.disabled = false
        }
    }

    async function install() {
        if (busy) return
        if (!release) return check()
        busy = true
        button.disabled = true
        bar.parentElement.style.setProperty('--download-fraction', '0')
        bar.removeAttribute('value')
        label.textContent = '업데이트 받는 중…'
        percentage.textContent = '—'
        size.textContent = ''
        download.hidden = false
        const progress = new core.Channel()
        progress.onmessage = ({ received, total }) => {
            if (total > 0) {
                bar.max = total
                bar.value = received
                bar.parentElement.style.setProperty('--download-fraction', Math.min(1, received / total))
                percentage.textContent = Math.min(100, Math.floor(received / total * 100)) + '%'
                size.textContent = mib(received) + ' / ' + mib(total)
                if (received >= total) label.textContent = '서명 확인 및 설치 준비 중…'
            } else {
                size.textContent = mib(received)
            }
        }
        try {
            await core.invoke('install_launcher_update', { version: release.version, progress })
        } catch (error) {
            title.textContent = typeof error === 'string' ? error : '업데이트를 적용하지 못했어요.'
        } finally {
            busy = false
            button.disabled = false
            download.hidden = true
        }
    }

    button.addEventListener('click', install)
    window.setInterval(check, 30 * 60 * 1000)
}

function bindAbout(version) {
    byId('settingsAboutCurrentVersionValue').textContent = 'v' + version
    byId('settingsAboutCurrentVersionValue').hidden = true
    const about = byId('settingsTabAbout')
    bindProjectPage(byId('settingsAboutSourceButton'), 'source')
    bindProjectPage(byId('settingsAboutSupportButton'), 'issues')
    bindProjectPage(byId('reportIssueLink'), 'issues')
    bindProjectPage(byId('launchFailureReport'), 'issues')
    bindProjectPage(about.querySelector('.settingsChangelogButton'), 'release')
    const status = byId('mojang_status_text')
    const list = byId('mojangServiceList')
    const details = about.querySelector('.settings-service-status')
    const labels = { red: '장애', yellow: '지연', green: '정상', grey: '확인 불가' }
    let refreshedAt = 0
    details.addEventListener('toggle', async () => {
        if (!details.open || Date.now() - refreshedAt < 60_000) return
        refreshedAt = Date.now()
        status.textContent = '상태 확인 중…'
        status.dataset.state = 'grey'
        list.replaceChildren()
        const services = await core.invoke('authentication_status').catch(() => [])
        const state = Object.keys(labels).find(key => services.some(service => service.state === key)) ?? 'grey'
        status.dataset.state = state
        status.textContent = labels[state]
        list.replaceChildren(...services.map(service => {
            const item = document.createElement('li')
            const name = document.createElement('span')
            const value = document.createElement('span')
            name.textContent = service.name
            value.dataset.state = service.state
            value.textContent = labels[service.state]
            item.append(name, value)
            return item
        }))
    })
}

function accountImage(profile, size) {
    const image = document.createElement('img')
    image.alt = ''
    image.width = size
    image.height = size
    const fallback = 'assets/images/icons/profile.svg'
    image.src = fallback
    image.addEventListener('error', () => { image.src = fallback }, { once: true })
    loadAccountAvatar(image, profile.id)
    return image
}

function loadAccountAvatar(image, accountId) {
    let request = avatarRequests.get(accountId)
    if (!request) {
        request = core.invoke('account_avatar', { accountId })
        avatarRequests.set(accountId, request)
    }
    void request.then(url => {
        if (avatarRequests.get(accountId) === request) image.src = url
    }, () => {
        if (avatarRequests.get(accountId) === request) avatarRequests.delete(accountId)
    })
}

function setActiveProfile(profile) {
    activeProfile = profile
    byId('user_text').textContent = profile?.name ?? ''
    byId('avatarContainer').replaceChildren(...(profile ? [accountImage(profile, 22)] : []))
}

async function storedProfiles() {
    try {
        return await core.invoke('list_accounts')
    } catch {
        return activeProfile ? [activeProfile] : []
    }
}

function selectSavedAccount(profile, button) {
    return accountAction(button, 'select_account', { accountId: profile.id }, '계정을 바꾸지 못했어요')
}

function closeAccountDropdown() {
    accountDropdown.hidden = true
    accountButton.setAttribute('aria-expanded', 'false')
}

function bindAccountDropdown() {
    const switcher = accountButton.parentElement
    const list = byId('savedAccounts')
    const skin = byId('accountSkin')
    const settings = byId('accountSettings')
    let request = 0

    async function toggle() {
        if (!accountDropdown.hidden) return closeAccountDropdown()
        if (accountActionInProgress || !activeProfile) return
        const revision = ++request
        const name = byId('currentAccountName')
        name.textContent = name.title = activeProfile.name
        byId('currentAccountAvatar').replaceChildren(accountImage(activeProfile, 28))
        list.replaceChildren()
        list.scrollTop = 0
        accountDropdown.hidden = false
        accountButton.setAttribute('aria-expanded', 'true')
        const profiles = await storedProfiles()
        if (accountDropdown.hidden || request !== revision) return
        for (const profile of profiles) {
            if (profile.id === activeProfile.id) continue
            const row = document.createElement('button')
            row.type = 'button'
            row.className = 'quiet-button'
            const label = document.createElement('span')
            label.textContent = row.title = profile.name
            row.append(accountImage(profile, 28), label)
            row.addEventListener('click', () => {
                closeAccountDropdown()
                void selectSavedAccount(profile, accountButton)
            })
            list.append(row)
        }
    }

    accountButton.addEventListener('click', toggle)
    skin.addEventListener('click', () => openAccountSkin(activeProfile, accountButton))
    byId('accountAdd').addEventListener('click', () => {
        closeAccountDropdown()
        void signIn(accountButton)
    })
    settings.addEventListener('click', () => {
        closeAccountDropdown()
        void openSettings('settingsTabAccount', accountButton)
    })
    function dismissOutside(event) {
        if (!accountDropdown.hidden && !switcher.contains(event.target)) closeAccountDropdown()
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('focusin', dismissOutside)
    window.addEventListener('blur', closeAccountDropdown)
    switcher.addEventListener('keydown', async event => {
        if (event.key === 'Escape' && !accountDropdown.hidden) {
            closeAccountDropdown()
            accountButton.focus()
            return
        }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        event.preventDefault()
        if (accountDropdown.hidden) await toggle()
        if (accountDropdown.hidden) return
        const buttons = [...accountDropdown.querySelectorAll('button')]
        const index = buttons.indexOf(document.activeElement)
        const next = event.key === 'ArrowDown' ? (index + 1) % buttons.length : Math.max(0, index) - 1
        buttons.at(next).focus()
    })
}

function openAccountSkin(profile, opener, image) {
    if (accountActionInProgress) return
    skinSettings.open(profile, opener, () => {
        avatarRequests.delete(profile.id)
        if (image) loadAccountAvatar(image, profile.id)
        if (activeProfile?.id === profile.id) {
            const frameAvatar = byId('avatarContainer').querySelector('img')
            if (frameAvatar) loadAccountAvatar(frameAvatar, profile.id)
        }
    })
}

async function showSavedProfileChoices() {
    const list = byId('firstSavedServerAccounts')
    const accounts = (await storedProfiles()).filter(account => account.id !== activeProfile?.id)
    list.replaceChildren(...accounts.map(profile => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'quiet-button'
        button.textContent = profile.name + ' 계정 사용'
        button.addEventListener('click', () => selectSavedAccount(profile, button))
        return button
    }))
    list.hidden = accounts.length === 0
}

async function showSettingsAccount() {
    const profiles = await storedProfiles()
    byId('settingsCurrentMicrosoftAccounts').replaceChildren(...profiles.map(settingsAccountRow))
}

function settingsAccountRow(profile) {
    const current = profile.id === activeProfile.id
    const row = document.createElement('div')
    row.className = 'settingsAuthAccount'
    const portrait = document.createElement('div')
    portrait.className = 'settingsAuthAccountLeft'
    const image = accountImage(profile, 48)
    image.className = 'settingsAuthAccountImage'
    portrait.append(image)
    const body = document.createElement('div')
    body.className = 'settingsAuthAccountRight'
    const details = document.createElement('div')
    details.className = 'settingsAuthAccountDetails'
    const name = document.createElement('span')
    name.className = 'settingsAuthAccountDetailValue'
    name.textContent = profile.name
    const identity = document.createElement('div')
    identity.className = 'settingsAuthAccountDetailPane'
    identity.append(name)
    const uuid = document.createElement('details')
    uuid.className = 'settingsAccountId'
    const summary = document.createElement('summary')
    summary.textContent = 'UUID'
    const id = document.createElement('div')
    id.className = 'settingsAuthAccountDetailValue'
    id.textContent = profile.id
    uuid.append(summary, id)
    details.append(identity, uuid)

    const actions = document.createElement('div')
    actions.className = 'settingsAuthAccountActions'
    const select = document.createElement('button')
    select.type = 'button'
    select.className = 'settingsAuthAccountSelect'
    select.disabled = current
    select.toggleAttribute('selected', current)
    select.textContent = current ? '선택된 계정 ✓' : '선택'
    select.setAttribute('aria-label', profile.name + ' ' + select.textContent)
    select.addEventListener('click', () => selectSavedAccount(profile, select))

    const changeSkin = document.createElement('button')
    changeSkin.type = 'button'
    changeSkin.className = 'settingsAuthAccountSkin'
    changeSkin.textContent = byId('skinChangeTitle').textContent
    changeSkin.setAttribute('aria-label', profile.name + ' ' + changeSkin.textContent)
    changeSkin.setAttribute('aria-haspopup', 'dialog')
    const warmSkin = () => skinSettings.prefetch(profile.id)
    changeSkin.addEventListener('pointerenter', warmSkin, { once: true })
    changeSkin.addEventListener('focus', warmSkin, { once: true })
    if (current) warmSkin()
    changeSkin.addEventListener('click', () => openAccountSkin(profile, changeSkin, image))

    const signOut = document.createElement('button')
    signOut.type = 'button'
    signOut.className = 'settingsAuthAccountLogOut'
    signOut.textContent = '로그아웃'
    signOut.setAttribute('aria-label', profile.name + ' 로그아웃')
    signOut.addEventListener('click', () => accountAction(
        signOut, 'microsoft_sign_out', { accountId: profile.id }, '로그아웃하지 못했어요'
    ))
    actions.append(select, changeSkin, signOut)
    body.append(details, actions)
    row.append(portrait, body)
    return row
}

function loadServerSettings(java) {
    javaSettings.load(activeServer, java)
    for (const row of document.querySelectorAll('.settingsSelServContent')) {
        row.replaceChildren(...serverListing(activeServer).children)
    }
    for (const button of document.querySelectorAll('.settingsSwitchServerButton')) {
        button.hidden = availableServers.length < 2
    }
}

async function openSettings(id, source, refresh = false) {
    source.disabled = true
    try {
        const [saved, java] = await Promise.all([
            core.invoke('game_settings'),
            core.invoke('java_settings', { serverId: activeServer.id })
        ])
        loadServerSettings(java)
        for (const [key, field] of Object.entries(gameFields)) {
            const value = saved.game[key] ?? gameDefaults[key]
            if (field.type === 'checkbox') field.checked = value
            else field.value = value
        }
        selectedGameDirectory = null
        gameDirectory.value = saved.launcher.dataDirectory ?? ''
        hideLauncherWhilePlaying.checked = saved.launcher.hideLauncherWhilePlaying ?? false
        await showSettingsAccount()
        selectSettingsTab(id)
        if (!refresh) {
            byId('settingsTabJava').open = false
            byId('settingsReqModsHeading').parentElement.open = false
            byId(id).scrollTop = 0
            await showView('settingsContainer')
            settingsTabs.find(tab => tab.getAttribute('rSc') === id)?.focus()
        }
        if (id === 'settingsTabMods') await refreshMods()
    } catch (error) {
        showError('설정을 열지 못했어요', error, source)
    } finally {
        source.disabled = false
    }
}
function serverListing(server) {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'serverListing'
    const icon = document.createElement('img')
    icon.className = 'serverListingImg'
    icon.alt = ''
    icon.src = serverIcon.getServerIcon(server)
    icon.addEventListener('error', () => { icon.src = 'assets/images/SealCircle.png' }, { once: true })
    const details = document.createElement('span')
    details.className = 'serverListingDetails'
    for (const [tag, cls, value] of [
        ['strong', 'serverListingName', server.name],
        ['span', 'serverListingDescription', server.description || `Minecraft ${server.minecraftVersion}`],
        ['span', 'serverListingInfo', server.mainServer ? `${server.version} · 메인 서버` : server.version]
    ]) {
        const text = document.createElement(tag)
        text.className = cls
        text.textContent = value ?? ''
        details.append(text)
    }
    row.append(icon, details)
    return row
}

function pickServer(servers, opener, select) {
    const list = byId('serverSelectListScrollable')
    const confirm = byId('serverSelectConfirm')
    const cancel = byId('serverSelectCancel')
    let selected = activeServer
    list.replaceChildren(...servers.map(server => {
        const row = serverListing(server)
        row.setAttribute('aria-pressed', String(server.id === selected.id))
        row.onclick = () => {
            list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false')
            row.setAttribute('aria-pressed', 'true')
            selected = server
        }
        return row
    }))
    const dismiss = openDialog(byId('serverSelectContent'), opener, cancel)
    confirm.onclick = async () => {
        confirm.disabled = cancel.disabled = true
        try {
            const refresh = selected.id !== activeServer.id ? await select(selected) : null
            dismiss()
            await refresh?.()
        } catch (error) {
            dismiss()
            showError('서버 선택을 저장하지 못했어요', error, opener)
        } finally {
            confirm.disabled = cancel.disabled = false
        }
    }
}

function makeChoice(server, firstChoice = false) {
    const item = document.createElement('button')
    item.className = 'home-server'
    item.dataset.serverId = server.id
    item.title = server.name
    const icon = document.createElement('img')
    icon.src = serverIcon.getServerIcon(server)
    icon.alt = ''
    icon.width = 36
    icon.height = 36
    icon.addEventListener('error', () => { icon.src = 'assets/images/SealCircle.png' }, { once: true })
    const name = document.createElement('span')
    name.textContent = server.name
    item.append(icon, name)
    item.type = 'button'
    if (firstChoice) {
        const ns = 'http://www.w3.org/2000/svg'
        const arrow = document.createElementNS(ns, 'svg')
        arrow.setAttribute('viewBox', '0 0 20 20')
        arrow.setAttribute('aria-hidden', 'true')
        const path = document.createElementNS(ns, 'path')
        path.setAttribute('d', 'm7.5 4.5 5.5 5.5-5.5 5.5')
        arrow.append(path)
        item.append(arrow)
    }

    item.addEventListener('click', async () => {
        const buttons = (firstChoice ? setupList : homeList).querySelectorAll('button')
        for (const button of buttons) button.disabled = true
        try {
            if (!server.previewOnly) await core.invoke('select_server', { serverId: server.id })
            if (firstChoice) needsServerSelection = false
            setActiveServer(server)
            if (firstChoice) {
                await showView('landingContainer')
                homeList.querySelector('[aria-pressed="true"]')?.focus()
            }
        } catch {
            showError('서버 선택을 저장하지 못했어요', '잠시 후 다시 시도해 주세요.', item)
        } finally {
            for (const button of buttons) button.disabled = false
        }
    })
    return item
}

function initializeHome(snapshot) {
    byId('homeLauncherVersion').textContent = 'v' + snapshot.version
    bindAbout(snapshot.version)
    bindUpdates(snapshot)

    const settingsButton = byId('settingsMediaButton')
    const settingsDone = byId('settingsNavDone')
    settingsButton.addEventListener('click', () => openSettings('settingsTabMinecraft', settingsButton))
    bindAccountDropdown()
    for (const tab of settingsTabs) {
        const id = tab.getAttribute('rSc')
        tab.addEventListener('click', () => {
            if (!tab.hasAttribute('selected')) selectSettingsTab(id, true)
        })
    }
    refreshMods = bindMods()
    launcherSettings.querySelector('.settingsFileSelDesc').textContent = '게임 파일은 이 폴더에 저장돼요. 폴더를 바꾸면 기존 파일은 원래 위치에 남아요.'
    const openLauncherLogs = byId('openLauncherLogsButton')
    openLauncherLogs.addEventListener('click', async () => {
        try {
            await core.invoke('open_launcher_logs')
        } catch (error) {
            showError('런처 로그 폴더를 열지 못했어요', error, openLauncherLogs)
        }
    })
    chooseGameDirectory.addEventListener('click', async () => {
        chooseGameDirectory.disabled = true
        settingsDone.disabled = true
        try {
            const directory = await core.invoke('choose_game_folder')
            if (directory) {
                selectedGameDirectory = directory
                gameDirectory.value = directory
            }
        } catch (error) {
            showError('게임 폴더를 선택하지 못했어요', error, chooseGameDirectory)
        } finally {
            chooseGameDirectory.disabled = false
            settingsDone.disabled = false
        }
    })
    const changeAccount = byId('settingsAddMicrosoftAccount')
    changeAccount.addEventListener('click', () => signIn(changeAccount))
    async function saveSettings() {
        const settings = Object.fromEntries(Object.entries(gameFields).map(([key, field]) => [
            key, field.type === 'checkbox' ? field.checked : field.valueAsNumber
        ]))
        await core.invoke('save_game_settings', {
            settings,
            java: javaSettings.change(),
            dataDirectory: selectedGameDirectory,
            hideLauncherWhilePlaying: hideLauncherWhilePlaying.checked
        })
    }
    settingsDone.addEventListener('click', async () => {
        if (accountActionInProgress) return
        settingsDone.disabled = true
        try {
            await saveSettings()
            await showView('landingContainer')
            settingsButton.focus()
        } catch (error) {
            showError('게임 설정을 저장하지 못했어요', error, settingsDone)
        } finally {
            settingsDone.disabled = false
        }
    })
    for (const button of document.querySelectorAll('.settingsSwitchServerButton')) {
        button.addEventListener('click', () => {
            if (accountActionInProgress || !activeServer) return
            const tab = button.closest('.settingsTab').id
            pickServer(availableServers, button, async server => {
                await saveSettings()
                await core.invoke('select_server', { serverId: server.id })
                setActiveServer(server)
                return async () => {
                    await openSettings(tab, button, true)
                }
            })
        })
    }
    const openFolder = byId('openGameFolderButton')
    openFolder.disabled = false
    openFolder.addEventListener('click', async () => {
        try {
            await core.invoke('open_game_folder')
        } catch (error) {
            showError('게임 폴더를 열지 못했어요', error, openFolder)
        }
    })
    playButton.addEventListener('click', async () => {
        const server = homeServer
        if (!server || server.previewOnly || needsServerSelection) return
        const progress = new core.Channel()
        const accountId = activeProfile.id
        const waitForGame = monitorLaunch(progress, server, accountId)
        accountButton.disabled = true
        for (const button of homeList.querySelectorAll('button')) button.disabled = true
        playButton.disabled = true
        byId('launch_content').hidden = true
        renderLaunchProgress({ phase: 'status', message: initialLaunchStage })
        launchDetails.hidden = false
        try {
            await core.invoke('play_server', { serverId: server.id, progress })
            await waitForGame()
        } catch (error) {
            crashes.push({ server, accountId, error })
        } finally {
            launchDetails.hidden = true
            accountButton.disabled = false
            byId('launch_content').hidden = false
            playButton.disabled = !homeServer || homeServer.previewOnly || needsServerSelection
            for (const button of homeList.querySelectorAll('button')) button.disabled = false
            showNextCrash()
        }
    })
}

loginButton.addEventListener('click', () => signIn(loginButton))
changeServerAccount.addEventListener('click', () => signIn(changeServerAccount))
retryVisibility.addEventListener('click', async () => {
    if (accountActionInProgress) return
    accountActionInProgress = true
    retryVisibility.disabled = true
    changeServerAccount.disabled = true
    try {
        await showAuthenticated(activeProfile)
    } finally {
        accountActionInProgress = false
        retryVisibility.disabled = false
        changeServerAccount.disabled = false
        if (visibleView === 'serverSetupContainer' && !byId('firstServerAccessActions').hidden) {
            (retryVisibility.hidden ? changeServerAccount : retryVisibility).focus()
        }
    }
})

if (!window.aliceUpdated) await runStartupUpdate(core, byId)
try {
    const profile = await core.invoke('account_profile')
    if (profile) await showAuthenticated(profile)
    else await showView('loginOptionsContainer')
} catch (error) {
    await showView('loginOptionsContainer')
    showError('저장된 계정을 확인하지 못했어요', error, loginButton)
}
