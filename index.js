// magical pc的酒馆补丁 (ST-TT-Patch)
//
// TauriTavern / SillyTavern 前端补丁集合（不修改上游扩展文件）：
//   1. 世界书移动端选择框与布局修复
//   2. 预设面板功能支持图标颜色
//   3. 预设条目列表刷新修复 (prompt-manager-fix.js)
//   4. 智绘姬流式预生成 + 自动点击同开与去重
//   5. 智绘姬双工具 Context 破限代理 (chatu8-context-toolcall.js)
//   6. 聊天防误触与分帧无感加载 (chat-ux-fix.js)
//   7. 闲置自动暂停装饰动画 (idle-anim-guard.js)
//   8. TT DOM 虚拟化兼容护栏 (chat-surface-compat.js)
//   9. 后台滑动生成 (bg-swipe.js)
//   10. 阅读视口防乱跳稳定器 (scroll-anchor-guard.js)
//   11. 手机端消息底部「回到本楼顶部」按钮 (mes-top-btn.js)
//   12. GitHub 更新检查 (update-checker.js)

import { saveSettingsDebounced, eventSource } from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';
import { installPromptManagerHostFix, refreshPromptManagerNow, getPromptManagerHostFixState } from './prompt-manager-fix.js';
import { installChatUxFix, refreshChatUxFix, getChatUxFixState } from './chat-ux-fix.js';
import { installIdleAnimGuard, refreshIdleAnimGuard, getIdleAnimGuardState } from './idle-anim-guard.js';
import { installChatSurfaceCompat, refreshChatSurfaceCompat, getChatSurfaceCompatState } from './chat-surface-compat.js';
import { installChatu8ContextToolCall, getChatu8ContextToolCallState } from './chatu8-context-toolcall.js';
import { installBgSwipe, refreshBgSwipe, getBgSwipeState } from './bg-swipe.js';
import { installScrollAnchorGuard, refreshScrollAnchorGuard, getScrollAnchorGuardState } from './scroll-anchor-guard.js';
import { installMesTopBtn, refreshMesTopBtn, getMesTopBtnState, isMobilePlatform } from './mes-top-btn.js';
import { checkForUpdates, scheduleAutoUpdateCheck, getUpdateCheckerState, CURRENT_VERSION, REPO_URL } from './update-checker.js';

const LOG = '[ST-TT-Patch]';
const MODULE = 'yusora_st_tt_patch';
const LEGACY_CHATU8_MODULE = 'st_chatu8_both_fix';
const CHATU8 = 'st-chatu8';
const BAI_BAI_STATE_KEY = '__baiBaiToolkitExtensionInstalled';
const BAI_BAI_WORLD_INFO_STATE_KEY = '__baiBaiToolkitWorldInfoVueListOptimization';
const STYLE_ID = 'st-tt-patch-style';
const SETTINGS_ID = 'st_tt_patch_settings';
const FIX_STATE_KEY = '__stTTPatch';
const CHATU8_IDS = ['enablePregen', 'zidongdianji', 'zidongdianji2'];

const defaults = Object.freeze({
    worldInfoMobileFix: false,
    mediaIconCss: false,
    chatu8AllowBoth: false,
    promptManagerHostFix: false,
    swipeGestureGuard: false,
    chunkedLoadMore: false,
    idleAnimPause: false,
    chatSurfaceCompat: false,
    chatu8ContextToolCall: false,
    bgSwipe: false,
    scrollAnchorGuard: false,
    mesTopBtn: false,
    autoCheckUpdate: true,
    unlockAllChecks: false,
    // 从智绘姬互斥撤销逻辑继承的 want*
    wantPregen: null,
    wantAutoClick: null,
    wantAutoClick2: null,
});

function isTauriTavern() {
    return Boolean(globalThis.__TAURITAVERN__);
}

function isBaiBaiInstalled() {
    return Boolean(
        globalThis[BAI_BAI_STATE_KEY]
        || globalThis[BAI_BAI_WORLD_INFO_STATE_KEY]
        || document.querySelector('script[src*="ST-BaiBai-Tools"], [id*="bai_bai"], [id*="baibai"]')
    );
}

function isChatu8Installed() {
    if (document.querySelector('script[src*="st-chatu8"], #enablePregen, #zidongdianji, #zidongdianji2')) {
        return true;
    }
    const cfg = extension_settings?.[CHATU8];
    return Boolean(cfg && typeof cfg === 'object' && Object.keys(cfg).length > 0);
}

function settings() {
    migrateLegacySettings();
    extension_settings[MODULE] = { ...defaults, ...(extension_settings[MODULE] || {}) };
    return extension_settings[MODULE];
}

function migrateLegacySettings() {
    if (extension_settings[MODULE]) return;
    const legacy = extension_settings[LEGACY_CHATU8_MODULE];
    if (!legacy || typeof legacy !== 'object') return;
    extension_settings[MODULE] = {
        ...defaults,
        chatu8AllowBoth: legacy.allowBoth !== false,
        wantPregen: legacy.wantPregen ?? null,
        wantAutoClick: legacy.wantAutoClick ?? null,
        wantAutoClick2: legacy.wantAutoClick2 ?? null,
    };
    console.info(`${LOG} migrated settings from ${LEGACY_CHATU8_MODULE}`);
}

function chatu8() {
    if (!extension_settings[CHATU8] || typeof extension_settings[CHATU8] !== 'object') {
        extension_settings[CHATU8] = {};
    }
    return extension_settings[CHATU8];
}

function isTrue(value) {
    return String(value) === 'true';
}

// ---------- 柏宝箱:样式 ----------

