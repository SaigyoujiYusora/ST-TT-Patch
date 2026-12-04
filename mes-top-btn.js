// 消息底部「回到本楼顶部」按钮 (ST-TT-Patch)
//
// 仅在移动端（Android / iOS / Mobile UA）加载；桌面端完全不注入样式与监听。
// 放置于消息底部左右切换箭头之间的居中空白区，点击可平滑回到当前楼层顶部。

const LOG = '[ST-TT-Patch][MesTopBtn]';
const STYLE_ID = 'yusora-mes-top-btn-style';
const BTN_CLASS = 'yusora-mes-top-btn';

const CSS = `
#chat .mes.yusora-has-top-btn {
    position: relative;
}
#chat .mes .${BTN_CLASS} {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: 28px;
    padding: 0 12px;
    border-radius: 999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: rgba(30, 32, 40, 0.72);
    color: rgba(255, 255, 255, 0.82);
    font-size: 12px;
    line-height: 1;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    backdrop-filter: blur(6px);
    -webkit-backdrop-filter: blur(6px);
    transition: transform 0.12s ease, background-color 0.12s ease, opacity 0.15s ease;
    z-index: 4;
}
#chat .mes .${BTN_CLASS}:active {
    transform: scale(0.95);
    background: rgba(255, 255, 255, 0.18);
}
#chat .mes.last_mes .${BTN_CLASS} {
    position: absolute;
    left: 50%;
    bottom: 6px;
    transform: translateX(-50%);
}
#chat .mes.last_mes .${BTN_CLASS}:active {
    transform: translateX(-50%) scale(0.95);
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

export function isMobilePlatform() {
    if (typeof navigator === 'undefined') return false;
    if (navigator.userAgentData && typeof navigator.userAgentData.mobile === 'boolean') {
        if (navigator.userAgentData.mobile) return true;
    }
    const ua = navigator.userAgent || '';
    return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(ua);
}

function isActive() {
    return Boolean(state.mobile && state.enabled && isEnabledFn());
}

function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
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

function shouldHaveButton(mesEl) {
    if (!(mesEl instanceof HTMLElement)) return false;
    if (!mesEl.classList.contains('mes') || !mesEl.classList.contains('last_mes')) return false;
    if (mesEl.getAttribute('is_system') === 'true') return false;
    if (mesEl.getAttribute('is_user') === 'true') {
        return mesEl.offsetHeight >= 360;
    }
    return true;
}

function ensureButtonOnMessage(mesEl) {
    if (!shouldHaveButton(mesEl)) {
        mesEl.querySelector(`:scope > .${BTN_CLASS}`)?.remove();
        mesEl.classList.remove('yusora-has-top-btn');
        return;
    }
    mesEl.classList.add('yusora-has-top-btn');
    let btn = mesEl.querySelector(`:scope > .${BTN_CLASS}`);
    if (btn) return;

    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = BTN_CLASS;
    btn.title = '回到本条消息顶部';
    btn.setAttribute('aria-label', '回到本条消息顶部');
    btn.innerHTML = '<i class="fa-solid fa-arrow-up"></i><span>回到本楼顶部</span>';
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        scrollMessageToTop(mesEl);
    });
    mesEl.appendChild(btn);
}

function removeAllButtons() {
    const btns = document.querySelectorAll(`#chat .mes > .${BTN_CLASS}`);
    for (let i = 0; i < btns.length; i++) {
        btns[i].parentElement?.classList.remove('yusora-has-top-btn');
        btns[i].remove();
    }
}

function scanMessages() {
    if (!isActive()) {
        removeAllButtons();
        return;
    }
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    const list = chatEl.querySelectorAll(':scope > .mes');
    for (let i = 0; i < list.length; i++) {
        ensureButtonOnMessage(list[i]);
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
    if (!state.mobile) return;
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
    state.observer.observe(chatEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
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
        buttonCount: document.querySelectorAll(`#chat .mes > .${BTN_CLASS}`).length,
    };
}

export function installMesTopBtn({ isEnabled: enabledGetter, eventSource, eventTypes } = {}) {
    if (typeof enabledGetter === 'function') {
        isEnabledFn = enabledGetter;
    }
    state.mobile = isMobilePlatform();
    if (state.installed) {
        refreshMesTopBtn();
        return;
    }
    state.installed = true;
    state.enabled = Boolean(isEnabledFn());

    if (!state.mobile) {
        console.info(LOG, 'skipped (desktop platform)');
        return;
    }

    if (isActive()) {
        injectStyle();
        bindObserver(0);
    }

    if (eventSource?.on && eventTypes) {
        for (const ev of [
            eventTypes.CHAT_CHANGED,
            eventTypes.MESSAGE_RECEIVED,
            eventTypes.CHARACTER_MESSAGE_RENDERED,
            eventTypes.MESSAGE_SWIPED,
        ]) {
            if (ev) eventSource.on(ev, scheduleScan);
        }
    }
    console.info(LOG, 'installed (mobile)');
}
