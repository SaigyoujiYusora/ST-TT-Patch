// 后台滑动生成模块 (整合自 ST-TT-BgSwipe 0.1.1)
// 在不切换当前显示滑动的情况下，为最后一条 AI 消息在后台再生成一个新滑动。

import * as ST from '../../../../script.js';
import * as OAI from '../../../openai.js';
import * as REASON from '../../../reasoning.js';
import * as RA from '../../../RossAscends-mods.js';
import * as REGEX from '../../regex/engine.js';

const LOG = '[ST-TT-Patch][BgSwipe]';
const STYLE_ID = 'yusora-bgswipe-style';
const TITLE = '后台生成新滑动';
const BTN_HTML = `<div title="${TITLE}" aria-label="${TITLE}" class="mes_button bgswipe_btn fa-solid fa-layer-group interactable" tabindex="0" role="button"></div>`;

const BGSWIPE_CSS = `
#chat .mes:not(.last_mes) .bgswipe_btn,
#chat .mes[is_user="true"] .bgswipe_btn,
#chat .mes[is_system="true"] .bgswipe_btn {
    display: none !important;
}
#chat .bgswipe_btn.bgswipe-busy {
    color: var(--SmartThemeQuoteColor, #e18a24);
    animation: bgswipe-pulse 1.2s ease-in-out infinite;
    opacity: 0.7;
}
@keyframes bgswipe-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.45; }
}
#chat .bgswipe-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    margin: 4px 0 2px;
    padding: 2px 8px;
    border-radius: 12px;
    font-size: 0.82em;
    line-height: 1.6;
    opacity: 0.9;
    border: 1px solid var(--SmartThemeBorderColor, rgba(255, 255, 255, 0.2));
    background: var(--SmartThemeBlurTintColor, rgba(0, 0, 0, 0.25));
    user-select: none;
    align-self: flex-start;
    width: fit-content;
}
#chat .bgswipe-chip .bgswipe-act {
    cursor: pointer;
    padding: 0 4px;
    border-radius: 8px;
}
#chat .bgswipe-chip .bgswipe-jump {
    text-decoration: underline;
    color: var(--SmartThemeQuoteColor, #e18a24);
}
#chat .bgswipe-chip .bgswipe-act:hover {
    background: rgba(255, 255, 255, 0.12);
}
#chat .bgswipe-done > .fa-check {
    color: #5cb85c;
}
`;

const state = {
    installed: false,
    enabled: true,
    uiBound: false,
    eventsBound: false,
    confirming: false,
    /** @type {{chatId:string, mesId:number, message:object, controller:AbortController}|null} */
    job: null,
    /** @type {{chatId:string, message:object, mesId:number, swipeId:number}|null} */
    done: null,
};

let isEnabledFn = () => true;

const ctx = () => globalThis.SillyTavern?.getContext?.() ?? {};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const chatIdNow = () => String(ctx().getCurrentChatId?.() ?? '');

function toast(kind, msg, title = '后台滑动', opts = {}) {
    try { return globalThis.toastr?.[kind]?.(msg, title, opts); } catch { console.log(LOG, msg); }
}

function isEnabled() {
    return Boolean(state.enabled && isEnabledFn());
}

function isMainBusy() {
    const b = document.body.dataset;
    let swipeState = 'none';
    try { swipeState = ctx().swipe?.state?.() ?? 'none'; } catch { /* ignore */ }
    const sendPress = typeof ST.isGenerating === 'function' ? ST.isGenerating() : false;
    return sendPress || b.generating === 'true' || b.swiping === 'true' || swipeState !== 'none';
}

async function waitMainIdle(job) {
    while (isMainBusy()) {
        if (job?.controller.signal.aborted) throw job.controller.signal.reason ?? new DOMException('Aborted', 'AbortError');
        try { await Promise.race([ctx().waitForGenerationIdle?.(), sleep(1000)]); } catch { /* ignore */ }
        await sleep(250);
    }
}

function isJobTargetValid(job) {
    const chat = ctx().chat;
    return Array.isArray(chat) && chatIdNow() === job.chatId && chat[job.mesId] === job.message;
}

