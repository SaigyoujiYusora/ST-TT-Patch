// 聊天手势防误触与历史楼层无感预加载模块 (ST-TT-Patch)
//
// 1. swipeGestureGuard：纯被动监听触摸轨迹，在捕获阶段拦截误触发的 swiped-left / swiped-right 事件
//    （当发生竖向滚动、纵向位移占比过高、水平距离不足或起点位于可横向滚动区域内时放行滚动、阻止切页）。
// 2. chunkedLoadMore：利用 IntersectionObserver 在接近顶部时自动在 rAF 空闲帧触发「加载更多消息」，
//    并在历史楼层插入后按 scrollHeight 差值无缝保持当前阅读位置。

const LOG = '[ST-TT-Patch][ChatUX]';

const NESTED_SCROLL_SELECTOR = 'pre, code, table, iframe, input, textarea, select, .TH-render';
const SWIPE_MIN_DX = 72;
const SWIPE_MAX_DY = 32;
const SWIPE_AXIS_RATIO = 1.8;
const SCROLL_DELTA_CANCEL_PX = 8;
const PRELOAD_COOLDOWN_MS = 700;

const state = {
    installed: false,
    getConfig: () => ({ swipeGestureGuard: false, chunkedLoadMore: false }),
    swipeBlockedCount: 0,
    preloadTriggerCount: 0,
    lastPreloadAt: 0,
    preloadPending: false,
    io: null,
    chatObserver: null,
    observedBtn: null,
    cleanupSwipe: null,
    cleanupPreload: null,
};

const gesture = {
    active: false,
    x0: 0,
    y0: 0,
    maxDx: 0,
    maxDy: 0,
    scrollTop0: 0,
    multiTouch: false,
    nestedScrollable: false,
};

function getChatEl() {
    const el = document.getElementById('chat');
    return el instanceof HTMLElement ? el : null;
}

function getConfigSafe() {
    try {
        const cfg = state.getConfig?.() || {};
        return {
            swipeGestureGuard: Boolean(cfg.swipeGestureGuard),
            chunkedLoadMore: Boolean(cfg.chunkedLoadMore),
        };
    } catch {
        return { swipeGestureGuard: false, chunkedLoadMore: false };
    }
}

function isHorizontallyScrollableAncestor(target, stopEl) {
    let cur = target instanceof Element ? target : target?.parentElement;
    while (cur && cur !== stopEl && cur !== document.body) {
        if (cur.matches?.(NESTED_SCROLL_SELECTOR)) return true;
        if (cur instanceof HTMLElement && cur.scrollWidth > cur.clientWidth + 4) {
            const ovX = getComputedStyle(cur).overflowX;
            if (ovX === 'auto' || ovX === 'scroll') return true;
        }
        cur = cur.parentElement;
    }
    return false;
}

// ---------- 1. 竖滑防误触左右切换 ----------

function mountSwipeGuard() {
    if (state.cleanupSwipe) return;

    const onTouchStart = (e) => {
        const chatEl = getChatEl();
        if (!chatEl || !(e.target instanceof Node) || !chatEl.contains(e.target)) {
            gesture.active = false;
            return;
        }
        if (e.touches.length !== 1) {
            gesture.active = true;
            gesture.multiTouch = true;
            return;
        }
        const t = e.touches[0];
        gesture.active = true;
        gesture.x0 = t.clientX;
        gesture.y0 = t.clientY;
        gesture.maxDx = 0;
        gesture.maxDy = 0;
        gesture.scrollTop0 = chatEl.scrollTop;
        gesture.multiTouch = false;
        gesture.nestedScrollable = isHorizontallyScrollableAncestor(e.target, chatEl);
    };

    const onTouchMove = (e) => {
        if (!gesture.active) return;
        if (e.touches.length > 1) {
            gesture.multiTouch = true;
            return;
        }
        const t = e.touches[0];
        if (!t) return;
        const dx = Math.abs(t.clientX - gesture.x0);
        const dy = Math.abs(t.clientY - gesture.y0);
        if (dx > gesture.maxDx) gesture.maxDx = dx;
        if (dy > gesture.maxDy) gesture.maxDy = dy;
    };

    const onSwipedCapture = (e) => {
        if (!getConfigSafe().swipeGestureGuard) return;
        const chatEl = getChatEl();
        if (!chatEl || !(e.target instanceof Node) || !chatEl.contains(e.target)) return;
        if (!gesture.active) return;

        const scrolledVertically = Math.abs(chatEl.scrollTop - gesture.scrollTop0) >= SCROLL_DELTA_CANCEL_PX;
        const verticalDominant = gesture.maxDy >= SWIPE_MAX_DY && gesture.maxDx < gesture.maxDy * SWIPE_AXIS_RATIO;
        const tooShort = gesture.maxDx < SWIPE_MIN_DX;

        if (gesture.multiTouch || gesture.nestedScrollable || scrolledVertically || verticalDominant || tooShort) {
            e.stopImmediatePropagation();
            e.preventDefault();
            state.swipeBlockedCount++;
        }
    };

    const onTouchReset = () => {
        // 留一个微任务/短窗口供同帧派发的 swiped-left/right 读到轨迹，随后复位
        setTimeout(() => {
            gesture.active = false;
        }, 60);
    };

    window.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
    window.addEventListener('touchmove', onTouchMove, { passive: true, capture: true });
    window.addEventListener('touchend', onTouchReset, { passive: true, capture: true });
    window.addEventListener('touchcancel', onTouchReset, { passive: true, capture: true });
    window.addEventListener('swiped-left', onSwipedCapture, { capture: true });
    window.addEventListener('swiped-right', onSwipedCapture, { capture: true });

    state.cleanupSwipe = () => {
        window.removeEventListener('touchstart', onTouchStart, { capture: true });
        window.removeEventListener('touchmove', onTouchMove, { capture: true });
        window.removeEventListener('touchend', onTouchReset, { capture: true });
        window.removeEventListener('touchcancel', onTouchReset, { capture: true });
        window.removeEventListener('swiped-left', onSwipedCapture, { capture: true });
        window.removeEventListener('swiped-right', onSwipedCapture, { capture: true });
        state.cleanupSwipe = null;
    };
}

