// 阅读视口防乱跳稳定器 (ST-TT-Patch)
//
// 仅在「最新消息 (.last_mes) 正在流式生成 / 接收后结算 / 前端面板或图片异步加载」期间介入：
//   - JS-Slash-Runner 将巨型 <pre> 源码块折叠为 <iframe>（瞬时塌缩数万~十余万 px）
//   - .last_mes 内顶部/中部前端面板 <iframe> 异步撑高或二次重挂载
//   - st-chatu8 将 image###...### 替换为「生成图片」按钮或 ComfyUI 真图异步插入 .last_mes
//
// 硬性防误触/防抖动原则：
//   1. 只监控最新消息 (.last_mes)，绝不干扰 TauriTavern 虚拟滚动卸载/挂载历史楼层 (#66/#65...)。
//   2. 只在活跃结算窗口（生成中、接收后 15s 内、或 .last_mes 内发生 <img>/<iframe>/<pre> 变化后的 1.5s 内）
//      才允许补偿 scrollTop；平常浏览历史时 0 写入，彻底杜绝“无限回撤/抖动”。
//   3. 任何未伴随 scrollHeight 显著变化（< 20px）的 scroll 事件——哪怕手指按在 <iframe> 里滑导致外层没收到
//      touchstart——一律视为用户主动滚动并更新锚点，绝不回拉。

const LOG = '[ST-TT-Patch][ScrollAnchorGuard]';

const MEDIA_OR_PANEL_SELECTOR = [
    'iframe',
    'img',
    'video',
    'pre',
    'code',
    '.TH-render',
    '.TH-collapse-code-block-button',
    '.xiaobaix-iframe-wrapper',
    '[data-tt-runtime-slot-id]',
    '.st-chatu8-image-container',
    '.st-chatu8-image-span',
    '.st-chatu8-image-button',
    '.image-tag-button',
    '.mes_img_container',
].join(', ');

const TEXT_BLOCK_SELECTOR = 'p, blockquote, li, h1, h2, h3, h4, h5, h6, .mes_text > div';
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

const CONFIG = Object.freeze({
    bottomStickThresholdPx: 28,
    anchorTopInsetPx: 18,
    touchFlingCooldownMs: 800,
    wheelCooldownMs: 280,
    selfScrollIgnoreMs: 40,
    minDeltaPx: 2,
    maxDeltaPx: 500000,
    minLayoutScrollHeightDeltaPx: 20,
    maxBackupAnchors: 4,
    postGenSettleMs: 15000,
    mediaBurstSettleMs: 1500,
    mutationRafExtendMs: 700,
});

const state = {
    installed: false,
    enabled: true,
    chatEl: null,
    resizeObserver: null,
    mutationObserver: null,
    observedNodes: new Set(),
    anchors: [],
    isTouching: false,
    isPointerDown: false,
    userScrollUntil: 0,
    lastUserScrollHeight: 0,
    lastScrollHeight: 0,
    armedUntil: 0,
    userAnchoredDuringStream: false,
    ignoreScrollUntil: 0,
    lastSelfScrollTop: null,
    lastCompensationAt: 0,
    compensations: 0,
    totalCompensatedPx: 0,
    recoveries: 0,
    nonUserScrollFixes: 0,
    rescanTimer: null,
    rafId: null,
    rafGuardUntil: 0,
};

let isEnabledFn = () => true;

function isEnabled() {
    return Boolean(state.enabled && isEnabledFn());
}

function getChatEl() {
    const el = document.getElementById('chat');
    return el instanceof HTMLElement ? el : null;
}

function getLastMes(chatEl) {
    if (!chatEl) return null;
    const el = chatEl.querySelector('.mes.last_mes');
    return el instanceof HTMLElement ? el : null;
}

function isAtBottom(chatEl) {
    return (chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight) <= CONFIG.bottomStickThresholdPx;
}

function isStreamingNow() {
    return document.body?.dataset?.generating === 'true';
}

function isUserInteracting() {
    return state.isTouching || state.isPointerDown || performance.now() < state.userScrollUntil;
}

function armGuard(durationMs) {
    const until = performance.now() + durationMs;
    if (until > state.armedUntil) state.armedUntil = until;
}

function isGuardArmed() {
    return isStreamingNow() || performance.now() < state.armedUntil;
}