function checkTarget(mesId, { quiet = false } = {}) {
    const c = ctx();
    const fail = (m) => { if (!quiet) toast('warning', m); return false; };
    if (!isEnabled()) return fail('「后台滑动生成」开关已关闭。');
    if (c.groupId) return fail('暂不支持群聊。');
    if (!['openai', 'textgenerationwebui'].includes(c.mainApi)) return fail('目前只支持「聊天补全」和「文本补全」接口。');
    if (!chatIdNow()) return fail('请先打开一个聊天。');
    const msg = c.chat?.[mesId];
    if (!msg || msg.is_user || msg.is_system || msg.role === 'tool' || Array.isArray(msg.tool_calls) || msg.extra?.isSmallSys || msg.extra?.swipeable === false) {
        return fail('只能给 AI 消息生成滑动。');
    }
    if (mesId !== c.chat.length - 1) return fail('只能给最后一条 AI 消息后台生成滑动。');
    return true;
}

// ---------- prompt：走酒馆自己的 swipe 组装流程（dryRun，不动聊天界面） ----------

let capturing = false;
let captured = null;
function onAfterData(data, dryRun) {
    if (capturing && dryRun) captured = data;
}

function cloneGenerateData(data) {
    try {
        return structuredClone(data);
    } catch {
        // GENERATE_AFTER_DATA 可能携带含方法（如 ToolDefinition）的对象，剥离函数做安全深拷贝
        const seen = new WeakSet();
        const strip = (val) => {
            if (val === null || typeof val !== 'object') {
                return typeof val === 'function' ? undefined : val;
            }
            if (seen.has(val)) return undefined;
            seen.add(val);
            if (Array.isArray(val)) {
                return val.map(strip).filter((item) => item !== undefined);
            }
            const out = {};
            for (const [k, v] of Object.entries(val)) {
                if (typeof v === 'function') continue;
                const cloned = strip(v);
                if (cloned !== undefined) out[k] = cloned;
            }
            return out;
        };
        return strip(data);
    }
}

async function buildGenerateData() {
    captured = null;
    capturing = true;
    try {
        await ST.Generate('swipe', { signal: new AbortController().signal }, true);
    } finally {
        capturing = false;
    }
    const data = captured;
    captured = null;
    if (!data || data.prompt == null) throw new Error('无法组装提示词（没有选中角色或预设出错）');
    return cloneGenerateData(data);
}

// ---------- 发送请求：独立 AbortController，遵循用户流式设置防 Cloudflare 100s/120s 520 超时 ----------

async function requestReply(api, generateData, signal, onProgress) {
    const c = ctx();
    if (api === 'openai') {
        let messages = generateData.prompt;
        const ev = { chat: messages, dryRun: false };
        await c.eventSource.emit(c.eventTypes.CHAT_COMPLETION_PROMPT_READY, ev);
        messages = ev.chat;
        // 必须传 'swipe' 而非 'quiet'：SillyTavern 在 type === 'quiet' 时会强行关闭 stream_openai，
        // 导致长回复超过 100~120s 无响应触发 Cloudflare 520/524 超时截断。
        const data = await OAI.sendOpenAIRequest('swipe', messages, signal, { allowToolCalls: false });
        if (typeof data === 'function') {
            let last = null;
            let lastUiAt = 0;
            for await (const chunk of data()) {
                last = chunk;
                if (onProgress) {
                    const now = performance.now();
                    if (now - lastUiAt >= 500) {
                        lastUiAt = now;
                        const flatTools = normalizeToolCalls(chunk?.toolCalls);
                        const toolLen = flatTools.reduce((s, tc) => {
                            const args = tc?.function?.arguments;
                            return s + (typeof args === 'string' ? args.length : 0);
                        }, 0);
                        const len = (chunk?.text?.length || 0) + (chunk?.state?.reasoning?.length || 0) + toolLen;
                        onProgress(len);
                    }
                }
            }
            return {
                text: last?.text ?? '',
                reasoning: last?.state?.reasoning ?? '',
                toolCalls: Array.isArray(last?.toolCalls) ? last.toolCalls : [],
                state: last?.state ?? null,
                data: null,
            };
        }
        return { data };
    }
    const body = { ...generateData, stream: false };
    if ('streaming' in body) body.streaming = false;
    const res = await fetch(ST.getGenerateUrl(api), {
        method: 'POST',
        headers: c.getRequestHeaders(),
        cache: 'no-cache',
        body: JSON.stringify(body),
        signal,
    });
    if (!res.ok) {
        let detail = '';
        try { detail = JSON.stringify(await res.json()); } catch { /* ignore */ }
        throw new Error(`接口返回 ${res.status} ${detail}`.trim());
    }
    return { data: await res.json() };
}

