// TT ChatSurface（DOM 虚拟化）兼容护栏（不修改上游 st-chatu8 / ST-Prompt-Template 等文件）
//
// 根因：TT 开启「聊天 DOM 虚拟化」后，#chat 处于有界 ChatSurface 托管模式
// (window.__TAURITAVERN__.api.chatSurface.isManagedOwnershipRequired() === true)。
// JS-Slash-Runner 会通过 prepareContent 申领 .mes_text 内的 <div class="TH-render"><pre> 运行时源码节点。
// 第三方扩展若直接执行 mesText.innerHTML = ... 或 $(mesText).html(...)（例如智绘姬 st-chatu8 的
// imageInserter renderMessage / newline_fix render，或 Prompt Template 的 d.html(g)），会直接销毁
// 已申领的 DOM 节点并使 ChatSurface 内部活跃源码登记表失配，随后 updateMessageBlock 立即抛出：
//   "ChatSurface message <id> runtime source ownership diverged" 并强制关闭虚拟化。
//
// 处理策略（仅在 isManagedOwnershipRequired() === true 且本项启用时介入，静态模式完全零干预）：
// 1. 通过调用栈首帧快速放行 TT 宿主写入（mes-text-write.js / tauri / script.js 等）及非 .mes_text 写入。
// 2. st-chatu8 均先改 chat[id].mes 再整楼重绘：重定向为宿主 updateMessageBlock(id, chat[id], { rerenderMessage: true })。
// 3. 其它扩展（如 ST-Prompt-Template）若试图直接覆写仍持有 .TH-render / runtime host 的 .mes_text：
//    在不移动/不卸载已有直接子级 runtime host 的前提下，仅原地更新其前后的兄弟文本/标签节点；
//    若结构数量不匹配，则回退为 updateMessageBlock 安全重绘，避免触发 ownership diverged。

import * as stScript from '../../../../script.js';

const LOG = '[ST-TT-Patch]';
const RUNTIME_HOST_SELECTOR = '.TH-render, .xiaobaix-iframe-wrapper, [data-tt-runtime-slot-id]';

const state = {
    installed: false,
    jQueryHooked: false,
    enabled: true,
    inRedirect: false,
    redirected: 0,
    preserved: 0,
    deferred: 0,
    fallbackRerender: 0,
    lastEvent: null,
};

let isEnabledFn = () => true;

function isManagedChatSurface() {
    try {
        return globalThis.__TAURITAVERN__?.api?.chatSurface?.isManagedOwnershipRequired?.() === true;
    } catch {
        return false;
    }
}

function getUpdateMessageBlock() {
    if (typeof stScript.updateMessageBlock === 'function') return stScript.updateMessageBlock;
    const fn = globalThis.SillyTavern?.getContext?.()?.updateMessageBlock;
    return typeof fn === 'function' ? fn : null;
}

function getChatArray() {
    if (Array.isArray(stScript.chat)) return stScript.chat;
    const arr = globalThis.SillyTavern?.getContext?.()?.chat;
    return Array.isArray(arr) ? arr : null;
}

function getManagedMesTextContext(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return null;
    if (!el.classList?.contains('mes_text')) return null;
    const mesEl = el.closest?.('.mes[mesid]');
    if (!mesEl) return null;
    const chatEl = mesEl.parentElement;
    if (!chatEl || chatEl.id !== 'chat') return null;
    const rawId = mesEl.getAttribute('mesid');
    if (rawId === null || rawId === '') return null;
    const mesId = Number(rawId);
    if (!Number.isInteger(mesId) || mesId < 0) return null;
    return { mesEl, mesId };
}

function classifyCaller(stack) {
    if (!stack) return 'unknown';
    const lines = String(stack).split('\n');
    for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line || !line.includes('://')) continue;
        if (line.includes('/ST-TT-Patch/') || line.includes('/Yusora-ST-TT-Patch/')) continue;
        if (line.toLowerCase().includes('jquery')) continue;
        if (line.includes('/scripts/extensions/')) {
            if (line.includes('/st-chatu8/')) return 'st-chatu8';
            return 'extension';
        }
        return 'host';
    }
    return 'unknown';
}

