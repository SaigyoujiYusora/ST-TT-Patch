// 消息底部「回到本楼顶部」按钮 (ST-TT-Patch)
//
// 仅在移动端（Android / iOS / Mobile UA）加载；桌面端完全不注入样式与监听。
// 仅挂载在聊天中「最后一条 AI 回复」的底部独立一行（正常文档流加高，不遮挡后台滑动提示或翻页箭头），
// 点击可平滑回到该条 AI 回复顶部。

const LOG = '[ST-TT-Patch][MesTopBtn]';
const STYLE_ID = 'yusora-mes-top-btn-style';
const ROW_CLASS = 'yusora-mes-top-row';
const BTN_CLASS = 'yusora-mes-top-btn';

const CSS = `
#chat .mes > .${ROW_CLASS} {
    display: flex;
    justify-content: center;
    align-items: center;
    width: 100%;
    margin: 8px 0 2px;
    padding: 0;
    box-sizing: border-box;
}
#chat .mes .${BTN_CLASS} {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 28px;
    padding: 0 14px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(30, 32, 40, 0.72);
    color: rgba(255, 255, 255, 0.84);
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    transition: transform 0.12s ease, background-color 0.12s ease;
}
#chat .mes .${BTN_CLASS}:active {
    transform: scale(0.95);
    background: rgba(255, 255, 255, 0.18);
}
#chat .mes .${BTN_CLASS} i {
    font-size: 11px;
    opacity: 0.9;
}
`;

const state = {
    installed: false,
    mobile: false,
    enabled: true,
    observer: null,
    scanTimer: null,
};

let isEnabledFn = () => true;
let isForceUnlockedFn = () => false;

export function isMobilePlatform() {
    if (typeof navigator === 'undefined') return false;
    if (navigator.userAgentData && typeof navigator.userAgentData.mobile === 'boolean') {
        if (navigator.userAgentData.mobile) return true;
    }
    const ua = navigator.userAgent || '';
    return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua);
}

function isPlatformAllowed() {
    return Boolean(state.mobile || isForceUnlockedFn());
}

function isActive() {
    return Boolean(isPlatformAllowed() && state.enabled && isEnabledFn());
}

function injectStyle() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
        style = document.createElement('style');
        style.id = STYLE_ID;
        document.head.appendChild(style);
    }
    style.textContent = CSS;
}

function removeStyle() {
    document.getElementById(STYLE_ID)?.remove();
}

function scrollMessageToTop(mesEl) {
    const chatEl = document.getElementById('chat');
    if (!(chatEl instanceof HTMLElement) || !(mesEl instanceof HTMLElement)) return;
    const chatRect = chatEl.getBoundingClientRect();
    const mesRect = mesEl.getBoundingClientRect();
    const targetTop = Math.max(0, chatEl.scrollTop + (mesRect.top - chatRect.top) - 10);

    // 通知防跳动模块这是一次用户主动滚动，避免被误判为非用户跳动
    try {
        chatEl.dispatchEvent(new Event('wheel', { bubbles: false }));
    } catch { /* ignore */ }

    chatEl.scrollTo({ top: targetTop, behavior: 'smooth' });
}

function isAiMessage(mesEl) {
    if (!(mesEl instanceof HTMLElement)) return false;
    if (!mesEl.classList.contains('mes')) return false;
    if (mesEl.getAttribute('is_user') === 'true') return false;
    if (mesEl.getAttribute('is_system') === 'true') return false;
    return true;
}

function findLastAiMessage(chatEl) {
    const list = chatEl.querySelectorAll(':scope > .mes');
    for (let i = list.length - 1; i >= 0; i--) {
        if (isAiMessage(list[i])) return list[i];
    }
    return null;
}

function removeRowFromMessage(mesEl) {
    mesEl.querySelector(`:scope > .${ROW_CLASS}`)?.remove();
    mesEl.querySelector(`:scope > .${BTN_CLASS}`)?.remove();
    mesEl.classList.remove('yusora-has-top-btn');
}