function normalizeOneToolCall(item) {
    if (!item || typeof item !== 'object') return null;
    // OpenAI 标准结构：{ id, type, function: { name, arguments } }
    if (item.function && typeof item.function === 'object') {
        const rawArgs = item.function.arguments;
        const argsStr = typeof rawArgs === 'string'
            ? rawArgs
            : (rawArgs != null ? JSON.stringify(rawArgs) : '');
        return {
            id: item.id || '',
            type: item.type || 'function',
            function: {
                name: String(item.function.name ?? ''),
                arguments: argsStr,
            },
        };
    }
    // Claude tool_use：{ id, name, input }
    if (item.name && item.input !== undefined) {
        return {
            id: item.id || '',
            type: 'function',
            function: {
                name: String(item.name),
                arguments: typeof item.input === 'string' ? item.input : JSON.stringify(item.input),
            },
        };
    }
    // Google functionCall：{ name, args } 或 { functionCall: { name, args } }
    const gfc = item.functionCall && typeof item.functionCall === 'object' ? item.functionCall : item;
    if (gfc.name && gfc.args !== undefined) {
        return {
            id: item.id || '',
            type: 'function',
            function: {
                name: String(gfc.name),
                arguments: typeof gfc.args === 'string' ? gfc.args : JSON.stringify(gfc.args),
            },
        };
    }
    // 兜底：{ name, arguments }
    if (item.arguments !== undefined) {
        return {
            id: item.id || '',
            type: 'function',
            function: {
                name: String(item.name ?? ''),
                arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments),
            },
        };
    }
    return null;
}

/**
 * 将 SillyTavern/TauriTavern 流式或非流式返回的各种 toolCalls 形态统一展平为 1D OpenAI tool_calls 数组。
 * 注意：ToolManager.parseToolCalls 产出的流式 toolCalls 是二维数组 toolCalls[choiceIndex][toolCallIndex]。
 */
function normalizeToolCalls(raw) {
    if (!raw) return [];
    const items = [];
    const pushFrom = (node) => {
        if (!node) return;
        if (Array.isArray(node)) {
            for (const el of node) pushFrom(el);
            return;
        }
        if (typeof node !== 'object') return;
        // Cohere 包装：{ tool_calls: [...] }
        if (Array.isArray(node.tool_calls)) {
            pushFrom(node.tool_calls);
            return;
        }
        if (node.tool_calls && typeof node.tool_calls === 'object') {
            pushFrom(node.tool_calls);
            return;
        }
        const norm = normalizeOneToolCall(node);
        if (norm) items.push(norm);
    };

    if (Array.isArray(raw)) {
        // 优先取 choice 0（若有），否则全部展平
        if (raw.length > 0 && Array.isArray(raw[0])) {
            pushFrom(raw[0]);
            if (!items.length) pushFrom(raw.slice(1));
        } else {
            pushFrom(raw);
        }
        return items;
    }

    if (typeof raw === 'object') {
        if (Array.isArray(raw.choices)) {
            const ch = raw.choices.find((c) => c?.index === 0) ?? raw.choices[0];
            pushFrom(ch?.message?.tool_calls);
        }
        if (!items.length && Array.isArray(raw.content)) {
            pushFrom(raw.content.filter((b) => b?.type === 'tool_use'));
        }
        if (!items.length && Array.isArray(raw.responseContent?.parts)) {
            pushFrom(raw.responseContent.parts.filter((p) => p?.functionCall));
        }
        if (!items.length && raw.message?.tool_calls) {
            pushFrom(raw.message.tool_calls);
        }
    }
    return items;
}