function runManagedUpdate(mesId, reason) {
    const chatArr = getChatArray();
    const updateFn = getUpdateMessageBlock();
    const msg = chatArr?.[mesId];
    if (!msg || !updateFn) return false;

    const invoke = () => {
        state.inRedirect = true;
        try {
            updateFn(mesId, msg, { rerenderMessage: true });
        } finally {
            state.inRedirect = false;
        }
    };

    try {
        invoke();
        state.redirected++;
        state.lastEvent = { type: reason, mesId, mode: 'sync', at: Date.now() };
        return true;
    } catch (error) {
        const msgText = String(error?.message || error || '');
        if (/reentr|transaction|commit/i.test(msgText)) {
            state.deferred++;
            state.lastEvent = { type: reason, mesId, mode: 'microtask', error: msgText, at: Date.now() };
            queueMicrotask(() => {
                if (state.inRedirect) return;
                try {
                    invoke();
                } catch (deferredErr) {
                    console.warn(`${LOG} chat-surface-compat deferred updateMessageBlock(${mesId}) failed`, deferredErr);
                }
            });
            return true;
        }
        console.warn(`${LOG} chat-surface-compat updateMessageBlock(${mesId}) failed`, error);
        return false;
    }
}

function isDirectChildRuntimeHost(node) {
    return node?.nodeType === 1 && typeof node.matches === 'function' && node.matches(RUNTIME_HOST_SELECTOR);
}

function patchPreservingDirectRuntimeHosts(mesTextEl, htmlString) {
    const liveChildren = Array.from(mesTextEl.childNodes);
    const liveHostIndices = [];
    for (let i = 0; i < liveChildren.length; i++) {
        if (isDirectChildRuntimeHost(liveChildren[i])) {
            liveHostIndices.push(i);
        }
    }
    // 确认至少存在直接子级 runtime host，且不存在更深层嵌套的 runtime host
    const totalHosts = mesTextEl.querySelectorAll(RUNTIME_HOST_SELECTOR).length;
    if (liveHostIndices.length === 0 || liveHostIndices.length !== totalHosts) {
        return false;
    }

    const tpl = document.createElement('template');
    tpl.innerHTML = htmlString;
    const nextChildren = Array.from(tpl.content.childNodes);
    const nextHostIndices = [];
    for (let i = 0; i < nextChildren.length; i++) {
        if (isDirectChildRuntimeHost(nextChildren[i])) {
            nextHostIndices.push(i);
        }
    }
    const nextTotalHosts = tpl.content.querySelectorAll(RUNTIME_HOST_SELECTOR).length;
    if (nextHostIndices.length !== liveHostIndices.length || nextTotalHosts !== liveHostIndices.length) {
        return false;
    }

    // 校验前后对应位置的 runtime host（.TH-render 内 <pre> 源码或 slot）是否匹配，避免错位保留
    for (let k = 0; k < liveHostIndices.length; k++) {
        const liveHost = liveChildren[liveHostIndices[k]];
        const nextHost = nextChildren[nextHostIndices[k]];
        if (liveHost.tagName !== nextHost.tagName) return false;
        const livePre = liveHost.querySelector(':scope > pre');
        const nextPre = nextHost.querySelector(':scope > pre');
        if (Boolean(livePre) !== Boolean(nextPre)) return false;
        if (livePre && nextPre && livePre.textContent !== nextPre.textContent) return false;
    }

    // 仅替换每个 liveHost 之间的非 host 兄弟节点；liveHost 本身原地不动（iframe 与 claimed source 均不断连）
    const kCount = liveHostIndices.length;
    let liveStart = 0;
    let nextStart = 0;

    for (let k = 0; k <= kCount; k++) {
        const liveEnd = k < kCount ? liveHostIndices[k] : liveChildren.length;
        const nextEnd = k < kCount ? nextHostIndices[k] : nextChildren.length;
        const anchor = k < kCount ? liveChildren[liveEnd] : null;

        for (let i = liveStart; i < liveEnd; i++) {
            const oldNode = liveChildren[i];
            if (oldNode.parentNode === mesTextEl) {
                mesTextEl.removeChild(oldNode);
            }
        }
        for (let i = nextStart; i < nextEnd; i++) {
            const newNode = nextChildren[i];
            if (anchor) mesTextEl.insertBefore(newNode, anchor);
            else mesTextEl.appendChild(newNode);
        }

        liveStart = liveEnd + 1;
        nextStart = nextEnd + 1;
    }

    state.preserved++;
    return true;
}

function handleExtensionMesTextWrite(mesTextEl, mesId, htmlString, nativeWrite) {
    const caller = classifyCaller((new Error()).stack);
    if (caller === 'host' || caller === 'unknown') {
        return false;
    }

    if (caller === 'st-chatu8') {
        if (runManagedUpdate(mesId, 'st-chatu8-innerHTML')) {
            return true;
        }
        return false;
    }

    // 其它扩展（如 ST-Prompt-Template d.html(g)）：若当前 .mes_text 无任何 runtime host，直接放行
    if (!mesTextEl.querySelector(RUNTIME_HOST_SELECTOR)) {
        return false;
    }

    if (patchPreservingDirectRuntimeHosts(mesTextEl, htmlString)) {
        state.lastEvent = { type: 'extension-preserve', mesId, caller, at: Date.now() };
        return true;
    }

    // runtime host 数量变化或嵌套无法原地保留时，改走 updateMessageBlock 安全重建，避免 ownership diverged
    if (runManagedUpdate(mesId, 'extension-fallback-rerender')) {
        state.fallbackRerender++;
        return true;
    }

    nativeWrite();
    return true;
}

