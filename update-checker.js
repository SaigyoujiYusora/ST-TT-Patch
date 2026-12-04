// GitHub 更新检查模块 (ST-TT-Patch)
//
// 仅发起只读 GET 请求拉取 GitHub 仓库 main 分支的 manifest.json 对比版本号：
// - 不携带 Cookie/凭据 (credentials: 'omit')
// - 不执行任何远端代码，仅用 textContent 展示版本对比结果与仓库链接
// - 自动检查默认每 12 小时最多触发一次，避免频繁请求

const LOG = '[ST-TT-Patch][UpdateChecker]';
export const CURRENT_VERSION = '0.2.10';
export const REPO_OWNER = 'SaigyoujiYusora';
export const REPO_NAME = 'ST-TT-Patch';
export const REPO_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
const RAW_MANIFEST_URL = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/main/manifest.json`;
const STORAGE_KEY = 'st_tt_patch_last_update_check_v1';
const AUTO_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 8000;

const state = {
    checking: false,
    lastCheckedAt: 0,
    latestVersion: null,
    hasUpdate: false,
    lastError: null,
};

function parseVersion(ver) {
    const clean = String(ver || '').trim().replace(/^v/i, '');
    if (!/^\d+(\.\d+){0,3}$/.test(clean)) return null;
    return clean.split('.').map((n) => Number.parseInt(n, 10) || 0);
}

export function compareVersions(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    if (!pa || !pb) return 0;
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const va = pa[i] || 0;
        const vb = pb[i] || 0;
        if (va > vb) return 1;
        if (va < vb) return -1;
    }
    return 0;
}

function readLocalVersion() {
    return CURRENT_VERSION;
}

export async function checkForUpdates({ silent = false } = {}) {
    if (state.checking) {
        return { ...state, currentVersion: readLocalVersion(), repoUrl: REPO_URL };
    }
    state.checking = true;
    state.lastError = null;

    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS) : null;

    try {
        const res = await fetch(`${RAW_MANIFEST_URL}?t=${Date.now()}`, {
            method: 'GET',
            cache: 'no-store',
            credentials: 'omit',
            signal: ctrl?.signal,
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
        const data = await res.json();
        const remoteVer = typeof data?.version === 'string' ? data.version.trim() : '';
        if (!parseVersion(remoteVer)) {
            throw new Error('远端版本号格式无效');
        }

        const localVer = readLocalVersion();
        const hasUpdate = compareVersions(remoteVer, localVer) > 0;
        state.latestVersion = remoteVer;
        state.hasUpdate = hasUpdate;
        state.lastCheckedAt = Date.now();
        try {
            localStorage.setItem(STORAGE_KEY, String(state.lastCheckedAt));
        } catch { /* ignore */ }

        if (hasUpdate && globalThis.toastr?.info) {
            globalThis.toastr.info(
                `发现新版本 v${remoteVer}（当前 v${localVer}），可在扩展管理中更新或前往 GitHub 查看。`,
                'magical pc的酒馆补丁',
                { timeOut: 6000 },
            );
        } else if (!silent && !hasUpdate && globalThis.toastr?.success) {
            globalThis.toastr.success(`当前已是最新版 v${localVer}`, 'magical pc的酒馆补丁', { timeOut: 3000 });
        }

        return {
            ok: true,
            currentVersion: localVer,
            latestVersion: remoteVer,
            hasUpdate,
            repoUrl: REPO_URL,
            checkedAt: state.lastCheckedAt,
        };
    } catch (err) {
        const msg = err?.name === 'AbortError' ? '请求超时（请检查网络/代理）' : (err?.message || '检查失败');
        state.lastError = msg;
        console.warn(LOG, 'check failed:', msg);
        if (!silent && globalThis.toastr?.warning) {
            globalThis.toastr.warning(`检查更新失败：${msg}`, 'magical pc的酒馆补丁', { timeOut: 4000 });
        }
        return {
            ok: false,
            currentVersion: readLocalVersion(),
            latestVersion: state.latestVersion,
            hasUpdate: false,
            error: msg,
            repoUrl: REPO_URL,
        };
    } finally {
        if (timer) clearTimeout(timer);
        state.checking = false;
    }
}

export function scheduleAutoUpdateCheck({ isEnabled } = {}) {
    if (typeof isEnabled === 'function' && !isEnabled()) return;
    try {
        const last = Number(localStorage.getItem(STORAGE_KEY) || 0);
        if (Number.isFinite(last) && last > 0 && (Date.now() - last) < AUTO_CHECK_INTERVAL_MS) {
            return;
        }
    } catch { /* ignore */ }

    setTimeout(() => {
        if (typeof isEnabled === 'function' && !isEnabled()) return;
        checkForUpdates({ silent: true });
    }, 5000);
}

export function getUpdateCheckerState() {
    return {
        currentVersion: readLocalVersion(),
        latestVersion: state.latestVersion,
        hasUpdate: state.hasUpdate,
        checking: state.checking,
        lastCheckedAt: state.lastCheckedAt,
        lastError: state.lastError,
        repoUrl: REPO_URL,
    };
}
