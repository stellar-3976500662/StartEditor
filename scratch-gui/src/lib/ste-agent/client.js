/*
   LLM 客户端
   ---------------------------------------------------------------------------
   两种线协议：OpenAI 的 /chat/completions 与 Anthropic 的 /messages。
   这里只负责把「中立的对话记录」翻译成各自的请求体、再把回复翻译回中立格式，
   不掺任何编辑器逻辑——引擎那边不需要知道用户用的是哪家模型。
*/

const TIMEOUT_MS = 90000;

const joinUrl = (base, path) => {
    const trimmed = String(base || '').replace(/\/+$/, '');
    if (!trimmed) throw new Error('还没有填写接口地址。');
    // 用户可能把完整路径也贴进来，别拼成 /v1/chat/completions/chat/completions
    if (trimmed.endsWith(path)) return trimmed;
    return `${trimmed}${path}`;
};

const friendlyNetworkError = err => {
    const message = String(err && err.message ? err.message : err);
    if (/failed to fetch|networkerror|load failed/i.test(message)) {
        return new Error(
            '连不上接口。常见原因：① 地址填错；② 浏览器/单文件版被 CORS 拦（很多厂商不允许网页直连）；' +
            '③ 断网或代理没生效。换桌面版或换支持浏览器直连的服务再试。'
        );
    }
    if (/abort/i.test(message)) return new Error('请求超时（90 秒）。模型可能太慢，或网络卡住了。');
    return err;
};

const request = async (url, options) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
        const response = await fetch(url, Object.assign({}, options, {signal: controller.signal}));
        const text = await response.text();
        let data = null;
        try {
            data = text ? JSON.parse(text) : null;
        } catch (err) {
            data = {raw: text};
        }
        if (!response.ok) {
            const detail = (data && data.error && (data.error.message || data.error.type)) ||
                (data && data.message) || text || response.statusText;
            const hint = response.status === 401 ? '（密钥无效或没有权限）' :
                response.status === 404 ? '（地址不对，注意要不要带 /v1）' :
                    response.status === 429 ? '（限流或余额不足）' : '';
            throw new Error(`接口返回 ${response.status}${hint}：${String(detail).slice(0, 300)}`);
        }
        return data;
    } catch (err) {
        throw friendlyNetworkError(err);
    } finally {
        clearTimeout(timer);
    }
};

/* ---------- OpenAI 兼容 ---------- */

const toOpenAiMessages = (system, history) => {
    const messages = [{role: 'system', content: system}];
    history.forEach(item => {
        if (item.role === 'user') {
            messages.push({role: 'user', content: item.text});
        } else if (item.role === 'assistant') {
            const message = {role: 'assistant', content: item.text || ''};
            if (item.toolCalls && item.toolCalls.length) {
                message.tool_calls = item.toolCalls.map(call => ({
                    id: call.id,
                    type: 'function',
                    function: {name: call.name, arguments: JSON.stringify(call.args || {})}
                }));
            }
            messages.push(message);
        } else if (item.role === 'tool') {
            item.results.forEach(result => {
                messages.push({
                    role: 'tool',
                    tool_call_id: result.id,
                    content: JSON.stringify(result.result)
                });
            });
        }
    });
    return messages;
};

const callOpenAi = async (config, system, history, tools) => {
    const data = await request(joinUrl(config.baseUrl, '/chat/completions'), {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${config.apiKey}`
        },
        body: JSON.stringify({
            model: config.model,
            messages: toOpenAiMessages(system, history),
            tools,
            tool_choice: 'auto',
            temperature: typeof config.temperature === 'number' ? config.temperature : 0.3
        })
    });
    const choice = data && data.choices && data.choices[0];
    if (!choice) throw new Error('接口没有返回 choices，可能不是兼容 OpenAI 的服务。');
    const message = choice.message || {};
    const toolCalls = (message.tool_calls || []).map(call => ({
        id: call.id || `call_${Math.random().toString(36).slice(2)}`,
        name: call.function ? call.function.name : '',
        args: (() => {
            try {
                return JSON.parse((call.function && call.function.arguments) || '{}');
            } catch (err) {
                return {};
            }
        })()
    }));
    return {text: message.content || '', toolCalls};
};

/* ---------- Anthropic ---------- */

const toAnthropicMessages = history => history.map(item => {
    if (item.role === 'user') {
        return {role: 'user', content: [{type: 'text', text: item.text}]};
    }
    if (item.role === 'assistant') {
        const content = [];
        if (item.text) content.push({type: 'text', text: item.text});
        (item.toolCalls || []).forEach(call => {
            content.push({type: 'tool_use', id: call.id, name: call.name, input: call.args || {}});
        });
        return {role: 'assistant', content};
    }
    return {
        role: 'user',
        content: item.results.map(result => ({
            type: 'tool_result',
            tool_use_id: result.id,
            content: JSON.stringify(result.result)
        }))
    };
});

const callAnthropic = async (config, system, history, tools) => {
    const data = await request(joinUrl(config.baseUrl, '/messages'), {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': config.apiKey,
            'anthropic-version': '2023-06-01',
            // 浏览器直连必须显式声明，否则会被 CORS 预检挡掉
            'anthropic-dangerous-direct-browser-access': 'true'
        },
        body: JSON.stringify({
            model: config.model,
            max_tokens: 2048,
            system,
            messages: toAnthropicMessages(history),
            tools
        })
    });
    const blocks = (data && data.content) || [];
    const text = blocks.filter(block => block.type === 'text').map(block => block.text).join('\n');
    const toolCalls = blocks.filter(block => block.type === 'tool_use').map(block => ({
        id: block.id,
        name: block.name,
        args: block.input || {}
    }));
    return {text, toolCalls};
};

/**
 * @param {object} config 见 config.js
 * @param {string} system 系统提示
 * @param {Array} history 中立对话记录
 * @param {Array} tools 已转换的工具定义
 * @returns {Promise<{text:string, toolCalls:Array}>}
 */
const chat = (config, system, history, tools) => {
    if (!config || !config.apiKey) throw new Error('还没有配置 API Key。');
    if (config.api === 'anthropic') return callAnthropic(config, system, history, tools);
    return callOpenAi(config, system, history, tools);
};

export {chat};
