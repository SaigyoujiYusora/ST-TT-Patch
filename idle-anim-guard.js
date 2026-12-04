// 闲置自动暂停装饰动画（针对主界面与同源角色卡 iframe 中的无限循环 CSS 动画）
//
// 背景：角色卡或美化中的无限关键帧动画（如 .mg-orb-dot、状态栏心跳 soft-beat 等）在静止
// 阅读时仍会让 Chromium 合成器保持 120Hz 唤醒。
// 策略：
//   - 手指滑动 / 点击 / 滚轮 / 按键 / AI 生成期间保持原样流畅播放；
//   - 连续静止超过 2.5 秒（或页面切到后台）后，通过 Web Animations API 暂停
//     `iterations === Infinity` 的装饰动画；
//   - 下一次任意交互或开始生成时立即 play() 恢复，并清空引用避免内存泄漏。
//   - 零 setInterval / 零 MutationObserver：暂停期间零定时器、零空转开销。

const LOG = '[ST-TT-Patch][IdleAnim]';
const IDLE_DELAY_MS = 2500;
const ACTIVITY_THROTTLE_MS = 180;
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'touchstart', 'touchmove', 'wheel', 'keydown', 'scroll'];

const state = {
    isEnabled: () => true,
    installed: false,
    idlePaused: false,
    generating: false,
    lastActivityAt: 0,
    lastWakeHandledAt: 0,
    timerId: null,
    pausedAnims: new Set(),
    boundDocs: new WeakSet(),
    boundChatEl: null,
    totalPausedCount: 0,
};

function allDocs() {
    const docs = [document];
    for (const frame of document.querySelectorAll('iframe')) {
        try {
            if (frame.contentDocument) docs.push(frame.contentDocument);
        } catch {
            // 跨域 iframe 跳过
        }
    }
    return docs;
}

function clearIdleTimer() {
    if (state.timerId !== null) {
        clearTimeout(state.timerId);
        state.timerId = null;
    }
}

function isInfiniteAnim(anim) {
    try {
        return anim?.effect?.getComputedTiming?.().iterations === Infinity;
    } catch {
        return false;
    }
}

function shouldKeepAnimRunning(anim) {
    try {
        const target = anim?.effect?.target;
        if (!(target instanceof Element)) return false;
        // 不暂停正在显示加载/流式等待状态的元素
        if (target.closest('[aria-busy="true"], [data-loading="true"], #loading_indicator')) {
            return true;
        }
    } catch {
        // ignore
    }
    return false;
}

function bindActivityListenersToDoc(doc) {
    if (!doc || state.boundDocs.has(doc)) return;
    state.boundDocs.add(doc);
    for (const type of ACTIVITY_EVENTS) {
        doc.addEventListener(type, onActivity, { capture: true, passive: true });
    }
}

function bindChatScrollListener() {
    const chatEl = document.getElementById('chat');
    if (chatEl instanceof HTMLElement && state.boundChatEl !== chatEl) {
        state.boundChatEl = chatEl;
        chatEl.addEventListener('scroll', onActivity, { passive: true });
    }
}

function syncDocumentListeners() {
    bindChatScrollListener();
    for (const doc of allDocs()) {
        bindActivityListenersToDoc(doc);
    }
}

function pauseIdleAnimations() {
    if (!state.isEnabled() || state.generating || (!document.hidden && (Date.now() - state.lastActivityAt) < IDLE_DELAY_MS)) {
        return;
    }
    syncDocumentListeners();

    let count = 0;
    for (const doc of allDocs()) {
        if (typeof doc.getAnimations !== 'function') continue;
        let anims = [];
        try {
            anims = doc.getAnimations({ subtree: true });
        } catch {
            continue;
        }
        for (const anim of anims) {
            if (anim.playState !== 'running' || !isInfiniteAnim(anim) || shouldKeepAnimRunning(anim)) continue;
            try {
                anim.pause();
                state.pausedAnims.add(anim);
                count++;
            } catch {
                // ignore
            }
        }
    }
    state.idlePaused = true;
    state.totalPausedCount = state.pausedAnims.size;
    if (count > 0) {
        console.debug(`${LOG} paused ${count} infinite animation(s) on idle`);
    }
}

function resumeIdleAnimations() {
    if (!state.pausedAnims.size) {
        state.idlePaused = false;
        state.totalPausedCount = 0;
        return;
    }
    for (const anim of state.pausedAnims) {
        try {
            if (anim.playState === 'paused') {
                anim.play();
            }
        } catch {
            // 动画节点可能已被销毁
        }
    }
    state.pausedAnims.clear();
    state.idlePaused = false;
    state.totalPausedCount = 0;
}