function extractTextFromToolCalls(rawToolCalls) {
    const toolCalls = normalizeToolCalls(rawToolCalls);
    if (!toolCalls.length) return '';

    // 1. 若安装了 SPreset 预设输出预处理器，优先交给它按预设规则还原（传入规范化后的 1D tool_calls 数组）
    if (typeof globalThis.preprocessSPresetNonStreamingMessage === 'function') {
        try {
            const synthetic = {
                choices: [{
                    index: 0,
                    message: { role: 'assistant', content: '', tool_calls: toolCalls },
                    finish_reason: 'tool_calls',
                }],
            };
            const processed = globalThis.preprocessSPresetNonStreamingMessage(synthetic);
            const spText = typeof processed === 'string'
                ? processed
                : (processed?.choices?.[0]?.message?.content ?? synthetic.choices[0].message.content);
            if (typeof spText === 'string' && spText.trim()) {
                return spText;
            }
        } catch (e) {
            console.warn(LOG, 'preprocessSPresetNonStreamingMessage fallback:', e);
        }
    }

    // 2. 通用兜底：若同时存在辅助查询工具（如 context）与回复工具，过滤掉辅助查询工具防止 "sync" 混入正文
    const hasNonContext = toolCalls.some((tc) => String(tc?.function?.name ?? '').toLowerCase() !== 'context');
    const targets = hasNonContext
        ? toolCalls.filter((tc) => String(tc?.function?.name ?? '').toLowerCase() !== 'context')
        : toolCalls;

    const parts = [];
    for (const tc of targets) {
        const rawArgs = tc?.function?.arguments;
        if (typeof rawArgs !== 'string' || !rawArgs.trim()) continue;
        try {
            const obj = JSON.parse(rawArgs);
            if (typeof obj === 'string') {
                if (obj.trim()) parts.push(obj);
                continue;
            }
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                const segs = [];
                for (const [k, v] of Object.entries(obj)) {
                    if (typeof v !== 'string' || !v.trim()) continue;
                    // 若键名类似 think_nya / thinking，且值本身未带闭合标签，自动包上对应标签
                    if (/^think/i.test(k) && !v.trim().startsWith(`<${k}`)) {
                        segs.push(`<${k}>\n${v.trim()}\n</${k}>`);
                    } else {
                        segs.push(v);
                    }
                }
                if (segs.length) parts.push(segs.join('\n\n'));
            }
        } catch {
            // 若参数不是完整 JSON（如流式末尾偶发截断），尝试提取常见主字段
            const m = rawArgs.match(/"(?:game_content|content|reply|text|response)"\s*:\s*"([\s\S]+)"/);
            if (m) {
                try {
                    parts.push(JSON.parse(`"${m[1]}"`));
                } catch {
                    parts.push(m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"'));
                }
            }
        }
    }
    return parts.join('\n\n');
}

function extractReply(api, result) {
    const c = ctx();
    const pu = c.powerUserSettings;
    let text, reasoning;
    if (result.data) {
        const data = result.data;
        if (data?.error) throw new Error(data?.response || data?.error?.message || '接口返回错误');
        text = c.extractMessageFromData(data, api);
        reasoning = REASON.extractReasoningFromData?.(data, data?.requestContext ?? {}) ?? '';
        if (!String(text ?? '').trim()) {
            text = extractTextFromToolCalls(data);
        }
    } else {
        text = result.text;
        reasoning = result.reasoning;
        if (!String(text ?? '').trim() && result.toolCalls) {
            text = extractTextFromToolCalls(result.toolCalls);
        }
    }
    text = String(text ?? '');
    reasoning = String(reasoning ?? '');
    let reasoningType;
    if (!reasoning && pu?.reasoning?.auto_parse && typeof c.parseReasoningFromString === 'function') {
        const parsed = c.parseReasoningFromString(text);
        if (parsed) {
            reasoning = parsed.reasoning;
            text = parsed.content;
            reasoningType = 'parsed';
        }
    }
    if (reasoning) {
        try { reasoning = REGEX.getRegexedString(reasoning, REGEX.regex_placement.REASONING); } catch { /* ignore */ }
        if (pu?.trim_spaces) reasoning = reasoning.trim();
    }
    text = ST.cleanUpMessage({ getMessage: text, isImpersonate: false, isContinue: false, displayIncompleteSentences: false });
    if (!text.trim()) {
        console.warn(LOG, 'empty reply diagnostics:', {
            hasData: !!result.data,
            rawTextLen: String(result.text ?? '').length,
            reasoningLen: reasoning.length,
            rawToolCallsLen: Array.isArray(result.toolCalls) ? result.toolCalls.length : 0,
            normalizedToolCount: normalizeToolCalls(result.data ?? result.toolCalls).length,
        });
        throw new Error('模型返回了空内容');
    }
    return { text, reasoning, reasoningType };
}

// ---------- 写入新滑动（不改 swipe_id） ----------