function shouldYieldToAutoScroll(chatEl) {
    if (performance.now() < state.armedUntil && !isStreamingNow()) return false;
    if (state.userAnchoredDuringStream) return false;
    return isStreamingNow() && isAtBottom(chatEl);
}

function isLastMesInViewport(chatEl) {
    const lastMes = getLastMes(chatEl);
    if (!lastMes) return false;
    const chatRect = chatEl.getBoundingClientRect();
    const mesRect = lastMes.getBoundingClientRect();
    return mesRect.bottom > chatRect.top + 8 && mesRect.top < chatRect.bottom - 8;
}

function normalizePrefix(text) {
    return String(text || '').replace(/\s+/g, ' ').trim().slice(0, 36);
}

function isVolatileText(text) {
    return text.includes('image###') || text.includes('<StatusPlaceHolderImpl') || text.includes('<UpdateVariable');
}

function isReadableAnchorCandidate(el) {
    if (!(el instanceof HTMLElement) || !el.isConnected) return false;
    if (el.matches(MEDIA_OR_PANEL_SELECTOR) || el.closest(MEDIA_OR_PANEL_SELECTOR)) return false;
    if (el.querySelector('iframe, pre, .TH-render')) return false;
    const rect = el.getBoundingClientRect();
    if (rect.height < 8 || rect.width < 20) return false;
    const raw = String(el.textContent || '');
    if (isVolatileText(raw)) return false;
    const text = normalizePrefix(raw);
    return text.length >= 2;
}

function toAnchorRecord(el, chatRect) {
    const mesEl = el.closest('.mes[mesid]');
    const mesId = mesEl ? mesEl.getAttribute('mesid') : null;
    const rect = el.getBoundingClientRect();
    return {
        el,
        mesId,
        tagName: el.tagName,
        textPrefix: normalizePrefix(el.textContent),
        offsetFromChatTop: rect.top - chatRect.top,
    };
}

function pickAnchorsInLastMes(chatEl) {
    const chatRect = chatEl.getBoundingClientRect();
    if (chatRect.height <= 0) return [];
    const lastMes = getLastMes(chatEl);
    if (!lastMes) return [];
    const mesRect = lastMes.getBoundingClientRect();
    if (mesRect.bottom <= chatRect.top + 8 || mesRect.top >= chatRect.bottom - 8) {
        return [];
    }

    const mesText = lastMes.querySelector('.mes_text');
    if (!(mesText instanceof HTMLElement)) return [];

    const targetY = chatRect.top + CONFIG.anchorTopInsetPx;
    const candidates = mesText.querySelectorAll(TEXT_BLOCK_SELECTOR);
    const scored = [];
    for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        if (!isReadableAnchorCandidate(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.bottom <= chatRect.top + 4 || rect.top >= chatRect.bottom - 4) continue;
        const coversLine = rect.top <= targetY && rect.bottom >= targetY;
        const dist = coversLine ? Math.abs(rect.top - targetY) * 0.25 : Math.abs(rect.top - targetY) + 40;
        scored.push({ el, dist });
    }
    scored.sort((a, b) => a.dist - b.dist);
    return scored.slice(0, CONFIG.maxBackupAnchors).map((x) => toAnchorRecord(x.el, chatRect));
}

function captureAnchor(force = false) {
    const chatEl = state.chatEl;
    if (!chatEl || !chatEl.isConnected || !isEnabled()) {
        state.anchors = [];
        return;
    }
    if (!force && shouldYieldToAutoScroll(chatEl)) {
        state.anchors = [];
        return;
    }
    // 如果用户已经滚离最新消息去翻看历史楼层（#66/#65...），立刻释放锚点，绝不把用户拉回 .last_mes
    if (!isLastMesInViewport(chatEl)) {
        state.anchors = [];
        return;
    }
    const next = pickAnchorsInLastMes(chatEl);
    if (next.length > 0) {
        state.anchors = next;
    }
}

