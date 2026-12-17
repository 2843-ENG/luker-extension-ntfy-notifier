import { getRequestHeaders } from '../../../../script.js';

const PLUGIN_ID = 'ntfy-notifier';
const API_BASE = `/api/plugins/${PLUGIN_ID}`;
// Derive the folder from this module's own URL so settings.html is found even
// when installed from a GitHub URL (folder name = repository name).
const EXTENSION_PATH = new URL('.', import.meta.url).pathname.replace(/\/+$/, '');
const LOG_PREFIX = `[${PLUGIN_ID}]`;

let serverConfig = null;
let pluginAvailable = true;
let statusTimer = null;

// ---------------------------------------------------------------------------
// Settings UI (talks to the ntfy-notifier server plugin)
// Notifications are sent by the server plugin itself from generation events,
// so they still arrive when this page is offline or in the background.
// ---------------------------------------------------------------------------

function setStatus(text, kind = '') {
    const el = $('#ntfy_notifier_status');
    if (!el.length) return;
    el.text(` ${text || ''}`.trimStart());
    el.removeClass('ntfy-notifier-status--ok ntfy-notifier-status--error');
    if (kind === 'ok') el.addClass('ntfy-notifier-status--ok');
    if (kind === 'error') el.addClass('ntfy-notifier-status--error');
    if (statusTimer) {
        clearTimeout(statusTimer);
        statusTimer = null;
    }
    if (text && kind !== 'error') {
        statusTimer = setTimeout(() => {
            el.text('');
            el.removeClass('ntfy-notifier-status--ok ntfy-notifier-status--error');
        }, 4000);
    }
}

async function apiFetch(pathname, options = {}) {
    const response = await fetch(`${API_BASE}${pathname}`, {
        cache: 'no-cache',
        ...options,
        headers: {
            ...getRequestHeaders(),
            ...(options.headers || {}),
        },
    });
    const contentType = response.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await response.json().catch(() => null) : null;
    if (!response.ok) {
        const error = new Error(data?.error || `HTTP ${response.status}`);
        error.status = response.status;
        throw error;
    }
    if (!data) {
        throw new Error('服务端返回了非 JSON 响应');
    }
    return data;
}

function setUnavailable(unavailable, detail = '') {
    pluginAvailable = !unavailable;
    const banner = $('#ntfy_notifier_unavailable');
    if (!banner.length) return;
    if (unavailable) {
        banner.text(detail || '未检测到服务端插件 ntfy-notifier。请确认 config.yaml 中 enableServerPlugins: true 并重启 Luker。');
        banner.show();
        $('#ntfy_notifier_form').css('opacity', '0.55').find('input, select, button').prop('disabled', true);
    } else {
        banner.hide();
        $('#ntfy_notifier_form').css('opacity', '').find('input, select, button').prop('disabled', false);
    }
}

function updateTokenUi() {
    const hasToken = Boolean(serverConfig?.hasToken);
    $('#ntfy_notifier_token')
        .val('')
        .attr('placeholder', hasToken ? '已保存令牌，留空保持不变' : '可选，留空表示不设置');
    $('#ntfy_notifier_clear_token').toggle(hasToken);
}

function applyConfigToForm() {
    const cfg = serverConfig || {};
    $('#ntfy_notifier_enabled').prop('checked', cfg.enabled !== false);
    $('#ntfy_notifier_server_url').val(cfg.serverUrl || '');
    $('#ntfy_notifier_topic').val(cfg.topic || '');
    $('#ntfy_notifier_title').val(cfg.title ?? 'Luker');
    $('#ntfy_notifier_priority').val(String(cfg.priority ?? 3));
    $('#ntfy_notifier_notify_success').prop('checked', cfg.notifyOnSuccess !== false);
    $('#ntfy_notifier_notify_failure').prop('checked', cfg.notifyOnFailure !== false);
    $('#ntfy_notifier_success_message').val(cfg.successMessage || '成功收到消息！');
    $('#ntfy_notifier_failure_message').val(cfg.failureMessage || '失败了');
    $('#ntfy_notifier_failure_delay').val(String(cfg.failureDelayMs ?? 5000));
    updateTokenUi();
}

