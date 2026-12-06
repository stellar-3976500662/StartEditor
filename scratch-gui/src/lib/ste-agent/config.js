/*
   Start Agent 配置
   ---------------------------------------------------------------------------
   只存在本机 localStorage，不写进项目文件、不上传。密钥以明文存在浏览器
   localStorage 里，这是本地工具能做到的边界——不要在共用电脑上填。
*/

const STORAGE_KEY = 'ste:agent-config';

const PROVIDERS = [
    {
        id: 'deepseek',
        label: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        api: 'openai',
        hint: '国内直连，支持工具调用，价格低。'
    },
    {
        id: 'zhipu',
        label: '智谱清言 GLM',
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        model: 'glm-4-flash',
        api: 'openai',
        hint: '智谱开放平台，OpenAI 兼容。可用 glm-4-flash（快、便宜）/ glm-4-plus / glm-4.5。'
    },
    {
        id: 'openai',
        label: 'OpenAI 兼容',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        api: 'openai',
        hint: '任何兼容 /chat/completions 的服务都能填在这里。'
    },
    {
        id: 'openrouter',
        label: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4o-mini',
        api: 'openai',
        hint: '一个 key 调多家模型，注意浏览器端限流。'
    },
    {
        id: 'anthropic',
        label: 'Anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-sonnet-4-5',
        api: 'anthropic',
        hint: '原生 messages 接口，支持工具调用。'
    },
    {
        id: 'custom',
        label: '自定义',
        baseUrl: '',
        model: '',
        api: 'openai',
        hint: '自建网关 / 本地 Ollama（http://localhost:11434/v1）等。'
    }
];

const DEFAULT_CONFIG = {
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    api: 'openai',
    apiKey: '',
    temperature: 0.3
};

const listeners = new Set();

const readRaw = () => {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (err) {
        return null;
    }
};

const getAgentConfig = () => {
    const stored = readRaw() || {};
    return Object.assign({}, DEFAULT_CONFIG, stored);
};

const saveAgentConfig = patch => {
    const next = Object.assign({}, getAgentConfig(), patch);
    try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch (err) {
        // 隐私模式下写不进去，至少让本次会话可用
    }
    listeners.forEach(fn => {
        try {
            fn(next);
        } catch (err) { /* 订阅者自己炸了不该影响别人 */ }
    });
    return next;
};

const resetAgentConfig = () => {
    try {
        window.localStorage.removeItem(STORAGE_KEY);
    } catch (err) { /* ignore */ }
    listeners.forEach(fn => fn(Object.assign({}, DEFAULT_CONFIG)));
};

const subscribeAgentConfig = fn => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};

const isConfigured = config => Boolean(
    config && config.apiKey && config.baseUrl && config.model
);

const findProvider = id => PROVIDERS.find(p => p.id === id) || PROVIDERS[PROVIDERS.length - 1];

export {
    PROVIDERS,
    DEFAULT_CONFIG,
    getAgentConfig,
    saveAgentConfig,
    resetAgentConfig,
    subscribeAgentConfig,
    isConfigured,
    findProvider
};