function resolveAnchor(chatEl) {
    for (let i = 0; i < state.anchors.length; i++) {
        const anchor = state.anchors[i];
        if (!anchor) continue;
        if (anchor.el && anchor.el.isConnected && chatEl.contains(anchor.el)) {
            const rect = anchor.el.getBoundingClientRect();
            if (rect.height > 0) return anchor;
        }
        if (anchor.mesId && anchor.textPrefix) {
            const mes = chatEl.querySelector(`.mes[mesid="${anchor.mesId}"] .mes_text`);
            if (!(mes instanceof HTMLElement)) continue;
            const candidates = mes.querySelectorAll(TEXT_BLOCK_SELECTOR);
            for (let j = 0; j < candidates.length; j++) {
                const el = candidates[j];
                if (!(el instanceof HTMLElement)) continue;
                if (normalizePrefix(el.textContent) === anchor.textPrefix) {
                    anchor.el = el;
                    state.recoveries++;
                    return anchor;
                }
            }
            const shortPrefix = anchor.textPrefix.slice(0, 14);
            if (shortPrefix.length >= 6) {
                for (let j = 0; j < candidates.length; j++) {
                    const el = candidates[j];
                    if (!(el instanceof HTMLElement)) continue;
                    const txt = normalizePrefix(el.textContent);
                    if (txt.startsWith(shortPrefix) || txt.includes(shortPrefix)) {
                        anchor.el = el;
                        anchor.textPrefix = txt;
                        state.recoveries++;
                        return anchor;
                    }
                }
            }
        }
    }
    return null;
}

function isFlingInterruptedByLayout(chatEl) {
    if (state.isTouching || state.isPointerDown) return false;
    if (performance.now() >= state.userScrollUntil) return false;
    return isGuardArmed() && Math.abs(chatEl.scrollHeight - state.lastUserScrollHeight) > 40;
}

function compensateIfShifted(reason) {
    if (!isEnabled() || !isGuardArmed()) return false;
    const chatEl = state.chatEl;
    if (!chatEl || !chatEl.isConnected) return false;

    if (isFlingInterruptedByLayout(chatEl)) {
        state.userScrollUntil = 0;
    }
    if (isUserInteracting()) {
        captureAnchor(true);
        return false;
    }
    if (!state.anchors.length) {
        if (!shouldYieldToAutoScroll(chatEl)) captureAnchor();
        return false;
    }

    const anchor = resolveAnchor(chatEl);
    if (!anchor) {
        if (performance.now() < state.armedUntil) return false;
        captureAnchor();
        return false;
    }

    const chatRect = chatEl.getBoundingClientRect();
    const curTop = anchor.el.getBoundingClientRect().top - chatRect.top;
    const delta = curTop - anchor.offsetFromChatTop;

    if (!Number.isFinite(delta) || Math.abs(delta) < CONFIG.minDeltaPx) {
        return false;
    }
    if (Math.abs(delta) > CONFIG.maxDeltaPx) {
        captureAnchor();
        return false;
    }

    const prevScrollTop = chatEl.scrollTop;
    const maxScrollTop = Math.max(0, chatEl.scrollHeight - chatEl.clientHeight);
    const nextScrollTop = Math.max(0, Math.min(maxScrollTop, prevScrollTop + delta));
    if (Math.abs(nextScrollTop - prevScrollTop) < 0.5) {
        return false;
    }

    state.lastSelfScrollTop = nextScrollTop;
    state.ignoreScrollUntil = performance.now() + CONFIG.selfScrollIgnoreMs;
    chatEl.scrollTop = nextScrollTop;
    state.lastScrollHeight = chatEl.scrollHeight;
    state.lastCompensationAt = performance.now();
    state.compensations++;
    state.totalCompensatedPx += Math.abs(nextScrollTop - prevScrollTop);
    if (reason === 'non-user-scroll') {
        state.nonUserScrollFixes++;
    }
    return true;
}

function startRafGuard(durationMs) {
    if (!isEnabled() || !isGuardArmed()) return;
    const until = performance.now() + durationMs;
    if (until > state.rafGuardUntil) state.rafGuardUntil = until;
    if (state.rafId !== null) return;

    const tick = () => {
        state.rafId = null;
        if (!isEnabled() || !isGuardArmed() || !state.chatEl || !state.chatEl.isConnected) return;
        if (isUserInteracting()) return;
        if (state.anchors.length) {
            compensateIfShifted('raf-settle');
        }
        if (performance.now() < state.rafGuardUntil) {
            state.rafId = requestAnimationFrame(tick);
        }
    };
    state.rafId = requestAnimationFrame(tick);
}

function stopRafGuard() {
    state.rafGuardUntil = 0;
    if (state.rafId !== null) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
    }
}