async function appendSwipe(job, reply, meta) {
    const c = ctx();
    const msg = job.message;
    if (typeof ST.hydrateChatMessageSwipes === 'function' && msg.tt_swipe_cold) {
        if (!await ST.hydrateChatMessageSwipes(job.mesId)) throw new Error('消息已变化');
    }
    if (!Array.isArray(msg.swipes) || typeof msg.swipe_id !== 'number') {
        msg.swipes = [msg.mes ?? ''];
        msg.swipe_id = 0;
        msg.swipe_info = [{ send_date: msg.send_date, gen_started: msg.gen_started, gen_finished: msg.gen_finished, extra: cloneGenerateData(msg.extra ?? {}) }];
    }
    if (!Array.isArray(msg.swipe_info)) msg.swipe_info = [];
    try { ST.syncMesToSwipe?.(job.mesId); } catch { /* ignore */ }

    const extra = {
        api: meta.api,
        model: meta.model,
        reasoning: reply.reasoning || '',
        reasoning_duration: null,
        bgswipe_pending_receive: true,
    };
    if (reply.reasoningType) extra.reasoning_type = reply.reasoningType;
    const pu = c.powerUserSettings;
    if (pu?.message_token_count_enabled || pu?.message_token_rate_enabled) {
        try { extra.token_count = await c.getTokenCountAsync((reply.reasoning || '') + reply.text, 0); } catch { /* ignore */ }
    }
    if (!isJobTargetValid(job)) throw new Error('消息已变化');

    const swipeId = msg.swipes.length;
    msg.swipes.push(reply.text);
    for (let i = 0; i < swipeId; i++) {
        if (!msg.swipe_info[i] || typeof msg.swipe_info[i] !== 'object') msg.swipe_info[i] = { send_date: msg.send_date, extra: {} };
    }
    msg.swipe_info[swipeId] = {
        send_date: typeof RA.getMessageTimeStamp === 'function' ? RA.getMessageTimeStamp() : new Date().toISOString(),
        gen_started: meta.started,
        gen_finished: new Date(),
        extra,
    };
    msg.swipe_info.length = msg.swipes.length;
    return swipeId;
}

async function refreshCounter(mesId) {
    try {
        if (typeof ST.updateSwipeCounter === 'function') await ST.updateSwipeCounter(mesId);
        else ctx().swipe?.refresh?.(true, false);
    } catch (e) { console.warn(LOG, 'counter refresh failed', e); }
}

// ---------- 任务 ----------

async function runJob(mesId) {
    const c = ctx();
    const job = { chatId: chatIdNow(), mesId, message: c.chat[mesId], controller: new AbortController() };
    state.job = job;
    if (state.done && state.done.message === job.message) state.done = null;
    render();
    try {
        await waitMainIdle(job);
        if (!isJobTargetValid(job) || mesId !== ctx().chat.length - 1) throw new Error('消息已变化');
        const api = ctx().mainApi;
        const meta = { api: ST.getGeneratingApi?.() ?? api, model: ST.getGeneratingModel?.() ?? '', started: new Date() };
        const generateData = await buildGenerateData();
        if (!isJobTargetValid(job)) throw new Error('消息已变化');
        job.controller.signal.throwIfAborted();
        const result = await requestReply(api, generateData, job.controller.signal, (chars) => {
            if (state.job !== job) return;
            const $ = getJQ();
            if (typeof $ !== 'function') return;
            const label = chars >= 1000 ? `${(chars / 1000).toFixed(1)}k 字` : `${chars} 字`;
            $(`#chat .mes[mesid="${job.mesId}"] .bgswipe-running > span`).first().text(`后台生成新滑动中… (${label})`);
        });
        job.controller.signal.throwIfAborted();
        const reply = extractReply(api, result);
        await waitMainIdle(job);
        if (!isJobTargetValid(job) || mesId !== ctx().chat.length - 1) throw new Error('消息已变化');
        const swipeId = await appendSwipe(job, reply, meta);
        await refreshCounter(mesId);
        await ctx().saveChat();
        state.done = { chatId: job.chatId, message: job.message, mesId, swipeId };
        const total = job.message.swipes.length;
        toast('success', `新滑动 ${swipeId + 1}/${total} 已生成，点这里查看`, '后台滑动', {
            timeOut: 6000,
            onclick: () => jumpTo(state.done),
        });
    } catch (err) {
        const aborted = job.controller.signal.aborted || err?.name === 'AbortError';
        if (aborted) {
            const why = job.controller.signal.reason?.message;
            toast('info', why === 'Chat changed' ? '聊天已切换，后台生成已中止。'
                : why === 'Message deleted' ? '目标消息已删除，后台生成已中止。'
                    : why === 'Superseded' ? '有新消息了，后台生成已中止（结果不会追加）。'
                        : '已取消后台生成。');
        } else if (String(err?.message) === '消息已变化') {
            toast('warning', '聊天或消息已变化，这次后台生成的结果已丢弃。');
        } else {
            console.error(LOG, err);
            toast('error', `后台生成失败：${err?.message || err}`);
        }
    } finally {
        if (state.job === job) state.job = null;
        render();
    }
}