function collectPatch() {
    const patch = {
        enabled: $('#ntfy_notifier_enabled').prop('checked'),
        serverUrl: String($('#ntfy_notifier_server_url').val() || '').trim(),
        topic: String($('#ntfy_notifier_topic').val() || '').trim(),
        title: String($('#ntfy_notifier_title').val() || '').trim(),
        priority: Number($('#ntfy_notifier_priority').val() || 3),
        notifyOnSuccess: $('#ntfy_notifier_notify_success').prop('checked'),
        notifyOnFailure: $('#ntfy_notifier_notify_failure').prop('checked'),
        successMessage: String($('#ntfy_notifier_success_message').val() || '').trim(),
        failureMessage: String($('#ntfy_notifier_failure_message').val() || '').trim(),
        failureDelayMs: Number($('#ntfy_notifier_failure_delay').val() || 5000),
    };
    const token = String($('#ntfy_notifier_token').val() || '').trim();
    if (token) {
        patch.token = token;
    }
    return patch;
}

async function loadConfig() {
    try {
        const data = await apiFetch('/config');
        serverConfig = data.config;
        setUnavailable(false);
        applyConfigToForm();
    } catch (error) {
        console.warn(`${LOG_PREFIX} Failed to load config:`, error);
        serverConfig = null;
        if (error?.status === 404 || !error?.status) {
            setUnavailable(true);
        } else {
            setUnavailable(true, `加载服务端插件配置失败：${error.message || error}`);
        }
    }
}

async function saveConfig({ showSavedStatus = true } = {}) {
    if (!pluginAvailable) return false;
    try {
        const patch = collectPatch();
        const data = await apiFetch('/config', {
            method: 'POST',
            body: JSON.stringify(patch),
        });
        serverConfig = data.config;
        if (patch.token) {
            $('#ntfy_notifier_token').val('');
        }
        updateTokenUi();
        if (showSavedStatus) setStatus('已保存', 'ok');
        return true;
    } catch (error) {
        setStatus(`保存失败：${error.message || error}`, 'error');
        return false;
    }
}

async function testNotification() {
    if (!pluginAvailable) return;
    const saved = await saveConfig({ showSavedStatus: false });
    if (!saved) return;
    setStatus('正在发送测试通知…');
    try {
        await apiFetch('/test', { method: 'POST', body: JSON.stringify({}) });
        setStatus('测试通知已发送，请检查 ntfy 客户端', 'ok');
    } catch (error) {
        setStatus(`测试失败：${error.message || error}`, 'error');
    }
}

async function clearToken() {
    if (!pluginAvailable) return;
    try {
        const data = await apiFetch('/config', {
            method: 'POST',
            body: JSON.stringify({ token: '' }),
        });
        serverConfig = data.config;
        updateTokenUi();
        setStatus('访问令牌已清除', 'ok');
    } catch (error) {
        setStatus(`清除令牌失败：${error.message || error}`, 'error');
    }
}

function bindSettingsUi() {
    const autoSave = () => {
        void saveConfig({ showSavedStatus: true });
    };
    $('#ntfy_notifier_enabled, #ntfy_notifier_notify_success, #ntfy_notifier_notify_failure, #ntfy_notifier_priority')
        .on('change', autoSave);
    $('#ntfy_notifier_server_url, #ntfy_notifier_topic, #ntfy_notifier_title, #ntfy_notifier_success_message, #ntfy_notifier_failure_message, #ntfy_notifier_failure_delay')
        .on('change', autoSave);
    $('#ntfy_notifier_token').on('change', function () {
        if (String($(this).val() || '').trim()) autoSave();
    });
    $('#ntfy_notifier_save').on('click', () => {
        void saveConfig({ showSavedStatus: true });
    });
    $('#ntfy_notifier_test').on('click', () => {
        void testNotification();
    });
    $('#ntfy_notifier_clear_token').on('click', () => {
        void clearToken();
    });
}

jQuery(async () => {
    try {
        const html = await $.get(`${EXTENSION_PATH}/settings.html`);
        $('#extensions_settings').append(html);
    } catch (error) {
        console.error(`${LOG_PREFIX} Failed to mount settings UI:`, error);
        return;
    }
    bindSettingsUi();
    await loadConfig();
});
