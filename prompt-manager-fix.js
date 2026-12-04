// 预设条目列表刷新修复(柏宝箱「预设分组」+ TauriTavern 2026-10-25 之后的 Canary)
//
// 背景:TT 提交 38d876ab「perf(prompt-manager): update the prompt list in place」把
// PromptManager.renderPromptManager() 改成原地更新,用 `this.listElement.parentElement`
// 当作 `.range-block`,再找它的直接子元素 `.completion_prompt_manager_header`。
// 柏宝箱开「预设分组」时会把 #completion_prompt_manager_list 包进
// `div.bai-bai-preset-vue-list-host`,parentElement 变成这个 host,header 找不到,
// `headerDiv.replaceChildren` 抛 TypeError,整次渲染在刷新条目列表前中断。
// 结果:导入/切换预设后参数已经变了,但预设条目列表一直是旧的,只有重载前端才对。
//
// 修法:包一层 promptManager.renderPromptManager。先跑 TT 原版;只有在「列表被别的
// 扩展包了一层」且原版抛错时,才自己按原版逻辑刷新 header/footer 并正常返回,
// 让后面的 makeDraggable + renderPromptManagerListItems(含柏宝箱的 Vue 列表)继续跑。
// TT 以后修好(原版不再抛错)这段就自动不生效。不改 TT / 柏宝箱文件。

import { promptManager } from '../../../openai.js';
import { renderTemplateAsync } from '../../../templates.js';
import { escapeHtml } from '../../../utils.js';
import { DOMPurify } from '../../../../lib.js';

const LOG = '[ST-TT-Patch][PM]';
const WRAP_FLAG = '__yusoraPromptManagerHostFix';
const markup = new WeakMap();

let enabledGetter = () => true;
let fallbackCount = 0;

function parseFragment(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    return template.content;
}

function partSelector(prefix, part) {
    return `:scope > .${prefix}prompt_manager_${part}`;
}

/** 列表的父元素不是带 header 的 range-block(被柏宝箱等扩展包了一层)时返回真正的 range-block。 */
function getWrappedRangeBlock(pm) {
    const prefix = pm?.configuration?.prefix ?? '';
    const list = pm?.listElement;
    const parent = list?.parentElement;
    if (!parent) return null;
    if (parent.querySelector(partSelector(prefix, 'header'))) return null;
    const rangeBlock = list.closest('.range-block') ?? pm.containerElement?.querySelector?.('.range-block');
    if (!rangeBlock || rangeBlock === parent) return null;
    if (!rangeBlock.querySelector(partSelector(prefix, 'header'))) return null;
    return rangeBlock;
}