// 仅观察最新消息 (.last_mes) 内部的媒体与前端面板，绝不观察历史虚拟楼层
function refreshObservedTargets() {
    const chatEl = state.chatEl;
    const ro = state.resizeObserver;
    if (!chatEl || !ro) return;

    const nextTargets = new Set();
    if (isEnabled()) {
        const lastMes = getLastMes(chatEl);
        if (lastMes) {
            nextTargets.add(lastMes);
            const mesText = lastMes.querySelector('.mes_text');
            if (mesText instanceof HTMLElement) nextTargets.add(mesText);
            const mediaNodes = lastMes.querySelectorAll(MEDIA_OR_PANEL_SELECTOR);
            for (let i = 0; i < mediaNodes.length; i++) {
                if (mediaNodes[i] instanceof Element) nextTargets.add(mediaNodes[i]);
            }
        }
    }

    for (const oldNode of state.observedNodes) {
        if (!nextTargets.has(oldNode) || !oldNode.isConnected) {
            try { ro.unobserve(oldNode); } catch { /* ignore */ }
            state.observedNodes.delete(oldNode);
        }
    }
    for (const node of nextTargets) {
        if (!state.observedNodes.has(node)) {
            try {
                ro.observe(node);
                state.observedNodes.add(node);
            } catch { /* ignore */ }
        }
    }
}

function scheduleRescan() {
    if (state.rescanTimer !== null) return;
    state.rescanTimer = setTimeout(() => {
        state.rescanTimer = null;
        refreshObservedTargets();
    }, 80);
}

function markUserInteraction(ms = CONFIG.touchFlingCooldownMs) {
    state.userScrollUntil = Math.max(state.userScrollUntil, performance.now() + ms);
    if (state.chatEl) {
        state.lastUserScrollHeight = state.chatEl.scrollHeight;
    }
    if (isStreamingNow()) {
        state.userAnchoredDuringStream = true;
    }
}

function isInsideLastMes(node) {
    const el = node instanceof Element ? node : node?.parentElement;
    if (!el) return false;
    return Boolean(el.closest('.mes.last_mes'));
}