function installStyle() {
    let style = document.getElementById(STYLE_ID);
    if (!style) {
        style = document.createElement('style');
        style.id = STYLE_ID;
        document.head.append(style);
    }
    const s = settings();
    const parts = [];
    if (s.worldInfoMobileFix) {
        parts.push(`
#world_editor_select[data-bai-bai-toolkit-world-info-editor-select-search="true"] ~ .select2-container {
    min-width: min(100%, 14em);
}`);
    }
    if (s.mediaIconCss) {
        parts.push(`
#bai_bai_toolkit_preset_interface_collapse_wrapper input[type="checkbox"]:not(:checked) ~ [data-cc-toggle],
#bai_bai_toolkit_preset_interface_collapse_wrapper input[type="checkbox"]:not(:checked) ~ *:has([data-cc-toggle]),
#bai_bai_toolkit_preset_interface_collapse_wrapper [data-cc-toggle="false"] > .icon-supported,
#bai_bai_toolkit_preset_interface_collapse_wrapper [data-cc-toggle="true"] > .icon-unsupported {
    display: none;
}
#bai_bai_toolkit_preset_interface_collapse_wrapper [data-cc-toggle="true"] > .icon-supported {
    color: var(--active);
}
#bai_bai_toolkit_preset_interface_collapse_wrapper [data-cc-toggle="false"] > .icon-unsupported {
    color: var(--golden);
}`);
    }
    style.textContent = parts.join('\n');
}

// ---------- 柏宝箱:世界书移动端布局重触发 ----------

function getBaiBaiWorldInfoState() {
    const state = globalThis[BAI_BAI_STATE_KEY]?.[BAI_BAI_WORLD_INFO_STATE_KEY];
    return state && typeof state === 'object' ? state : null;
}

function getEntriesList() {
    const list = document.getElementById('world_popup_entries_list');
    return list instanceof HTMLElement ? list : null;
}

function reapplyBaiBaiMobileLayout(fix) {
    if (!settings().worldInfoMobileFix) return false;
    const state = getBaiBaiWorldInfoState();
    const handler = state?.mobileHeaderLayoutHandler;
    if (!state?.enabled || typeof handler !== 'function' || !getEntriesList()) {
        return false;
    }
    try {
        handler();
    } catch (error) {
        console.warn(`${LOG} BaiBai mobile layout handler failed`, error);
        return false;
    }
    ensureEntryObserver(fix, state);
    return true;
}

function ensureEntryObserver(fix, state = getBaiBaiWorldInfoState()) {
    const list = getEntriesList();
    if (!settings().worldInfoMobileFix || !state?.enabled || state.mobileLayoutMutationObserver || !list) {
        disconnectEntryObserver(fix);
        return;
    }
    if (fix.entryObserver && fix.entryObserverTarget === list) return;
    disconnectEntryObserver(fix);
    const observer = new MutationObserver(mutations => {
        if (!settings().worldInfoMobileFix) {
            disconnectEntryObserver(fix);
            return;
        }
        const current = getBaiBaiWorldInfoState();
        if (!current?.enabled || current.mobileLayoutMutationObserver) {
            disconnectEntryObserver(fix);
            return;
        }
        const hasEntryEdit = mutations.some(mutation => [...mutation.addedNodes].some(node => node instanceof Element
            && (node.matches('.world_entry_edit') || node.querySelector?.('.world_entry_edit'))));
        if (hasEntryEdit && typeof current.mobileHeaderLayoutHandler === 'function') {
            try {
                current.mobileHeaderLayoutHandler();
            } catch (error) {
                console.warn(`${LOG} BaiBai mobile layout handler failed`, error);
            }
        }
    });
    observer.observe(list, { childList: true, subtree: true });
    fix.entryObserver = observer;
    fix.entryObserverTarget = list;
}

function disconnectEntryObserver(fix) {
    fix.entryObserver?.disconnect();
    fix.entryObserver = null;
    fix.entryObserverTarget = null;
}

function installReattachWatcher(fix) {
    const root = document.getElementById('WorldInfo');
    if (!(root instanceof HTMLElement)) {
        if ((fix.rootRetries = (fix.rootRetries || 0) + 1) <= 20) {
            setTimeout(() => installReattachWatcher(fix), 500);
        }
        return;
    }
    let listConnected = Boolean(getEntriesList());
    let scheduled = false;
    const check = () => {
        scheduled = false;
        const connected = Boolean(getEntriesList());
        if (connected && !listConnected) {
            reapplyBaiBaiMobileLayout(fix);
        }
        listConnected = connected;
    };
    fix.reattachObserver = new MutationObserver(() => {
        if (!scheduled) {
            scheduled = true;
            queueMicrotask(check);
        }
    });
    fix.reattachObserver.observe(root, { childList: true, subtree: true });
    const { eventSource, event_types: eventTypes } = globalThis.SillyTavern?.getContext?.() ?? {};
    const kick = () => setTimeout(() => {
        if (getEntriesList() && !document.getElementById('world_popup')?.dataset.baiBaiWorldInfoPopupLayout) {
            reapplyBaiBaiMobileLayout(fix);
        }
    }, 0);
    if (eventSource?.on && eventTypes?.APP_READY) {
        eventSource.on(eventTypes.APP_READY, kick);
    }
}

// ---------- 智绘姬:流式+自动点击同开 ----------
//
// 0.1.0 失败原因:智绘姬的开关是 `.st-chatu8-toggle` 滑块,点击时走
// `checkbox.prop('checked', !x).trigger('change')` —— jQuery 的 trigger 不会派发原生 DOM 事件,
// 所以旧版 document.addEventListener('change') 根本收不到,互斥照常生效。
//
// 0.1.1 做法(四道保险,任一条都能把互斥撤回):
//   a. $(document).on('change', ...) 委托:原生 change 和 jQuery trigger 都能收到,在智绘姬自己的
//      处理器之后执行,记录用户意图(want*)并立刻恢复被强关的另一项。
//   b. 包一层 toastr.info/warning:标题为「功能互斥提示」的提示直接吞掉,并在微任务里恢复设置
//      (覆盖开关处理器 + 启动时「历史配置双开」两条路径)。
//   c. 启动后 15 秒内每 250ms 校正一次(智绘姬 loadSettingsIntoUI 晚于本扩展)。
//   d. 常驻 1.5s 看门狗:只在「想要开、却被关、而另一项开着」这一互斥特征出现时恢复,
//      其它来源(预设导入、智绘姬 AI 改设置)把某项关掉则视为用户意图,跟随。
//
// 运行时去重:见 installDedupeGuard()。