async function confirmBgSwipe() {
    const c = ctx();
    const title = '后台生成新滑动';
    const msg = '确定要在后台为当前最新回复再生成一条新滑动吗？（不会切走当前阅读页面）';
    try {
        if (typeof c?.Popup?.show?.confirm === 'function') {
            return Boolean(await c.Popup.show.confirm(title, msg));
        }
        if (typeof c?.callGenericPopup === 'function') {
            const confirmType = c.POPUP_TYPE?.CONFIRM ?? 2;
            return Boolean(await c.callGenericPopup(`<h4>${title}</h4><p>${msg}</p>`, confirmType));
        }
    } catch (e) {
        console.warn(LOG, 'confirm popup failed, fallback to window.confirm', e);
    }
    return window.confirm(msg);
}

async function onTrigger(mesId) {
    if (!isEnabled()) return;
    if (state.job) {
        return toast('info', '正在后台生成中，请等待完成');
    }
    if (state.confirming) return;
    if (!checkTarget(mesId)) return;

    state.confirming = true;
    let confirmed = false;
    try {
        confirmed = await confirmBgSwipe();
    } finally {
        state.confirming = false;
    }
    if (!confirmed) return;
    if (!isEnabled() || state.job || !checkTarget(mesId)) return;

    if (isMainBusy()) toast('info', '酒馆正在生成，结束后会自动开始后台生成。');
    runJob(mesId);
}

function cancelAll() {
    state.job?.controller.abort(new DOMException('Cancelled', 'AbortError'));
    render();
}

async function hydratePendingSwipeIfNeeded(mesId) {
    const c = ctx();
    const msg = c.chat?.[mesId];
    if (!msg || typeof msg.swipe_id !== 'number') return;
    const swipeId = msg.swipe_id;
    const infoExtra = msg.swipe_info?.[swipeId]?.extra;
    const msgExtra = msg.extra;
    const isPending = Boolean(infoExtra?.bgswipe_pending_receive || msgExtra?.bgswipe_pending_receive);
    if (!isPending) return;

    // 先清掉标记，防止重入或下次再切回该页时重复触发 MVU / 脚本
    if (infoExtra && 'bgswipe_pending_receive' in infoExtra) delete infoExtra.bgswipe_pending_receive;
    if (msgExtra && 'bgswipe_pending_receive' in msgExtra) delete msgExtra.bgswipe_pending_receive;

    const prevMes = msg.mes;
    const et = c.eventTypes;
    const curChatId = chatIdNow();
    try {
        // 补发原生新滑动的 MESSAGE_RECEIVED，让 MVU（<StatusPlaceHolderImpl/> / <UpdateVariable>）、
        // JS-Slash-Runner、st-chatu8 等后处理脚本完整作用于这一页
        if (et?.MESSAGE_RECEIVED && c.eventSource?.emit) {
            await c.eventSource.emit(et.MESSAGE_RECEIVED, mesId, 'swipe');
        }
        // 同步脚本修改后的正文回 swipes 并刷新该楼层渲染
        if (Array.isArray(msg.swipes) && swipeId < msg.swipes.length && msg.mes !== prevMes) {
            msg.swipes[swipeId] = msg.mes;
        }
        if (typeof ST.updateMessageBlock === 'function') {
            ST.updateMessageBlock(mesId, msg);
        }
        if (et?.CHARACTER_MESSAGE_RENDERED && c.eventSource?.emit) {
            await c.eventSource.emit(et.CHARACTER_MESSAGE_RENDERED, mesId);
        }
        await c.saveChat?.();
        // 补发 GENERATION_ENDED：让智绘姬（st-chatu8）打开自动点击生图窗口 / 自动 LLM 生图，
        // 以及触发依赖 GENERATION_ENDED 的后处理与防乱跳护栏。
        // 延后 80ms 确保所有 MESSAGE_SWIPED 监听（如 st-chatu8 的 deactivateAutoClickWindow）均已执行完毕。
        if (et?.GENERATION_ENDED && c.eventSource?.emit) {
            setTimeout(() => {
                try {
                    const nowCtx = ctx();
                    if (chatIdNow() !== curChatId) return;
                    if (nowCtx.chat?.[mesId] !== msg || msg.swipe_id !== swipeId) return;
                    if (isMainBusy()) return;
                    nowCtx.eventSource?.emit?.(et.GENERATION_ENDED, nowCtx.chat.length);
                } catch (e) {
                    console.warn(LOG, 'delayed GENERATION_ENDED emit failed:', e);
                }
            }, 80);
        }
    } catch (e) {
        console.warn(LOG, 'hydratePendingSwipeIfNeeded failed:', e);
    }
}