async function renderHeaderAndFooter(pm, rangeBlock) {
    const prefix = pm.configuration.prefix;
    const host = pm.listElement?.parentElement;

    // 原版在抛错前可能把错误条插进了 host,清掉。
    if (host && host !== rangeBlock) {
        host.querySelectorAll(partSelector(prefix, 'error')).forEach(el => el.remove());
    }

    const sanitize = DOMPurify?.sanitize ? (html => DOMPurify.sanitize(html)) : escapeHtml;
    const errorDiv = pm.error ? `
                <div class="${prefix}prompt_manager_error">
                    <span class="fa-solid tooltip fa-triangle-exclamation text_danger"></span> ${sanitize(pm.error)}
                </div>
        ` : '';
    const headerHtml = await renderTemplateAsync('promptManagerHeader', {
        error: pm.error,
        errorDiv,
        prefix,
        totalActiveTokens: pm.tokenUsage,
    });

    const headerDiv = rangeBlock.querySelector(partSelector(prefix, 'header'));
    if (headerDiv && markup.get(headerDiv) !== headerHtml) {
        const templateBlock = parseFragment(headerHtml).querySelector('.range-block');
        const templateHeader = templateBlock?.querySelector(partSelector(prefix, 'header'));
        const currentErrorDiv = rangeBlock.querySelector(partSelector(prefix, 'error'));
        const templateErrorDiv = templateBlock?.querySelector(partSelector(prefix, 'error'));
        if (currentErrorDiv && templateErrorDiv) currentErrorDiv.replaceChildren(...templateErrorDiv.childNodes);
        else if (templateErrorDiv) rangeBlock.prepend(templateErrorDiv);
        else currentErrorDiv?.remove();
        if (templateHeader) headerDiv.replaceChildren(...templateHeader.childNodes);
        markup.set(headerDiv, headerHtml);
    }

    let prompts = [];
    let footerHtml = '';
    if (pm.activeCharacter !== null && pm.activeCharacter !== undefined) {
        prompts = [...(pm.serviceSettings?.prompts ?? [])]
            .filter(prompt => prompt && !prompt.system_prompt)
            .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
        const promptsHtml = prompts.reduce((acc, prompt) => acc + `<option value="${prompt.identifier}">${escapeHtml(prompt.name)}</option>`, '');
        footerHtml = await renderTemplateAsync('promptManagerFooter', { promptsHtml, prefix });
    }

    let footerDiv = rangeBlock.querySelector(partSelector(prefix, 'footer'));
    if (!footerHtml) {
        footerDiv?.remove();
        return;
    }
    if (footerDiv && markup.get(footerDiv) === footerHtml) return;

    let selectedPromptIndex = footerDiv?.querySelector('select')?.selectedIndex ?? 0;
    const templateFooterDiv = parseFragment(footerHtml).firstElementChild;
    if (!templateFooterDiv) return;
    if (footerDiv) {
        footerDiv.replaceChildren(...templateFooterDiv.childNodes);
    } else {
        footerDiv = templateFooterDiv;
        (host && host !== rangeBlock ? host : pm.listElement).before(footerDiv);
    }
    markup.set(footerDiv, footerHtml);

    if (selectedPromptIndex > 0) selectedPromptIndex = Math.min(selectedPromptIndex, prompts.length - 1);
    if (selectedPromptIndex === -1 && prompts.length) selectedPromptIndex = 0;

    footerDiv.querySelector('#prompt-manager-reset-character')?.addEventListener('click', pm.handleCharacterReset);
    footerDiv.querySelector('.menu_button:nth-child(2)')?.addEventListener('click', pm.handleAppendPrompt);
    footerDiv.querySelector('.caution')?.addEventListener('click', pm.handleDeletePrompt);
    footerDiv.querySelector('.menu_button:last-child')?.addEventListener('click', pm.handleNewPrompt);
    const select = footerDiv.querySelector('select');
    if (select) select.selectedIndex = selectedPromptIndex;
    footerDiv.querySelector('#prompt-manager-import')?.addEventListener('click', pm.handleImport);
    footerDiv.querySelector('#prompt-manager-export')?.addEventListener('click', pm.handleFullExport);
}

function wrap(pm) {
    if (!pm || pm[WRAP_FLAG] || typeof pm.renderPromptManager !== 'function') return Boolean(pm?.[WRAP_FLAG]);
    const original = pm.renderPromptManager;
    pm.renderPromptManager = async function yusoraRenderPromptManager(...args) {
        if (!enabledGetter()) return original.apply(this, args);
        try {
            return await original.apply(this, args);
        } catch (error) {
            const rangeBlock = getWrappedRangeBlock(this);
            if (!rangeBlock) throw error;
            fallbackCount++;
            if (fallbackCount === 1) {
                console.info(`${LOG} prompt list is wrapped by another extension; TT renderPromptManager failed (${error?.message || error}), using fallback header/footer render`);
            }
            await renderHeaderAndFooter(this, rangeBlock);
        }
    };
    pm[WRAP_FLAG] = { original };
    return true;
}

/**
 * @param {{ isEnabled: () => boolean, eventSource?: any }} options
 */
export function installPromptManagerHostFix({ isEnabled, eventSource } = {}) {
    if (typeof isEnabled === 'function') enabledGetter = isEnabled;
    if (wrap(promptManager)) return;

    // promptManager 在 ST 初始化 chat completion 设置后才创建,晚一点再试。
    const tryWrap = () => wrap(promptManager);
    for (const type of ['app_ready', 'settings_loaded', 'oai_preset_changed_before']) {
        eventSource?.on?.(type, tryWrap);
    }
    let tries = 0;
    const timer = setInterval(() => {
        if (tryWrap() || ++tries > 120) clearInterval(timer);
    }, 500);
}

/** 打开开关后补一次渲染,把卡住的旧列表刷新掉。 */
export function refreshPromptManagerNow() {
    try {
        promptManager?.render?.(false);
    } catch (error) {
        console.debug(`${LOG} refresh failed`, error);
    }
}

export function getPromptManagerHostFixState() {
    return { wrapped: Boolean(promptManager?.[WRAP_FLAG]), fallbackCount, enabled: enabledGetter() };
}