const CHATU8_TOAST_TITLE = '功能互斥提示';
const WANT_KEY = { enablePregen: 'wantPregen', zidongdianji: 'wantAutoClick', zidongdianji2: 'wantAutoClick2' };
const REQ_EVENT = 'generate-image-request';
const RESP_EVENT = 'generate-image-response';

function allowBoth() {
    return Boolean(settings().chatu8AllowBoth);
}

function setCheckbox(id, on) {
    const el = document.getElementById(id);
    if (el && el.type === 'checkbox' && el.checked !== on) {
        el.checked = on;
    }
}

function syncCheckboxes() {
    const s = chatu8();
    for (const id of CHATU8_IDS) setCheckbox(id, isTrue(s[id]));
}

function bothOn() {
    const s = chatu8();
    return allowBoth() && isTrue(s.enablePregen) && (isTrue(s.zidongdianji) || isTrue(s.zidongdianji2));
}

// 用当前智绘姬设置补齐 want*。本扩展 loading_order=-2000,init 时 extension_settings 已从磁盘读入,
// 而智绘姬(9)的「历史双开 → 关流式」还没执行,所以这里读到的是用户上次保存的真实值。
function seedWants() {
    const s = chatu8();
    const mine = settings();
    let changed = false;
    for (const id of CHATU8_IDS) {
        const key = WANT_KEY[id];
        if (isTrue(s[id]) && mine[key] !== true) {
            mine[key] = true;
            changed = true;
        } else if (mine[key] === null || mine[key] === undefined) {
            mine[key] = isTrue(s[id]);
            changed = true;
        }
    }
    if (changed) saveSettingsDebounced();
}

let enforcing = false;
// 把 want* 为 true、却被互斥关掉的项恢复为 true。返回是否有改动。
function enforceWants(reason) {
    if (!allowBoth() || enforcing) return false;
    enforcing = true;
    try {
        const s = chatu8();
        const mine = settings();
        const restored = [];
        for (const id of CHATU8_IDS) {
            if (mine[WANT_KEY[id]] === true && !isTrue(s[id])) {
                s[id] = 'true';
                restored.push(id);
            }
        }
        syncCheckboxes();
        if (restored.length) {
            saveSettingsDebounced();
            console.info(`${LOG} chatu8 mutex undone (${reason})`, restored, {
                enablePregen: s.enablePregen,
                zidongdianji: s.zidongdianji,
                zidongdianji2: s.zidongdianji2,
            });
        }
        return restored.length > 0;
    } finally {
        enforcing = false;
    }
}

// a. 用户点开关(原生 change 或 jQuery trigger('change') 都会冒泡到这里)
function onChatu8Toggle(event) {
    const t = event.target;
    if (!(t instanceof HTMLInputElement) || t.type !== 'checkbox' || !CHATU8_IDS.includes(t.id)) return;
    if (!allowBoth() || enforcing) return;
    const mine = settings();
    const s = chatu8();
    mine[WANT_KEY[t.id]] = t.checked;
    s[t.id] = t.checked ? 'true' : 'false';
    enforceWants(`toggle ${t.id}=${t.checked}`);
    saveSettingsDebounced();
}

function bindToggleHandlers() {
    const $ = globalThis.jQuery || globalThis.$;
    const selector = CHATU8_IDS.map(id => `#${id}`).join(', ');
    if (typeof $ === 'function' && $.fn?.on) {
        $(document).on('change.yusoraChatu8', selector, onChatu8Toggle);
    } else {
        // 没有 jQuery 时退回原生(智绘姬本身依赖 jQuery,理论上不会走到)
        document.addEventListener('change', onChatu8Toggle, false);
    }
}

// b. 吞掉「功能互斥提示」并立刻撤销
function wrapToastr() {
    const toastr = globalThis.toastr;
    if (!toastr) return false;
    for (const level of ['info', 'warning', 'success']) {
        const original = toastr[level];
        if (typeof original !== 'function' || original.__yusoraChatu8) continue;
        const wrapped = function (message, title, ...rest) {
            if (allowBoth() && String(title ?? '') === CHATU8_TOAST_TITLE
                && /流式预生成|自动点击/.test(String(message ?? ''))) {
                console.info(`${LOG} suppressed st-chatu8 mutex toast: ${message}`);
                queueMicrotask(() => enforceWants('toast'));
                setTimeout(() => enforceWants('toast+0'), 0);
                return undefined;
            }
            return original.call(this, message, title, ...rest);
        };
        wrapped.__yusoraChatu8 = true;
        wrapped.__original = original;
        toastr[level] = wrapped;
    }
    return true;
}

// c + d. 启动期密集校正 + 常驻看门狗
function startWatchdog() {
    let tries = 0;
    const burst = () => {
        enforceWants('startup');
        if (++tries < 60) setTimeout(burst, 250);
    };
    setTimeout(burst, 0);

    setInterval(() => {
        if (!allowBoth() || enforcing) return;
        const s = chatu8();
        const mine = settings();
        const pregen = isTrue(s.enablePregen);
        const auto = isTrue(s.zidongdianji) || isTrue(s.zidongdianji2);
        let adopt = false;
        for (const id of CHATU8_IDS) {
            const key = WANT_KEY[id];
            const on = isTrue(s[id]);
            if (on && mine[key] !== true) {
                mine[key] = true; // 其它途径打开 → 跟随
                adopt = true;
            } else if (!on && mine[key] === true) {
                const otherOn = id === 'enablePregen' ? auto : pregen;
                if (!otherOn) {
                    mine[key] = false; // 不是互斥特征 → 当成用户/预设关掉的,跟随
                    adopt = true;
                }
            }
        }
        if (adopt) saveSettingsDebounced();
        enforceWants('watchdog');
    }, 1500);
}