function unmountSwipeGuard() {
    state.cleanupSwipe?.();
}

// ---------- 2. 顶滑自动预加载 + 位置保持 ----------

function triggerSeamlessLoadMore(btn) {
    const chatEl = getChatEl();
    if (!chatEl || !btn || !btn.isConnected) return;
    if (document.body?.dataset?.generating === 'true') return;
    if (state.preloadPending) return;

    const now = performance.now();
    if (now - state.lastPreloadAt < PRELOAD_COOLDOWN_MS) return;

    const style = getComputedStyle(btn);
    if (style.display === 'none' || style.visibility === 'hidden') return;

    state.preloadPending = true;
    state.lastPreloadAt = now;

    requestAnimationFrame(() => {
        const currentChat = getChatEl();
        if (!currentChat || !btn.isConnected || !getConfigSafe().chunkedLoadMore) {
            state.preloadPending = false;
            return;
        }
        const prevHeight = currentChat.scrollHeight;
        const prevTop = currentChat.scrollTop;

        try {
            btn.click();
            state.preloadTriggerCount++;
        } catch {
            state.preloadPending = false;
            return;
        }

        // 等待新插入的历史楼层完成布局后，补偿 scrollTop 保持原阅读位置不跳顶
        let frames = 0;
        const restorePosition = () => {
            frames++;
            const el = getChatEl();
            if (!el) {
                state.preloadPending = false;
                return;
            }
            const delta = el.scrollHeight - prevHeight;
            if (delta > 0) {
                el.scrollTop = prevTop + delta;
                state.preloadPending = false;
                return;
            }
            if (frames < 12) {
                requestAnimationFrame(restorePosition);
            } else {
                state.preloadPending = false;
            }
        };
        requestAnimationFrame(restorePosition);
    });
}

function attachShowMoreObserver() {
    const chatEl = getChatEl();
    if (!chatEl || !getConfigSafe().chunkedLoadMore) return;

    const btn = document.getElementById('show_more_messages');
    if (btn === state.observedBtn && state.io) return;

    if (state.io) {
        state.io.disconnect();
        state.io = null;
    }
    state.observedBtn = null;

    if (!(btn instanceof HTMLElement) || !chatEl.contains(btn)) return;

    if (typeof IntersectionObserver === 'function') {
        state.io = new IntersectionObserver(
            (entries) => {
                if (!getConfigSafe().chunkedLoadMore) return;
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        triggerSeamlessLoadMore(btn);
                        break;
                    }
                }
            },
            {
                root: chatEl,
                rootMargin: '180px 0px 0px 0px',
                threshold: 0,
            },
        );
        state.io.observe(btn);
        state.observedBtn = btn;
    }
}

function mountPreloadWatcher(attempt = 0) {
    if (state.cleanupPreload) return;
    const chatEl = getChatEl();
    if (!chatEl) {
        if (attempt < 40) setTimeout(() => mountPreloadWatcher(attempt + 1), 250);
        return;
    }

    const mo = new MutationObserver(() => {
        if (!getConfigSafe().chunkedLoadMore) return;
        attachShowMoreObserver();
    });
    mo.observe(chatEl, { childList: true });
    state.chatObserver = mo;
    attachShowMoreObserver();

    state.cleanupPreload = () => {
        mo.disconnect();
        state.chatObserver = null;
        state.io?.disconnect();
        state.io = null;
        state.observedBtn = null;
        state.preloadPending = false;
        state.cleanupPreload = null;
    };
}

function unmountPreloadWatcher() {
    state.cleanupPreload?.();
}

// ---------- 对外接口 ----------

export function refreshChatUxFix() {
    const cfg = getConfigSafe();
    if (cfg.swipeGestureGuard) mountSwipeGuard();
    else unmountSwipeGuard();

    if (cfg.chunkedLoadMore) mountPreloadWatcher(0);
    else unmountPreloadWatcher();
}

export function getChatUxFixState() {
    const cfg = getConfigSafe();
    return {
        installed: state.installed,
        swipeGestureGuard: cfg.swipeGestureGuard,
        chunkedLoadMore: cfg.chunkedLoadMore,
        swipeBlockedCount: state.swipeBlockedCount,
        preloadTriggerCount: state.preloadTriggerCount,
        observingShowMore: Boolean(state.observedBtn && state.observedBtn.isConnected),
    };
}

export function installChatUxFix({ getConfig, eventSource, eventTypes } = {}) {
    if (typeof getConfig === 'function') {
        state.getConfig = getConfig;
    }
    if (state.installed) {
        refreshChatUxFix();
        return;
    }
    state.installed = true;
    refreshChatUxFix();

    if (eventSource?.on && eventTypes?.CHAT_CHANGED) {
        eventSource.on(eventTypes.CHAT_CHANGED, () => {
            if (getConfigSafe().chunkedLoadMore) {
                setTimeout(attachShowMoreObserver, 120);
            }
        });
    }
    console.info(LOG, 'installed');
}