function installInnerHtmlHook() {
    const proto = Element.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'innerHTML');
    if (!desc || typeof desc.set !== 'function' || desc.set.__yusoraChatSurfaceCompat) return;

    const nativeSet = desc.set;
    const wrappedSet = function (value) {
        if (!state.inRedirect && state.enabled && isEnabledFn() && isManagedChatSurface()) {
            const ctx = getManagedMesTextContext(this);
            if (ctx) {
                const handled = handleExtensionMesTextWrite(
                    this,
                    ctx.mesId,
                    value == null ? '' : String(value),
                    () => nativeSet.call(this, value),
                );
                if (handled) return;
            }
        }
        return nativeSet.call(this, value);
    };
    wrappedSet.__yusoraChatSurfaceCompat = true;

    Object.defineProperty(proto, 'innerHTML', {
        configurable: desc.configurable !== false,
        enumerable: desc.enumerable,
        get: desc.get,
        set: wrappedSet,
    });
}

function installJQueryHtmlHook() {
    if (state.jQueryHooked) return true;
    const jq = globalThis.jQuery || globalThis.$;
    const fn = jq?.fn;
    if (!fn || typeof fn.html !== 'function') return false;
    if (fn.html.__yusoraChatSurfaceCompat) {
        state.jQueryHooked = true;
        return true;
    }

    const origHtml = fn.html;
    const wrappedHtml = function (value) {
        if (
            arguments.length >= 1
            && typeof value === 'string'
            && !state.inRedirect
            && state.enabled
            && isEnabledFn()
            && isManagedChatSurface()
        ) {
            const first = this[0];
            if (this.length === 1 && first) {
                const ctx = getManagedMesTextContext(first);
                if (ctx) {
                    const handled = handleExtensionMesTextWrite(
                        first,
                        ctx.mesId,
                        value,
                        () => origHtml.apply(this, arguments),
                    );
                    if (handled) return this;
                }
            } else if (this.length > 1) {
                let anyManaged = false;
                for (let i = 0; i < this.length; i++) {
                    if (getManagedMesTextContext(this[i])) {
                        anyManaged = true;
                        break;
                    }
                }
                if (anyManaged) {
                    const caller = classifyCaller((new Error()).stack);
                    if (caller !== 'host' && caller !== 'unknown') {
                        for (let i = 0; i < this.length; i++) {
                            const el = this[i];
                            const ctx = getManagedMesTextContext(el);
                            if (ctx) {
                                const handled = handleExtensionMesTextWrite(
                                    el,
                                    ctx.mesId,
                                    value,
                                    () => origHtml.call(jq(el), value),
                                );
                                if (!handled) origHtml.call(jq(el), value);
                            } else {
                                origHtml.call(jq(el), value);
                            }
                        }
                        return this;
                    }
                }
            }
        }
        return origHtml.apply(this, arguments);
    };
    wrappedHtml.__yusoraChatSurfaceCompat = true;
    fn.html = wrappedHtml;
    state.jQueryHooked = true;
    return true;
}

export function installChatSurfaceCompat(options = {}) {
    if (typeof options.isEnabled === 'function') {
        isEnabledFn = options.isEnabled;
    }
    state.enabled = Boolean(isEnabledFn());

    if (!state.installed) {
        state.installed = true;
        installInnerHtmlHook();
        if (!installJQueryHtmlHook()) {
            let tries = 0;
            const retry = () => {
                if (!installJQueryHtmlHook() && ++tries < 40) {
                    setTimeout(retry, 200);
                }
            };
            setTimeout(retry, 200);
        }
    }
}

export function refreshChatSurfaceCompat() {
    state.enabled = Boolean(isEnabledFn());
}

export function getChatSurfaceCompatState() {
    return {
        installed: state.installed,
        jQueryHooked: state.jQueryHooked,
        enabled: state.enabled,
        managedMode: isManagedChatSurface(),
        redirected: state.redirected,
        preserved: state.preserved,
        deferred: state.deferred,
        fallbackRerender: state.fallbackRerender,
        lastEvent: state.lastEvent,
    };
}