// ---------- 智绘姬:同开时的重复生图守卫 ----------
//
// 智绘姬自带的去重:预生成会 registerAutoClickHandled(prompt),自动点击检查 handledAutoClickPromptMd5s /
// isGenerating 后跳过。但有缝隙:
//   - GENERATION_ENDED 时 pregenManager.clear() 会 stopGenerating() 清掉「生成中」标记,
//     后端那张图其实还在画;而自动点击窗口也是在 GENERATION_ENDED 打开的;
//   - 流式文本与最终渲染文本经正则/替换后若有细微差异,md5 对不上就会再点一次;
//   - 缓存关闭(cache=0)时,预生成画完不入库,自动点击查库落空会重画。
//
// 0.1.2 规则(只在两者同开时生效,只管 chatu8-id-* 请求):
//   · 用户亲手操作一律放行:最近 2 秒内有真实点按/双击/触摸/按键(主文档 + 同源 iframe 内都算),
//     这个请求就是手动的,不合并、不复用,不管提示词或种子是否相同。双击图片重画、点「生成图片」都走这里。
//   · 只有自动请求(流式预生成、自动点击)会被去重,且必须同时满足:
//       同一楼层(消息)+ 同一提示词(宽松规范化)+ 同一轮生成(GENERATION_STARTED 之间)。
//     a. 同楼层同提示词已有请求在途 → 丢弃新请求,等原请求返回后用新 id 回放结果;
//     b. 同楼层同提示词本轮 20 秒内刚画完 → 直接回放上次结果。
//   · 不看种子:智绘姬的请求事件里本来就没有种子(种子在各后端处理器里按设置现取,随机种子每次都不同),
//     流式预生成和自动点击对同一条消息的同一提示词本来就是同一张图的重复请求。
//   楼层:自动点击的请求能找到刚被置为 data-loading 的按钮,取其所在 .mes 的 mesid;
//         预生成没有按钮,取正在流式输出的最后一条消息。找不到楼层时退回只比提示词(仍限本轮)。

function normPrompt(p) {
    return String(p ?? '').trim().replace(/[\r\n]/g, '').replaceAll('《', '<').replaceAll('》', '>')
        .replace(/，/g, ',').replace(/；/g, ';').replace(/：/g, ':');
}

// 去重键比智绘姬自己的 md5 更宽松:忽略大小写、多余空白和逗号两侧空格,
// 这样流式文本与最终渲染文本只差空格时也能认出是同一张图。
function looseKey(p) {
    return normPrompt(p).toLowerCase().replace(/\s+/g, ' ').replace(/\s*([,;:])\s*/g, '$1').trim();
}

function requestKey(data) {
    const prompt = looseKey(data.prompt);
    if (!prompt) return '';
    const change = looseKey(data.change);
    const extra = change && change !== prompt ? change : '';
    const mode = data.isVideo || data.activeMode === 'video' ? 'v' : 'i';
    return `${mode}|${prompt}|${extra}|${data.retouchPrompt || ''}|${data.videoPrompt || ''}`;
}

function allDocs() {
    const docs = [document];
    for (const frame of document.querySelectorAll('iframe')) {
        try {
            if (frame.contentDocument) docs.push(frame.contentDocument);
        } catch {
            // 跨域 iframe 读不到,忽略
        }
    }
    return docs;
}

function floorOfElement(el) {
    if (!el) return null;
    let mes = el.closest?.('.mes');
    if (!mes) {
        try {
            mes = el.ownerDocument?.defaultView?.frameElement?.closest?.('.mes') || null;
        } catch {
            mes = null;
        }
    }
    const id = mes?.getAttribute('mesid');
    return id !== null && id !== undefined && id !== '' ? String(id) : null;
}

// 找到这次请求对应的楼层。triggerGeneration 在 emit 前同步把按钮置为 data-loading,所以取最新的那个。
function floorOfRequest(id) {
    let best = null;
    let bestAt = -1;
    for (const doc of allDocs()) {
        let buttons = [];
        try {
            buttons = doc.querySelectorAll(`button[data-request-id="${CSS.escape(id)}"][data-loading="true"]`);
        } catch {
            buttons = [];
        }
        for (const b of buttons) {
            const at = Number(b.dataset.loadingStartedAt || 0);
            if (at >= bestAt) {
                bestAt = at;
                best = b;
            }
        }
    }
    if (best) return { floor: floorOfElement(best), source: 'button' };
    // 没有按钮在加载 → 流式预生成,属于正在输出的最后一条消息
    const chat = globalThis.SillyTavern?.getContext?.()?.chat;
    const floor = Array.isArray(chat) && chat.length ? String(chat.length - 1) : null;
    return { floor, source: 'pregen' };
}

function sameFloor(a, b) {
    return a === null || b === null || a === b;
}

const dedupe = {
    inflight: new Map(), // key -> [{ id, at, floor, epoch, waiters:Set<id> }]
    idToEntry: new Map(),
    recent: new Map(), // key -> [{ at, floor, epoch, data }]
    epoch: 0,
    lastManualAt: 0,
    lastManualType: '',
    log: [],
    stats: { coalesced: 0, replayed: 0, manualPassed: 0, autoPassed: 0 },
};