function scheduleIdleCheck() {
    clearIdleTimer();
    if (!state.isEnabled() || state.generating || document.hidden) return;
    const remaining = Math.max(80, IDLE_DELAY_MS - (Date.now() - state.lastActivityAt));
    state.timerId = setTimeout(() => {
        state.timerId = null;
        if (!state.isEnabled() || state.generating) return;
        const elapsed = Date.now() - state.lastActivityAt;
        if (!document.hidden && elapsed < IDLE_DELAY_MS) {
            scheduleIdleCheck();
            return;
        }
        pauseIdleAnimations();
    }, remaining);
}

function onActivity() {
    const now = Date.now();
    state.lastActivityAt = now;

    if (state.idlePaused || state.pausedAnims.size > 0) {
        resumeIdleAnimations();
        if (state.isEnabled()) scheduleIdleCheck();
        return;
    }

    if (!state.isEnabled() || state.generating || document.hidden) return;
    if ((now - state.lastWakeHandledAt) < ACTIVITY_THROTTLE_MS && state.timerId !== null) {
        return;
    }
    state.lastWakeHandledAt = now;
    if (state.timerId === null) {
        scheduleIdleCheck();
    }
}

export function refreshIdleAnimGuard() {
    if (!state.isEnabled()) {
        clearIdleTimer();
        resumeIdleAnimations();
        return;
    }
    syncDocumentListeners();
    if (document.hidden) {
        clearIdleTimer();
        pauseIdleAnimations();
        return;
    }
    if (!state.idlePaused && state.timerId === null) {
        state.lastActivityAt = state.lastActivityAt || Date.now();
        scheduleIdleCheck();
    }
}

/**
 * 安装闲置自动暂停装饰动画守卫。
 * @param {{ isEnabled: () => boolean, eventSource?: any, eventTypes?: any }} options
 */
export function installIdleAnimGuard({ isEnabled, eventSource, eventTypes } = {}) {
    if (typeof isEnabled === 'function') state.isEnabled = isEnabled;
    if (state.installed) {
        refreshIdleAnimGuard();
        return;
    }
    state.installed = true;
    state.lastActivityAt = Date.now();

    syncDocumentListeners();

    document.addEventListener('visibilitychange', () => {
        if (!state.isEnabled()) return;
        if (document.hidden) {
            clearIdleTimer();
            pauseIdleAnimations();
        } else {
            state.lastActivityAt = Date.now();
            resumeIdleAnimations();
            scheduleIdleCheck();
        }
    });

    const getTypes = () => eventTypes || globalThis.SillyTavern?.getContext?.()?.eventTypes || {};
    const types = getTypes();

    const onGenStart = (type, _options, dryRun) => {
        if (dryRun || type === 'quiet') return;
        state.generating = true;
        clearIdleTimer();
        resumeIdleAnimations();
    };
    const onGenEnd = () => {
        state.generating = false;
        state.lastActivityAt = Date.now();
        if (state.isEnabled()) scheduleIdleCheck();
    };

    if (eventSource?.on) {
        if (types.GENERATION_STARTED) eventSource.on(types.GENERATION_STARTED, onGenStart);
        if (types.GENERATION_ENDED) eventSource.on(types.GENERATION_ENDED, onGenEnd);
        if (types.GENERATION_STOPPED) eventSource.on(types.GENERATION_STOPPED, onGenEnd);
        if (types.CHAT_CHANGED) {
            eventSource.on(types.CHAT_CHANGED, () => {
                state.generating = false;
                setTimeout(() => {
                    state.lastActivityAt = Date.now();
                    syncDocumentListeners();
                    if (state.isEnabled()) scheduleIdleCheck();
                }, 0);
            });
        }
        for (const ev of [types.MESSAGE_RENDERED, types.CHARACTER_MESSAGE_RENDERED]) {
            if (ev) {
                eventSource.on(ev, () => setTimeout(() => {
                    state.lastActivityAt = Date.now();
                    syncDocumentListeners();
                    if (state.isEnabled() && !state.generating) scheduleIdleCheck();
                }, 0));
            }
        }
    }

    refreshIdleAnimGuard();
}

export function getIdleAnimGuardState() {
    return {
        enabled: Boolean(state.isEnabled()),
        idlePaused: state.idlePaused,
        generating: state.generating,
        pausedCount: state.pausedAnims.size,
        idleDelayMs: IDLE_DELAY_MS,
    };
}