async function jumpTo(done) {
    if (!done) return;
    const c = ctx();
    if (chatIdNow() !== done.chatId || c.chat[done.mesId] !== done.message) return toast('warning', '消息已变化，无法跳转。');
    if (done.mesId !== c.chat.length - 1) return toast('warning', '这条消息已不是最后一条，酒馆不允许切换它的滑动。');
    if (isMainBusy()) return toast('warning', '酒馆正在生成，稍后再切换。');
    await c.swipe.to(null, 'right', { message: done.message, forceSwipeId: done.swipeId });
    await hydratePendingSwipeIfNeeded(done.mesId);
    state.done = null;
    render();
}

// ---------- 样式与 UI ----------

function syncStyle() {
    const existing = document.getElementById(STYLE_ID);
    if (isEnabled()) {
        if (!existing) {
            const style = document.createElement('style');
            style.id = STYLE_ID;
            style.textContent = BGSWIPE_CSS;
            document.head.append(style);
        }
    } else if (existing) {
        existing.remove();
    }
}

function getJQ() {
    return globalThis.jQuery || globalThis.$;
}

function render() {
    const $ = getJQ();
    if (typeof $ !== 'function') return;
    $('#chat .bgswipe-chip').remove();
    $('#chat .bgswipe_btn').removeClass('bgswipe-busy');
    if (!isEnabled()) return;
    const c = ctx();
    const job = state.job;
    if (job && chatIdNow() === job.chatId && c.chat?.[job.mesId] === job.message) {
        const mes = $(`#chat .mes[mesid="${job.mesId}"]`);
        mes.find('.bgswipe_btn').addClass('bgswipe-busy');
        const chip = $(`<div class="bgswipe-chip bgswipe-running"><i class="fa-solid fa-spinner fa-spin"></i><span>后台生成新滑动中…</span><span class="bgswipe-act bgswipe-cancel" title="取消" role="button" tabindex="0"><i class="fa-solid fa-xmark"></i></span></div>`);
        mes.find('.mes_block').first().append(chip);
        return;
    }
    const d = state.done;
    if (d && chatIdNow() === d.chatId && c.chat?.[d.mesId] === d.message && d.message.swipe_id !== d.swipeId) {
        const mes = $(`#chat .mes[mesid="${d.mesId}"]`);
        const chip = $(`<div class="bgswipe-chip bgswipe-done"><i class="fa-solid fa-check"></i><span>新滑动 ${d.swipeId + 1}/${d.message.swipes?.length ?? '?'} 已生成</span><span class="bgswipe-act bgswipe-jump" role="button" tabindex="0">查看</span><span class="bgswipe-act bgswipe-dismiss" title="关闭" role="button" tabindex="0"><i class="fa-solid fa-xmark"></i></span></div>`);
        mes.find('.mes_block').first().append(chip);
    } else if (d && (chatIdNow() !== d.chatId || c.chat?.[d.mesId] !== d.message || d.message.swipe_id === d.swipeId)) {
        state.done = null;
    }
}

function placeButtonBeforeEllipsis($container) {
    // 清理旧版本留在 .extraMesButtons 里的按钮，避免重复
    $container.find('.extraMesButtons .bgswipe_btn').remove();
    const $buttons = $container.find('.mes_buttons').first();
    if (!$buttons.length) return;
    if ($buttons.children('.bgswipe_btn').length) return;
    const $hint = $buttons.children('.extraMesButtonsHint').first();
    if ($hint.length) {
        $hint.before(BTN_HTML);
    } else {
        $buttons.prepend(BTN_HTML);
    }
}

function syncButtons() {
    const $ = getJQ();
    if (typeof $ !== 'function') return;
    if (!isEnabled()) {
        $('#message_template .bgswipe_btn').remove();
        $('#chat .mes .bgswipe_btn').remove();
        return;
    }
    const $tpl = $('#message_template');
    if ($tpl.length) placeButtonBeforeEllipsis($tpl);
    $('#chat .mes').each(function () {
        placeButtonBeforeEllipsis($(this));
    });
}