const INFLIGHT_TTL = 10 * 60 * 1000;
const RECENT_TTL = 20 * 1000;
const MANUAL_GRACE = 2000;
const MANUAL_EVENTS = ['click', 'dblclick', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown'];

function markManual(event) {
    if (event.isTrusted) {
        dedupe.lastManualAt = Date.now();
        dedupe.lastManualType = event.type;
    }
}

// 双击图片重画可能发生在 iframe 里(前端卡/美化),所以同源 iframe 也要挂监听。
const watchedDocs = new WeakSet();
function watchManual(doc) {
    if (!doc || watchedDocs.has(doc)) return;
    watchedDocs.add(doc);
    for (const type of MANUAL_EVENTS) doc.addEventListener(type, markManual, { capture: true, passive: true });
}
function watchFrames() {
    for (const doc of allDocs()) watchManual(doc);
}

function pushLog(entry) {
    dedupe.log.push({ t: Date.now(), ...entry });
    if (dedupe.log.length > 50) dedupe.log.shift();
}

function installDedupeGuard(eventSource) {
    if (!eventSource || typeof eventSource.emit !== 'function' || eventSource.emit.__yusoraChatu8) return false;
    const originalEmit = eventSource.emit;

    watchFrames();
    setInterval(watchFrames, 1000);

    const resetInflight = () => {
        dedupe.inflight.clear();
        dedupe.idToEntry.clear();
    };
    try {
        // 用户在任务管理里取消 / 切聊天时清空,避免后端卡死后同提示词一直被合并
        eventSource.on?.('st_chatu8_cancel_task', resetInflight);
        const types = globalThis.SillyTavern?.getContext?.()?.eventTypes;
        if (types?.CHAT_CHANGED) eventSource.on?.(types.CHAT_CHANGED, () => { resetInflight(); dedupe.recent.clear(); dedupe.epoch++; });
        // 每轮真实生成(含重新生成/滑动)开新一轮:去重只在同一轮内的预生成与自动点击之间生效
        if (types?.GENERATION_STARTED) {
            eventSource.on?.(types.GENERATION_STARTED, (type, _options, dryRun) => {
                if (dryRun || type === 'quiet') return;
                dedupe.epoch++;
                dedupe.recent.clear();
            });
        }
    } catch (error) {
        console.warn(`${LOG} dedupe reset hooks failed`, error);
    }

    const replay = (self, data, id) => {
        setTimeout(() => {
            try {
                originalEmit.call(self, RESP_EVENT, { ...data, id });
            } catch (error) {
                console.warn(`${LOG} dedupe replay failed`, error);
            }
        }, 0);
    };

    const wrapped = function (event, ...args) {
        try {
            const data = args[0];
            if (event === REQ_EVENT && data && typeof data === 'object' && String(data.id || '').startsWith('chatu8-id-')) {
                const key = requestKey(data);
                const now = Date.now();
                const id = String(data.id);
                if (key) {
                    for (const [k, list] of dedupe.inflight) {
                        const alive = list.filter(v => now - v.at <= INFLIGHT_TTL);
                        if (alive.length) dedupe.inflight.set(k, alive);
                        else dedupe.inflight.delete(k);
                    }
                    const { floor, source } = floorOfRequest(id);
                    const manual = now - dedupe.lastManualAt <= MANUAL_GRACE;
                    const epoch = dedupe.epoch;
                    if (manual) {
                        dedupe.stats.manualPassed++;
                        pushLog({ id, floor, source, action: 'manual-pass', via: dedupe.lastManualType });
                    } else if (bothOn()) {
                        const pending = (dedupe.inflight.get(key) || [])
                            .find(v => v.epoch === epoch && sameFloor(v.floor, floor));
                        if (pending) {
                            if (id !== pending.id) pending.waiters.add(id);
                            dedupe.stats.coalesced++;
                            pushLog({ id, floor, source, action: 'merged', into: pending.id });
                            console.info(`${LOG} dedupe: auto request ${id} (floor ${floor}) merged into in-flight ${pending.id}`);
                            return Promise.resolve();
                        }
                        const done = (dedupe.recent.get(key) || [])
                            .find(v => v.epoch === epoch && sameFloor(v.floor, floor) && now - v.at < RECENT_TTL);
                        if (done) {
                            dedupe.stats.replayed++;
                            pushLog({ id, floor, source, action: 'replayed', ageMs: now - done.at });
                            console.info(`${LOG} dedupe: auto request ${id} (floor ${floor}) finished ${now - done.at}ms ago, replaying`);
                            replay(this, done.data, id);
                            return Promise.resolve();
                        }
                        dedupe.stats.autoPassed++;
                        pushLog({ id, floor, source, action: 'auto-pass' });
                    }
                    const entry = { id, at: now, floor, epoch, key, waiters: new Set() };
                    const list = (dedupe.inflight.get(key) || []).filter(v => v.id !== id);
                    list.push(entry);
                    dedupe.inflight.set(key, list);
                    dedupe.idToEntry.set(id, entry);
                }
            } else if (event === RESP_EVENT && data && typeof data === 'object' && data.id) {
                const id = String(data.id);
                const entry = dedupe.idToEntry.get(id);
                if (entry) {
                    dedupe.idToEntry.delete(id);
                    const list = (dedupe.inflight.get(entry.key) || []).filter(v => v !== entry);
                    if (list.length) dedupe.inflight.set(entry.key, list);
                    else dedupe.inflight.delete(entry.key);
                    if (data.success && !data.fromCache) {
                        const now = Date.now();
                        const recent = (dedupe.recent.get(entry.key) || [])
                            .filter(v => now - v.at < RECENT_TTL && !(v.floor === entry.floor && v.epoch === entry.epoch));
                        recent.push({ at: now, floor: entry.floor, epoch: entry.epoch, data: { ...data } });
                        dedupe.recent.set(entry.key, recent);
                    }
                    for (const waiter of entry.waiters) replay(this, data, waiter);
                }
            }
        } catch (error) {
            console.warn(`${LOG} dedupe guard error (ignored)`, error);
        }
        return originalEmit.apply(this, [event, ...args]);
    };
    wrapped.__yusoraChatu8 = true;
    wrapped.__original = originalEmit;
    eventSource.emit = wrapped;
    return true;
}

function initChatu8Parts() {
    bindToggleHandlers();
    if (!wrapToastr()) {
        let n = 0;
        const retry = () => { if (!wrapToastr() && ++n < 40) setTimeout(retry, 250); };
        setTimeout(retry, 250);
    }
    seedWants();
    startWatchdog();
    installDedupeGuard(eventSource);
}

// ---------- 设置面板 ----------

function installSettingsPanel(fix) {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById(SETTINGS_ID)) return;

    const mine = settings();

    const wrapper = document.createElement('div');
    wrapper.id = SETTINGS_ID;
    wrapper.className = 'extension_container';
    wrapper.innerHTML = `
<div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
        <b>magical pc的酒馆补丁</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
        <label class="checkbox_label" for="yusora_patch_world_info">
            <input type="checkbox" id="yusora_patch_world_info">
            <span>世界书移动端选择框修复</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_media_icons">
            <input type="checkbox" id="yusora_patch_media_icons">
            <span>预设面板功能支持图标颜色</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_pm_host_fix">
            <input type="checkbox" id="yusora_patch_pm_host_fix">
            <span>预设条目列表刷新修复</span>
        </label>
        <hr>
        <label class="checkbox_label" for="yusora_patch_chatu8_both">
            <input type="checkbox" id="yusora_patch_chatu8_both">
            <span>智绘姬：允许同时开启「流式预生成」和「自动点击」</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_chatu8_context_tool">
            <input type="checkbox" id="yusora_patch_chatu8_context_tool">
            <span>智绘姬：双工具 Context 破限代理</span>
        </label>
        <hr>
        <label class="checkbox_label" for="yusora_patch_swipe_guard">
            <input type="checkbox" id="yusora_patch_swipe_guard">
            <span>聊天防误触</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_chunked_load">
            <input type="checkbox" id="yusora_patch_chunked_load">
            <span>分帧无感加载 + 顶滑自动预加载</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_idle_anim">
            <input type="checkbox" id="yusora_patch_idle_anim">
            <span>闲置自动暂停装饰动画</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_chat_surface_compat">
            <input type="checkbox" id="yusora_patch_chat_surface_compat">
            <span>TT DOM 虚拟化兼容护栏</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_bg_swipe">
            <input type="checkbox" id="yusora_patch_bg_swipe">
            <span>后台滑动生成</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_scroll_anchor">
            <input type="checkbox" id="yusora_patch_scroll_anchor">
            <span>阅读视口防乱跳稳定（实验版）</span>
        </label>
        <label class="checkbox_label" for="yusora_patch_mes_top_btn">
            <input type="checkbox" id="yusora_patch_mes_top_btn">
            <span>消息底部「回到本楼顶部」按钮（仅手机端）</span>
        </label>
        <hr>
        <label class="checkbox_label" for="st_tt_patch_auto_update">
            <input type="checkbox" id="st_tt_patch_auto_update">
            <span>启动时自动检查更新</span>
        </label>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:8px;">
            <button type="button" id="st_tt_patch_check_update_btn" class="menu_button menu_button_icon" style="width:auto;padding:4px 10px;">
                <i class="fa-solid fa-rotate"></i>
                <span>检查更新</span>
            </button>
            <button type="button" id="st_tt_patch_unlock_btn" class="menu_button menu_button_icon" style="width:auto;padding:4px 10px;" title="如认为环境/扩展自动检测有误，可点击解锁所有灰掉的选项">
                <i class="fa-solid fa-unlock"></i>
                <span>解锁全部选项</span>
            </button>
            <span id="st_tt_patch_update_status" style="font-size:12px;opacity:0.85;"></span>
            <a id="st_tt_patch_repo_link" target="_blank" rel="noopener noreferrer" style="font-size:12px;margin-left:auto;opacity:0.85;text-decoration:underline;">GitHub</a>
        </div>
    </div>
</div>`;
    container.append(wrapper);

    const worldBox = wrapper.querySelector('#yusora_patch_world_info');
    const iconBox = wrapper.querySelector('#yusora_patch_media_icons');
    const chatu8Box = wrapper.querySelector('#yusora_patch_chatu8_both');
    const chatu8CtxToolBox = wrapper.querySelector('#yusora_patch_chatu8_context_tool');
    const pmBox = wrapper.querySelector('#yusora_patch_pm_host_fix');
    const swipeBox = wrapper.querySelector('#yusora_patch_swipe_guard');
    const chunkedBox = wrapper.querySelector('#yusora_patch_chunked_load');
    const idleAnimBox = wrapper.querySelector('#yusora_patch_idle_anim');
    const chatSurfaceBox = wrapper.querySelector('#yusora_patch_chat_surface_compat');
    const bgSwipeBox = wrapper.querySelector('#yusora_patch_bg_swipe');
    const scrollAnchorBox = wrapper.querySelector('#yusora_patch_scroll_anchor');
    const mesTopBtnBox = wrapper.querySelector('#yusora_patch_mes_top_btn');
    const autoUpdateBox = wrapper.querySelector('#st_tt_patch_auto_update');
    const checkUpdateBtn = wrapper.querySelector('#st_tt_patch_check_update_btn');
    const unlockBtn = wrapper.querySelector('#st_tt_patch_unlock_btn');
    const updateStatusEl = wrapper.querySelector('#st_tt_patch_update_status');
    const repoLinkEl = wrapper.querySelector('#st_tt_patch_repo_link');

    const applyAvailability = (checkbox, available, reasonText, unlocked) => {
        if (!checkbox) return;
        const label = checkbox.closest('label');
        const span = label?.querySelector('span');
        if (span && !span.dataset.baseLabel) {
            span.dataset.baseLabel = span.textContent || '';
        }
        const effective = available || unlocked;
        checkbox.disabled = !effective;
        if (label) {
            label.style.opacity = effective ? '' : '0.45';
            label.style.pointerEvents = effective ? '' : 'none';
            label.title = available ? '' : (unlocked ? `已强制解锁（自动检测：${reasonText}）` : reasonText);
        }
        if (span) {
            span.textContent = available
                ? span.dataset.baseLabel
                : (unlocked ? `${span.dataset.baseLabel}（已强制解锁）` : `${span.dataset.baseLabel}（${reasonText}）`);
        }
    };

    const syncUnlockBtnText = () => {
        if (!unlockBtn) return;
        const unlocked = Boolean(settings().unlockAllChecks);
        const icon = unlockBtn.querySelector('i');
        const label = unlockBtn.querySelector('span');
        if (icon) icon.className = unlocked ? 'fa-solid fa-lock' : 'fa-solid fa-unlock';
        if (label) label.textContent = unlocked ? '恢复自动检测锁定' : '解锁全部选项';
    };

    const refreshFeatureAvailability = () => {
        const unlocked = Boolean(settings().unlockAllChecks);
        const hasTT = isTauriTavern();
        const hasBaiBai = isBaiBaiInstalled();
        const hasChatu8 = isChatu8Installed();
        const isMob = isMobilePlatform();

        applyAvailability(
            worldBox,
            hasTT && hasBaiBai,
            !hasTT ? '仅 TauriTavern 可用' : '未检测到柏宝箱',
            unlocked,
        );
        applyAvailability(iconBox, hasTT, '仅 TauriTavern 可用', unlocked);
        applyAvailability(chatSurfaceBox, hasTT, '仅 TauriTavern 可用', unlocked);
        applyAvailability(chatu8Box, hasChatu8, '未检测到智绘姬', unlocked);
        applyAvailability(chatu8CtxToolBox, hasChatu8, '未检测到智绘姬', unlocked);
        applyAvailability(mesTopBtnBox, isMob, '仅手机端可用', unlocked);
        syncUnlockBtnText();
    };

    unlockBtn?.addEventListener('click', () => {
        settings().unlockAllChecks = !Boolean(settings().unlockAllChecks);
        saveSettingsDebounced();
        refreshFeatureAvailability();
        refreshMesTopBtn();
        installStyle();
    });

    refreshFeatureAvailability();
    wrapper.querySelector('.inline-drawer-toggle')?.addEventListener('click', refreshFeatureAvailability);
    setTimeout(refreshFeatureAvailability, 1500);
    setTimeout(refreshFeatureAvailability, 4000);
    const appReadyEvent = globalThis.SillyTavern?.getContext?.()?.eventTypes?.APP_READY;
    if (appReadyEvent && eventSource?.on) {
        eventSource.on(appReadyEvent, refreshFeatureAvailability);
    }

    worldBox.checked = Boolean(mine.worldInfoMobileFix);
    iconBox.checked = Boolean(mine.mediaIconCss);
    chatu8Box.checked = Boolean(mine.chatu8AllowBoth);
    chatu8CtxToolBox.checked = Boolean(mine.chatu8ContextToolCall);
    pmBox.checked = Boolean(mine.promptManagerHostFix);
    swipeBox.checked = Boolean(mine.swipeGestureGuard);
    chunkedBox.checked = Boolean(mine.chunkedLoadMore);
    idleAnimBox.checked = Boolean(mine.idleAnimPause);
    chatSurfaceBox.checked = Boolean(mine.chatSurfaceCompat);
    bgSwipeBox.checked = Boolean(mine.bgSwipe);
    scrollAnchorBox.checked = Boolean(mine.scrollAnchorGuard);
    mesTopBtnBox.checked = Boolean(mine.mesTopBtn);
    autoUpdateBox.checked = Boolean(mine.autoCheckUpdate);
    updateStatusEl.textContent = `当前 v${CURRENT_VERSION}`;
    repoLinkEl.href = REPO_URL;

    worldBox.addEventListener('change', () => {
        settings().worldInfoMobileFix = worldBox.checked;
        saveSettingsDebounced();
        installStyle();
        if (worldBox.checked) reapplyBaiBaiMobileLayout(fix);
        else disconnectEntryObserver(fix);
    });
    iconBox.addEventListener('change', () => {
        settings().mediaIconCss = iconBox.checked;
        saveSettingsDebounced();
        installStyle();
    });
    pmBox.addEventListener('change', () => {
        settings().promptManagerHostFix = pmBox.checked;
        saveSettingsDebounced();
        if (pmBox.checked) refreshPromptManagerNow();
    });
    chatu8Box.addEventListener('change', () => {
        const mine = settings();
        mine.chatu8AllowBoth = chatu8Box.checked;
        if (chatu8Box.checked) {
            seedWants();
            enforceWants('allowBoth on');
        } else {
            mine.wantPregen = null;
            mine.wantAutoClick = null;
            mine.wantAutoClick2 = null;
        }
        saveSettingsDebounced();
    });
    chatu8CtxToolBox.addEventListener('change', () => {
        settings().chatu8ContextToolCall = chatu8CtxToolBox.checked;
        saveSettingsDebounced();
    });
    swipeBox.addEventListener('change', () => {
        settings().swipeGestureGuard = swipeBox.checked;
        saveSettingsDebounced();
        refreshChatUxFix();
    });
    chunkedBox.addEventListener('change', () => {
        settings().chunkedLoadMore = chunkedBox.checked;
        saveSettingsDebounced();
        refreshChatUxFix();
    });
    idleAnimBox.addEventListener('change', () => {
        settings().idleAnimPause = idleAnimBox.checked;
        saveSettingsDebounced();
        refreshIdleAnimGuard();
    });
    chatSurfaceBox.addEventListener('change', () => {
        settings().chatSurfaceCompat = chatSurfaceBox.checked;
        saveSettingsDebounced();
        refreshChatSurfaceCompat();
    });
    bgSwipeBox.addEventListener('change', () => {
        settings().bgSwipe = bgSwipeBox.checked;
        saveSettingsDebounced();
        refreshBgSwipe();
    });
    scrollAnchorBox.addEventListener('change', () => {
        settings().scrollAnchorGuard = scrollAnchorBox.checked;
        saveSettingsDebounced();
        refreshScrollAnchorGuard();
    });
    mesTopBtnBox.addEventListener('change', () => {
        settings().mesTopBtn = mesTopBtnBox.checked;
        saveSettingsDebounced();
        refreshMesTopBtn();
    });
    autoUpdateBox.addEventListener('change', () => {
        settings().autoCheckUpdate = autoUpdateBox.checked;
        saveSettingsDebounced();
    });
    checkUpdateBtn.addEventListener('click', async () => {
        checkUpdateBtn.disabled = true;
        updateStatusEl.textContent = '正在检查更新...';
        const res = await checkForUpdates({ silent: false });
        checkUpdateBtn.disabled = false;
        if (!res.ok) {
            updateStatusEl.textContent = `检查失败：${res.error || '网络异常'}`;
        } else if (res.hasUpdate) {
            updateStatusEl.textContent = `发现新版本 v${res.latestVersion}（当前 v${res.currentVersion}）`;
        } else {
            updateStatusEl.textContent = `已是最新版 v${res.currentVersion}`;
        }
    });
}

