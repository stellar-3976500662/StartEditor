import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {Bot, Loader, RotateCcw, Send, Settings2, TriangleAlert, X} from 'lucide-react';

import {runAgent} from '../../lib/ste-agent/engine';
import {chat} from '../../lib/ste-agent/client';
import {
    PROVIDERS,
    findProvider,
    getAgentConfig,
    isConfigured,
    resetAgentConfig,
    saveAgentConfig
} from '../../lib/ste-agent/config';

import styles from './ste-agent.css';

/*
   Start Agent
   ---------------------------------------------------------------------------
   右侧抽屉，不抢焦点、不遮住整块舞台。配置只在第一次打开时挡路：没填密钥就
   把配置页推到前面，填完回到对话。
   工具执行过程不隐藏——每一步都留一行，用户能看见它到底改了什么。
*/

const EXAMPLES = [
    '看看这个作品里有什么，然后说说可以怎么改',
    '新建一个叫「小球」的角色，让它移到舞台中央',
    '给角色加一段：点绿旗后说「你好」两秒'
];

const TOOL_LABELS = {
    get_project: '读取作品',
    read_scripts: '读取脚本',
    add_sprite: '新建角色',
    rename_sprite: '重命名角色',
    delete_sprite: '删除角色',
    move_sprite: '移动角色',
    set_sprite_property: '设置属性',
    add_variable: '新建变量',
    add_list: '新建列表',
    add_script: '拼装脚本',
    run_project: '运行控制'
};

const Message = ({message}) => {
    if (message.role === 'user') {
        return (
            <div className={styles.userRow}>
                <div className={styles.userBubble}>{message.text}</div>
            </div>
        );
    }
    if (message.role === 'tool') {
        return (
            <div
                className={`${styles.toolRow} ${message.status === 'error' ? styles.toolError : ''}`}
            >
                <span className={styles.toolDot} />
                <span className={styles.toolName}>{TOOL_LABELS[message.name] || message.name}</span>
                {message.status === 'running' && <Loader className={styles.spin} size={11} />}
                {message.status === 'error' && <TriangleAlert size={11} />}
            </div>
        );
    }
    if (message.role === 'error') {
        return (
            <div className={styles.errorBox}>
                <TriangleAlert size={13} />
                <span>{message.text}</span>
            </div>
        );
    }
    return <div className={styles.assistantText}>{message.text}</div>;
};

Message.propTypes = {
    message: PropTypes.shape({
        name: PropTypes.string,
        role: PropTypes.string.isRequired,
        status: PropTypes.string,
        text: PropTypes.string
    }).isRequired
};