function bindChat(chatEl) {
    if (state.chatEl === chatEl) return;
    unbindChat();
    state.chatEl = chatEl;
    state.lastScrollHeight = chatEl.scrollHeight;
    state.lastUserScrollHeight = chatEl.scrollHeight;

    const onTouchStart = () => {
        state.isTouching = true;
        markUserInteraction(CONFIG.touchFlingCooldownMs);
    };
    const onTouchMove = () => {
        state.isTouching = true;
        markUserInteraction(CONFIG.touchFlingCooldownMs);
    };
    const onTouchEnd = (event) => {
        if (event?.touches && event.touches.length > 0) return;
        state.isTouching = false;
        markUserInteraction(CONFIG.touchFlingCooldownMs);
        captureAnchor(true);
    };
    const onPointerDown = (event) => {
        if (event?.pointerType === 'touch') {
            state.isTouching = true;
            markUserInteraction(CONFIG.touchFlingCooldownMs);
            return;
        }
        state.isPointerDown = true;
        markUserInteraction(CONFIG.wheelCooldownMs);
    };
    const onPointerUp = (event) => {
        if (event?.pointerType === 'touch') {
            if (event.type === 'pointercancel') {
                markUserInteraction(CONFIG.touchFlingCooldownMs);
                return;
            }
            state.isTouching = false;
            markUserInteraction(CONFIG.touchFlingCooldownMs);
            captureAnchor(true);
            return;
        }
        if (!state.isPointerDown) return;
        state.isPointerDown = false;
        markUserInteraction(CONFIG.wheelCooldownMs);
        captureAnchor(true);
    };
    const onWheel = () => {
        markUserInteraction(CONFIG.wheelCooldownMs);
        captureAnchor(true);
    };
    const onKeyDown = (event) => {
        if (SCROLL_KEYS.has(event.key)) {
            const active = document.activeElement;
            if (!active || !active.matches('textarea, input, [contenteditable="true"]')) {
                markUserInteraction(CONFIG.wheelCooldownMs);
            }
        }
    };
    const onScrollEnd = () => {
        if (state.isTouching || state.isPointerDown) return;
        const now = performance.now();
        if (now < state.ignoreScrollUntil) return;
        state.userScrollUntil = 0;
        state.lastScrollHeight = chatEl.scrollHeight;
        state.lastUserScrollHeight = chatEl.scrollHeight;
        captureAnchor(true);
        refreshObservedTargets();
    };
    const onScroll = () => {
        const now = performance.now();
        const curSh = chatEl.scrollHeight;
        const shDelta = Math.abs(curSh - state.lastScrollHeight);
        state.lastScrollHeight = curSh;

        if (
            now < state.ignoreScrollUntil
            && state.lastSelfScrollTop !== null
            && Math.abs(chatEl.scrollTop - state.lastSelfScrollTop) < 2
        ) {
            return;
        }
        if (isFlingInterruptedByLayout(chatEl)) {
            state.userScrollUntil = 0;
        }

        // 关键保护：如果文档总高度根本没变（shDelta < 20px），说明这是用户的手指/滚轮/iframe内滑动，
        // 绝不能当成跳动回拉——一律更新锚点并续期用户滑动状态！
        if (isUserInteracting() || shDelta < CONFIG.minLayoutScrollHeightDeltaPx) {
            if (shDelta < CONFIG.minLayoutScrollHeightDeltaPx && isUserInteracting()) {
                state.userScrollUntil = Math.max(state.userScrollUntil, now + 600);
            }
            state.lastUserScrollHeight = curSh;
            captureAnchor(true);
            scheduleRescan();
            return;
        }

        // 只有：处于活跃保护窗口 + 文档高度发生了真实突变(>=20px) + 非用户交互，才回拉锚点
        if (isGuardArmed() && state.anchors.length) {
            compensateIfShifted('non-user-scroll');
            startRafGuard(CONFIG.mutationRafExtendMs);
        } else if (!shouldYieldToAutoScroll(chatEl)) {
            captureAnchor();
        }
        scheduleRescan();
    };
    const onMediaLoad = (event) => {
        const target = event?.target;
        if (!(target instanceof Element)) return;
        if (target.tagName !== 'IMG' && target.tagName !== 'IFRAME') return;
        if (!isInsideLastMes(target)) return;
        // 哪怕 ComfyUI 图片在 30 秒后才生完，只要落入 .last_mes 就短暂武装 1.5s 保护
        armGuard(CONFIG.mediaBurstSettleMs);
        compensateIfShifted('media-load');
        startRafGuard(CONFIG.mutationRafExtendMs);
    };

    chatEl.addEventListener('touchstart', onTouchStart, { passive: true });
    chatEl.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    chatEl.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerUp, { passive: true });
    chatEl.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('keydown', onKeyDown, { passive: true });
    chatEl.addEventListener('scroll', onScroll, { passive: true });
    chatEl.addEventListener('scrollend', onScrollEnd, { passive: true });
    chatEl.addEventListener('load', onMediaLoad, true);

    state._cleanupListeners = () => {
        chatEl.removeEventListener('touchstart', onTouchStart);
        chatEl.removeEventListener('touchmove', onTouchMove);
        window.removeEventListener('touchend', onTouchEnd);
        window.removeEventListener('touchcancel', onTouchEnd);
        chatEl.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerUp);
        chatEl.removeEventListener('wheel', onWheel);
        window.removeEventListener('keydown', onKeyDown);
        chatEl.removeEventListener('scroll', onScroll);
        chatEl.removeEventListener('scrollend', onScrollEnd);
        chatEl.removeEventListener('load', onMediaLoad, true);
    };

    if (typeof ResizeObserver === 'function') {
        state.resizeObserver = new ResizeObserver((entries) => {
            if (!isEnabled()) return;
            const hasLastMesResize = entries.some((e) => isInsideLastMes(e.target));
            if (!hasLastMesResize) return;
            if (!isGuardArmed()) return;
            if (compensateIfShifted('resize')) {
                startRafGuard(CONFIG.mutationRafExtendMs);
            }
        });
    }

    state.mutationObserver = new MutationObserver((records) => {
        if (!isEnabled()) return;
        let hasLastMesMediaOrDom = false;
        let needsRescan = false;
        for (const rec of records) {
            if (!isInsideLastMes(rec.target)) continue;
            if (rec.type === 'childList') {
                if (rec.addedNodes.length || rec.removedNodes.length) {
                    hasLastMesMediaOrDom = true;
                    needsRescan = true;
                    for (const n of rec.addedNodes) {
                        if (n instanceof Element && (n.matches(MEDIA_OR_PANEL_SELECTOR) || n.querySelector?.(MEDIA_OR_PANEL_SELECTOR))) {
                            armGuard(CONFIG.mediaBurstSettleMs);
                        }
                    }
                }
            } else if (rec.type === 'attributes') {
                const t = rec.target;
                if (t instanceof Element && (t.tagName === 'IFRAME' || t.matches(MEDIA_OR_PANEL_SELECTOR))) {
                    hasLastMesMediaOrDom = true;
                    if (isGuardArmed()) armGuard(CONFIG.mediaBurstSettleMs);
                }
            }
        }
        if (needsRescan) scheduleRescan();
        if (hasLastMesMediaOrDom && isGuardArmed()) {
            compensateIfShifted('mutation');
            if (state.anchors.length) {
                startRafGuard(CONFIG.mutationRafExtendMs);
            }
        }
    });
    state.mutationObserver.observe(chatEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'height', 'class'],
    });

    refreshObservedTargets();
    captureAnchor();
}