function bindUi() {
    if (state.uiBound) return true;
    const $ = getJQ();
    if (typeof $ !== 'function') return false;
    state.uiBound = true;
    $(document).on('click.yusoraBgSwipe', '#chat .bgswipe_btn', function (e) {
        if (!isEnabled()) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        const mesId = Number($(this).closest('.mes').attr('mesid'));
        if (Number.isFinite(mesId)) onTrigger(mesId);
    });
    $(document).on('click.yusoraBgSwipe', '#chat .bgswipe-cancel', (e) => {
        e.stopPropagation();
        e.stopImmediatePropagation();
        cancelAll();
    });
    $(document).on('click.yusoraBgSwipe', '#chat .bgswipe-jump', (e) => {
        e.stopPropagation();
        e.stopImmediatePropagation();
        jumpTo(state.done);
    });
    $(document).on('click.yusoraBgSwipe', '#chat .bgswipe-dismiss', (e) => {
        e.stopPropagation();
        e.stopImmediatePropagation();
        state.done = null;
        render();
    });
    return true;
}

function bindEvents() {
    if (state.eventsBound) return true;
    const { eventSource, eventTypes: et } = ctx();
    if (!eventSource?.on || !et) return false;
    state.eventsBound = true;
    eventSource.on(et.GENERATE_AFTER_DATA, onAfterData);
    eventSource.on(et.CHAT_CHANGED, () => {
        if (state.job && chatIdNow() !== state.job.chatId) {
            state.job.controller.abort(new DOMException('Chat changed', 'AbortError'));
        }
        state.done = null;
        setTimeout(() => { syncButtons(); render(); }, 0);
    });
    eventSource.on(et.MESSAGE_DELETED, () => {
        if (state.job && !isJobTargetValid(state.job)) {
            state.job.controller.abort(new DOMException('Message deleted', 'AbortError'));
        }
        setTimeout(render, 0);
    });
    const onNewMessage = () => {
        const j = state.job;
        if (j && (chatIdNow() !== j.chatId || ctx().chat?.[ctx().chat.length - 1] !== j.message)) {
            j.controller.abort(new DOMException('Superseded', 'AbortError'));
        }
    };
    for (const ev of [et.MESSAGE_SENT, et.MESSAGE_RECEIVED]) {
        if (ev) eventSource.on(ev, onNewMessage);
    }
    const rerender = () => setTimeout(() => { syncButtons(); render(); }, 0);
    if (et.MESSAGE_SWIPED) {
        eventSource.on(et.MESSAGE_SWIPED, (mesId) => {
            if (typeof mesId === 'number' && Number.isFinite(mesId)) {
                setTimeout(() => { hydratePendingSwipeIfNeeded(mesId); }, 0);
            }
            rerender();
        });
    }
    for (const ev of [et.APP_READY, et.CHARACTER_MESSAGE_RENDERED, et.USER_MESSAGE_RENDERED, et.MORE_MESSAGES_LOADED, et.MESSAGE_UPDATED, et.MESSAGE_EDITED]) {
        if (ev) eventSource.on(ev, rerender);
    }
    return true;
}

function bootstrap(attempt = 0) {
    const uiOk = bindUi();
    const evOk = bindEvents();
    syncStyle();
    syncButtons();
    render();
    if ((!uiOk || !evOk) && attempt < 40) {
        setTimeout(() => bootstrap(attempt + 1), 250);
    }
}

export function refreshBgSwipe() {
    state.enabled = Boolean(isEnabledFn());
    if (!state.enabled) {
        if (state.job) {
            state.job.controller.abort(new DOMException('Disabled', 'AbortError'));
        }
        state.done = null;
    }
    syncStyle();
    syncButtons();
    render();
}

export function getBgSwipeState() {
    return {
        installed: state.installed,
        enabled: isEnabled(),
        running: Boolean(state.job),
        done: state.done ? { mesId: state.done.mesId, swipeId: state.done.swipeId } : null,
        trigger: onTrigger,
        cancel: cancelAll,
        jump: () => jumpTo(state.done),
    };
}

export function installBgSwipe(options = {}) {
    if (typeof options.isEnabled === 'function') {
        isEnabledFn = options.isEnabled;
    }
    state.enabled = Boolean(isEnabledFn());
    if (!state.installed) {
        state.installed = true;
        globalThis.ttBgSwipe = {
            state,
            trigger: onTrigger,
            cancel: cancelAll,
            jump: () => jumpTo(state.done),
            version: '0.1.1-merged',
        };
        bootstrap();
    } else {
        refreshBgSwipe();
    }
}