const ConfigPanel = ({onCancel, onSaved}) => {
    const [draft, setDraft] = useState(() => getAgentConfig());
    const [testing, setTesting] = useState(false);
    const [testResult, setTestResult] = useState(null);

    const update = patch => setDraft(prev => Object.assign({}, prev, patch));

    const pickProvider = id => {
        const provider = findProvider(id);
        update({
            provider: provider.id,
            baseUrl: provider.baseUrl,
            model: provider.model,
            api: provider.api
        });
        setTestResult(null);
    };

    const save = () => {
        saveAgentConfig(draft);
        onSaved(draft);
    };

    const test = async () => {
        setTesting(true);
        setTestResult(null);
        try {
            const reply = await chat(
                draft,
                '你是一个连通性测试助手，只回复两个字：收到。',
                [{role: 'user', text: 'ping'}],
                []
            );
            setTestResult({
                ok: true,
                text: `通了：${(reply.text || '（无文本）').slice(0, 40)}`
            });
        } catch (err) {
            setTestResult({ok: false, text: String(err.message || err)});
        } finally {
            setTesting(false);
        }
    };

    const provider = findProvider(draft.provider);

    return (
        <div className={styles.config}>
            <div className={styles.configHead}>
                <span>接口配置</span>
                <button
                    className={styles.iconBtn}
                    title="关闭配置"
                    type="button"
                    onClick={onCancel}
                >
                    <X size={14} />
                </button>
            </div>

            <label className={styles.field}>
                <span>服务商</span>
                <select
                    value={draft.provider}
                    onChange={event => pickProvider(event.target.value)}
                >
                    {PROVIDERS.map(item => (
                        <option
                            key={item.id}
                            value={item.id}
                        >
                            {item.label}
                        </option>
                    ))}
                </select>
                <em>{provider.hint}</em>
            </label>

            <label className={styles.field}>
                <span>接口地址</span>
                <input
                    placeholder="https://api.deepseek.com/v1"
                    spellCheck={false}
                    value={draft.baseUrl}
                    onChange={event => update({baseUrl: event.target.value.trim()})}
                />
            </label>

            <label className={styles.field}>
                <span>模型</span>
                <input
                    placeholder="deepseek-chat"
                    spellCheck={false}
                    value={draft.model}
                    onChange={event => update({model: event.target.value.trim()})}
                />
            </label>

            <label className={styles.field}>
                <span>API Key</span>
                <input
                    placeholder="sk-..."
                    spellCheck={false}
                    type="password"
                    value={draft.apiKey}
                    onChange={event => update({apiKey: event.target.value.trim()})}
                />
            </label>

            {testResult && (
                <p className={`${styles.testResult} ${testResult.ok ? styles.testOk : ''}`}>
                    {testResult.text}
                </p>
            )}

            <div className={styles.configActions}>
                <button
                    className={styles.ghostBtn}
                    disabled={testing}
                    type="button"
                    onClick={test}
                >
                    {testing ? <Loader className={styles.spin} size={12} /> : null}
                    测试连接
                </button>
                <button
                    className={styles.primaryBtn}
                    type="button"
                    onClick={save}
                >
                    保存
                </button>
            </div>

            <p className={styles.configNote}>
                密钥只存在这台电脑的浏览器存储里，不会写进作品文件，也不会上传。
                共用电脑上请别填长期密钥。
            </p>
            <button
                className={styles.linkBtn}
                type="button"
                onClick={() => {
                    resetAgentConfig();
                    setDraft(getAgentConfig());
                    setTestResult(null);
                }}
            >
                <RotateCcw size={11} />
                恢复默认
            </button>
        </div>
    );
};

ConfigPanel.propTypes = {
    onCancel: PropTypes.func.isRequired,
    onSaved: PropTypes.func.isRequired
};