// ---------- init ----------

function initBaiBaiParts(fix) {
    if (!isTauriTavern() && !settings().unlockAllChecks) {
        console.info(`${LOG} BaiBai parts skipped (not TauriTavern)`);
        return;
    }
    installStyle();
    installReattachWatcher(fix);
}

function init() {
    if (globalThis[FIX_STATE_KEY]) return;
    settings();
    const fix = {
        reattachObserver: null,
        entryObserver: null,
        entryObserverTarget: null,
        reapply: () => reapplyBaiBaiMobileLayout(fix),
    };
    globalThis[FIX_STATE_KEY] = fix;
    globalThis.yusoraSTTTPatch = {
        settings,
        chatu8,
        enforceWants,
        seedWants,
        bothOn,
        dedupe,
        reapplyBaiBaiMobileLayout: () => reapplyBaiBaiMobileLayout(fix),
        promptManagerHostFix: getPromptManagerHostFixState,
        chatUx: getChatUxFixState,
        idleAnimGuard: getIdleAnimGuardState,
        chatSurfaceCompat: getChatSurfaceCompatState,
        chatu8ContextToolCall: getChatu8ContextToolCallState,
        bgSwipe: getBgSwipeState,
        scrollAnchorGuard: getScrollAnchorGuardState,
        mesTopBtn: getMesTopBtnState,
        updateChecker: getUpdateCheckerState,
        checkForUpdates,
    };
    globalThis.stTTPatch = globalThis.yusoraSTTTPatch;
    // 兼容旧全局名,避免其它调试脚本失效
    globalThis.stChatu8BothFix = globalThis.yusoraSTTTPatch;
    globalThis.__baiBaiTTFix = fix;

    const eventTypes = globalThis.SillyTavern?.getContext?.()?.eventTypes;
    installChatu8ContextToolCall({ isEnabled: () => Boolean(settings().chatu8ContextToolCall) });
    installChatSurfaceCompat({ isEnabled: () => Boolean(settings().chatSurfaceCompat) });
    initBaiBaiParts(fix);
    installPromptManagerHostFix({ isEnabled: () => Boolean(settings().promptManagerHostFix), eventSource });
    initChatu8Parts();
    installChatUxFix({
        getConfig: () => ({
            swipeGestureGuard: Boolean(settings().swipeGestureGuard),
            chunkedLoadMore: Boolean(settings().chunkedLoadMore),
        }),
        eventSource,
        eventTypes,
    });
    installIdleAnimGuard({
        isEnabled: () => Boolean(settings().idleAnimPause),
        eventSource,
        eventTypes,
    });
    installBgSwipe({ isEnabled: () => Boolean(settings().bgSwipe) });
    installScrollAnchorGuard({
        isEnabled: () => Boolean(settings().scrollAnchorGuard),
        eventSource,
        eventTypes,
    });
    installMesTopBtn({
        isEnabled: () => Boolean(settings().mesTopBtn),
        isForceUnlocked: () => Boolean(settings().unlockAllChecks),
        eventSource,
        eventTypes,
    });
    scheduleAutoUpdateCheck({ isEnabled: () => Boolean(settings().autoCheckUpdate) });
    installSettingsPanel(fix);
    console.info(`${LOG} installed v${CURRENT_VERSION}`, {
        worldInfoMobileFix: settings().worldInfoMobileFix,
        mediaIconCss: settings().mediaIconCss,
        chatu8AllowBoth: settings().chatu8AllowBoth,
        chatu8ContextToolCall: settings().chatu8ContextToolCall,
        promptManagerHostFix: settings().promptManagerHostFix,
        swipeGestureGuard: settings().swipeGestureGuard,
        chunkedLoadMore: settings().chunkedLoadMore,
        idleAnimPause: settings().idleAnimPause,
        chatSurfaceCompat: settings().chatSurfaceCompat,
        bgSwipe: settings().bgSwipe,
        scrollAnchorGuard: settings().scrollAnchorGuard,
        mesTopBtn: settings().mesTopBtn,
        autoCheckUpdate: settings().autoCheckUpdate,
        tt: isTauriTavern(),
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
    init();
}