function ensureRowOnMessage(mesEl) {
    // 清理旧版直接挂在 .mes 下的绝对定位按钮
    mesEl.querySelector(`:scope > .${BTN_CLASS}`)?.remove();
    mesEl.classList.add('yusora-has-top-btn');

    let row = mesEl.querySelector(`:scope > .${ROW_CLASS}`);
    if (row) {
        // 确保独立一行始终位于该 AI 楼层的最底部
        if (mesEl.lastElementChild !== row) {
            mesEl.appendChild(row);
        }
        return;
    }

    row = document.createElement('div');
    row.className = ROW_CLASS;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = BTN_CLASS;
    btn.title = '回到本条 AI 回复顶部';
    btn.setAttribute('aria-label', '回到本条 AI 回复顶部');
    btn.innerHTML = '<i class="fa-solid fa-arrow-up"></i><span>回到本楼顶部</span>';
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        scrollMessageToTop(mesEl);
    });

    row.appendChild(btn);
    mesEl.appendChild(row);
}

function removeAllButtons() {
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    const list = chatEl.querySelectorAll(':scope > .mes');
    for (let i = 0; i < list.length; i++) {
        removeRowFromMessage(list[i]);
    }
}

function scanMessages() {
    if (!isActive()) {
        removeAllButtons();
        return;
    }
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    const lastAi = findLastAiMessage(chatEl);
    const list = chatEl.querySelectorAll(':scope > .mes');
    for (let i = 0; i < list.length; i++) {
        const mes = list[i];
        if (mes === lastAi) ensureRowOnMessage(mes);
        else removeRowFromMessage(mes);
    }
}

function scheduleScan() {
    if (state.scanTimer !== null) return;
    state.scanTimer = setTimeout(() => {
        state.scanTimer = null;
        scanMessages();
    }, 60);
}

function bindObserver(attempt = 0) {
    if (!isPlatformAllowed()) return;
    const chatEl = document.getElementById('chat');
    if (!chatEl) {
        if (attempt < 40) setTimeout(() => bindObserver(attempt + 1), 250);
        return;
    }
    if (state.observer) {
        state.observer.disconnect();
        state.observer = null;
    }
    state.observer = new MutationObserver((records) => {
        if (!isActive()) return;
        for (const rec of records) {
            if (rec.type === 'childList' && (rec.addedNodes.length || rec.removedNodes.length)) {
                scheduleScan();
                return;
            }
            if (rec.type === 'attributes' && rec.target instanceof Element && rec.target.classList.contains('mes')) {
                scheduleScan();
                return;
            }
        }
    });
    state.observer.observe(chatEl, { childList: true, attributes: true, attributeFilter: ['class', 'is_user', 'is_system'] });
    scanMessages();
}

export function refreshMesTopBtn() {
    state.enabled = Boolean(isEnabledFn());
    if (!isActive()) {
        removeAllButtons();
        removeStyle();
        return;
    }
    injectStyle();
    if (!state.observer) bindObserver(0);
    else scanMessages();
}

export function getMesTopBtnState() {
    return {
        installed: state.installed,
        mobile: state.mobile,
        enabled: isActive(),
        buttonCount: document.querySelectorAll(`#chat .mes > .${ROW_CLASS}`).length,
    };
}

export function installMesTopBtn({ isEnabled: enabledGetter, isForceUnlocked: unlockedGetter, eventSource, eventTypes } = {}) {
    if (typeof enabledGetter === 'function') {
        isEnabledFn = enabledGetter;
    }
    if (typeof unlockedGetter === 'function') {
        isForceUnlockedFn = unlockedGetter;
    }
    state.mobile = isMobilePlatform();
    if (state.installed) {
        refreshMesTopBtn();
        return;
    }
    state.installed = true;
    state.enabled = Boolean(isEnabledFn());

    if (eventSource?.on && eventTypes) {
        for (const ev of [
            eventTypes.CHAT_CHANGED,
            eventTypes.MESSAGE_RECEIVED,
            eventTypes.MESSAGE_SENT,
            eventTypes.CHARACTER_MESSAGE_RENDERED,
            eventTypes.MESSAGE_SWIPED,
            eventTypes.MESSAGE_DELETED,
        ]) {
            if (ev) eventSource.on(ev, scheduleScan);
        }
    }

    if (!isPlatformAllowed()) {
        console.info(LOG, 'dormant (desktop platform)');
        return;
    }

    if (isActive()) {
        injectStyle();
        bindObserver(0);
    }
    console.info(LOG, 'installed');
}