const SteAgent = ({visible, vm, onClose}) => {
    const [messages, setMessages] = useState([]);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState(false);
    const [configOpen, setConfigOpen] = useState(() => !isConfigured(getAgentConfig()));
    const [config, setConfig] = useState(() => getAgentConfig());
    const historyRef = useRef([]);
    const listRef = useRef(null);

    useEffect(() => {
        if (!visible) return;
        setConfig(getAgentConfig());
    }, [visible]);

    useEffect(() => {
        if (!listRef.current) return;
        listRef.current.scrollTop = listRef.current.scrollHeight;
    }, [messages, busy, configOpen]);

    const pushMessage = useCallback(message => {
        setMessages(prev => prev.concat([message]).slice(-120));
    }, []);

    const handleEvent = useCallback(event => {
        if (event.type === 'tool') {
            setMessages(prev => prev.concat([{
                role: 'tool',
                name: event.name,
                status: 'running'
            }]).slice(-120));
        } else if (event.type === 'toolDone') {
            setMessages(prev => {
                const next = prev.slice();
                for (let i = next.length - 1; i >= 0; i--) {
                    if (next[i].role === 'tool' && next[i].status === 'running') {
                        const failed = typeof event.result === 'string' && /"error"/.test(event.result);
                        next[i] = Object.assign({}, next[i], {status: failed ? 'error' : 'done'});
                        break;
                    }
                }
                return next;
            });
        }
    }, []);

    const send = useCallback(async text => {
        const input = String(text || '').trim();
        if (!input || busy) return;
        if (!isConfigured(config)) {
            setConfigOpen(true);
            pushMessage({role: 'error', text: '先填接口地址、模型和 API Key，再开始。'});
            return;
        }
        pushMessage({role: 'user', text: input});
        setDraft('');
        setBusy(true);
        try {
            const result = await runAgent({
                vm,
                config,
                history: historyRef.current,
                input,
                onEvent: handleEvent
            });
            historyRef.current = result.history;
            if (result.text) pushMessage({role: 'assistant', text: result.text});
        } catch (err) {
            pushMessage({role: 'error', text: String((err && err.message) || err)});
        } finally {
            setBusy(false);
        }
    }, [busy, config, handleEvent, pushMessage, vm]);

    const onKeyDown = event => {
        // 中文输入法选词时的回车不能当发送
        if (event.key !== 'Enter' || event.shiftKey) return;
        if (event.nativeEvent && (event.nativeEvent.isComposing || event.keyCode === 229)) return;
        event.preventDefault();
        send(draft);
    };

    if (!visible) return null;

    return (
        <aside
            aria-label="Start Agent"
            className={styles.panel}
        >
            <header className={styles.header}>
                <Bot
                    className={styles.headerIcon}
                    size={15}
                />
                <span className={styles.title}>Start Agent</span>
                <span className={styles.badge}>BETA</span>
                <div className={styles.headerActions}>
                    <button
                        className={styles.iconBtn}
                        title="接口配置"
                        type="button"
                        onClick={() => setConfigOpen(open => !open)}
                    >
                        <Settings2 size={14} />
                    </button>
                    <button
                        className={styles.iconBtn}
                        title="关闭"
                        type="button"
                        onClick={onClose}
                    >
                        <X size={14} />
                    </button>
                </div>
            </header>

            {configOpen ? (
                <ConfigPanel
                    onCancel={() => {
                        setConfigOpen(!isConfigured(config));
                    }}
                    onSaved={next => {
                        setConfig(next);
                        setConfigOpen(false);
                    }}
                />
            ) : (
                <React.Fragment>
                    <div
                        className={styles.messages}
                        ref={listRef}
                    >
                        {messages.length === 0 && (
                            <div className={styles.empty}>
                                <p className={styles.emptyTitle}>用一句话让我改作品</p>
                                <p className={styles.emptyHint}>
                                    我只能通过编辑器自己的接口动手：建角色、拼简单脚本、改变量和位置。
                                    每一步都会在下面留一行，方便你核对。
                                </p>
                                {EXAMPLES.map(example => (
                                    <button
                                        key={example}
                                        className={styles.example}
                                        type="button"
                                        onClick={() => send(example)}
                                    >
                                        {example}
                                    </button>
                                ))}
                            </div>
                        )}
                        {messages.map((message, index) => (
                            <Message
                                key={`${message.role}-${index}`}
                                message={message}
                            />
                        ))}
                        {busy && (
                            <div className={styles.thinking}>
                                <Loader className={styles.spin} size={12} />
                                正在想下一步…
                            </div>
                        )}
                    </div>

                    <div className={styles.composer}>
                        <textarea
                            placeholder="说说想让作品变成什么样…"
                            rows={2}
                            value={draft}
                            onChange={event => setDraft(event.target.value)}
                            onKeyDown={onKeyDown}
                        />
                        <button
                            className={styles.sendBtn}
                            disabled={busy || !draft.trim()}
                            title="发送（Enter）"
                            type="button"
                            onClick={() => send(draft)}
                        >
                            <Send size={14} />
                        </button>
                    </div>
                    <p className={styles.footerHint}>
                        它只能改当前作品；回答由第三方模型生成，改动前建议先存一份。
                    </p>
                </React.Fragment>
            )}
        </aside>
    );
};

SteAgent.propTypes = {
    onClose: PropTypes.func.isRequired,
    visible: PropTypes.bool,
    vm: PropTypes.shape({
        runtime: PropTypes.object
    })
};

export default SteAgent;