function unbindChat() {
    stopRafGuard();
    state._cleanupListeners?.();
    state._cleanupListeners = null;
    state.resizeObserver?.disconnect();
    state.resizeObserver = null;
    state.mutationObserver?.disconnect();
    state.mutationObserver = null;
    state.observedNodes.clear();
    if (state.rescanTimer !== null) {
        clearTimeout(state.rescanTimer);
        state.rescanTimer = null;
    }
    state.chatEl = null;
    state.anchors = [];
    state.armedUntil = 0;
}

function bindEvents(eventSource, eventTypes) {
    if (!eventSource?.on || !eventTypes) return;

    const resetAnchor = () => {
        state.anchors = [];
        state.userAnchoredDuringStream = false;
        state.armedUntil = 0;
        stopRafGuard();
        scheduleRescan();
    };
    const onMessageSettling = () => {
        armGuard(CONFIG.postGenSettleMs);
        scheduleRescan();
        if (state.chatEl) {
            if (!state.anchors.length) captureAnchor(true);
            else compensateIfShifted('message-event');
            startRafGuard(CONFIG.mutationRafExtendMs);
        }
    };

    for (const ev of [eventTypes.CHAT_CHANGED, eventTypes.MESSAGE_SWIPED]) {
        if (ev) eventSource.on(ev, resetAnchor);
    }
    for (const ev of [
        eventTypes.MESSAGE_RECEIVED,
        eventTypes.CHARACTER_MESSAGE_RENDERED,
        eventTypes.GENERATION_ENDED,
        eventTypes.MESSAGE_UPDATED,
    ]) {
        if (ev) eventSource.on(ev, onMessageSettling);
    }
}

function tryBindChat(attempt = 0) {
    const chatEl = getChatEl();
    if (chatEl) {
        bindChat(chatEl);
        return;
    }
    if (attempt < 40) {
        setTimeout(() => tryBindChat(attempt + 1), 250);
    }
}

export function refreshScrollAnchorGuard() {
    state.enabled = Boolean(isEnabledFn());
    if (!state.enabled) {
        state.anchors = [];
        state.userAnchoredDuringStream = false;
        state.armedUntil = 0;
        stopRafGuard();
        refreshObservedTargets();
        return;
    }
    if (!state.chatEl || !state.chatEl.isConnected) {
        tryBindChat(0);
        return;
    }
    refreshObservedTargets();
    captureAnchor();
}

export function getScrollAnchorGuardState() {
    const primary = state.anchors[0] || null;
    return {
        installed: state.installed,
        enabled: isEnabled(),
        armed: isGuardArmed(),
        observedCount: state.observedNodes.size,
        compensations: state.compensations,
        totalCompensatedPx: Math.round(state.totalCompensatedPx),
        recoveries: state.recoveries,
        nonUserScrollFixes: state.nonUserScrollFixes,
        anchorCount: state.anchors.length,
        anchorMesId: primary?.mesId ?? null,
        anchorPrefix: primary?.textPrefix ?? null,
        anchorOffset: primary ? Math.round(primary.offsetFromChatTop) : null,
        userAnchoredDuringStream: state.userAnchoredDuringStream,
        rafActive: state.rafId !== null,
    };
}

export function installScrollAnchorGuard({ eventSource, eventTypes, isEnabled: enabledGetter } = {}) {
    if (typeof enabledGetter === 'function') {
        isEnabledFn = enabledGetter;
    }
    if (state.installed) {
        refreshScrollAnchorGuard();
        return;
    }
    state.installed = true;
    state.enabled = Boolean(isEnabledFn());

    bindEvents(eventSource, eventTypes);
    tryBindChat(0);
    console.info(LOG, 'installed');
}
