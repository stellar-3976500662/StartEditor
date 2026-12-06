/*
   Start Agent 引擎
   ---------------------------------------------------------------------------
   一次「用户说话 → 模型挑工具 → 我们执行 → 回灌结果 → 模型继续」的循环。
   最多 6 轮，防止模型在两个工具之间来回横跳把额度烧完。
   工具执行失败不会中断整轮：错误会作为结果交回模型，让它自己改方案。
*/

import {chat} from './client';
import {anthropicTools, openAiTools, runTool} from './tools';

const MAX_STEPS = 6;
const MAX_RESULT_CHARS = 4000;

const SYSTEM_PROMPT = `你是 Start Editor 内置的创作助手。Start Editor 是基于 Scratch 3 / TurboWarp 的积木编辑器。

工作方式：
- 用户用中文提需求，你用中文回答，先说结论再补一句关键说明，不要长篇解释原理。
- 需要了解现状时先调用 get_project / read_scripts 看，再动手；不要猜角色名。
- 改项目只能用给定工具。工具没有的能力就直说「这个我暂时改不了」，不要假装做了。
- 删除角色属于破坏性操作：第一次调用 delete_sprite 不要带 confirm，拿到 needsConfirmation 后把后果讲清楚，等用户明确同意再带 confirm=true 重试。
- 一次只做用户要求的事，不顺手「优化」别的脚本或角色。
- 完成后用一两句话说明改了哪些角色/变量，方便用户核对。
- 如果工具返回 error，读错误信息，换参数或换方案；同一个错误不要连续犯两次。

拼脚本时的注意事项：
- add_script 只支持顺序执行的简单积木，不支持 C 形嵌套（重复/如果/永远）。
- opcode 必须真实存在，例如 event_whenflagclicked、motion_movesteps、motion_gotoxy、looks_say、control_wait。
- 数字输入直接给数字，文本输入直接给字符串。`;

const stringifyResult = result => {
    let text;
    try {
        text = JSON.stringify(result);
    } catch (err) {
        text = String(result);
    }
    if (text.length > MAX_RESULT_CHARS) {
        return `${text.slice(0, MAX_RESULT_CHARS)}…（结果过长已截断）`;
    }
    return text;
};

/**
 * @param {object} options
 * @param {object} options.vm scratch-vm
 * @param {object} options.config agent 配置
 * @param {Array} options.history 已有的中立对话记录（不含本轮用户消息）
 * @param {string} options.input 本轮用户输入
 * @param {(event:object)=>void} options.onEvent 进度回调
 * @returns {Promise<{history:Array, text:string}>}
 */
const runAgent = async ({vm, config, history, input, onEvent}) => {
    const emit = event => {
        if (typeof onEvent === 'function') onEvent(event);
    };
    const working = history.concat([{role: 'user', text: input}]);
    const tools = config.api === 'anthropic' ? anthropicTools() : openAiTools();
    let lastText = '';

    for (let step = 0; step < MAX_STEPS; step++) {
        emit({type: 'thinking', step});
        const reply = await chat(config, SYSTEM_PROMPT, working, tools);
        lastText = reply.text || lastText;

        if (!reply.toolCalls.length) {
            working.push({role: 'assistant', text: reply.text || ''});
            return {history: working, text: reply.text || ''};
        }

        working.push({role: 'assistant', text: reply.text || '', toolCalls: reply.toolCalls});
        const results = [];
        for (const call of reply.toolCalls) {
            emit({type: 'tool', name: call.name, args: call.args});
            let result;
            try {
                result = await runTool(vm, call.name, call.args);
            } catch (err) {
                result = {error: String((err && err.message) || err)};
            }
            results.push({
                id: call.id,
                name: call.name,
                result: stringifyResult(result)
            });
            emit({type: 'toolDone', name: call.name, result});
        }
        working.push({role: 'tool', results});
    }

    const note = '（我已经连着做了好几步，先停在这里。你可以说「继续」，或者告诉我下一步想改哪里。）';
    working.push({role: 'assistant', text: note});
    return {history: working, text: lastText ? `${lastText}\n\n${note}` : note};
};

export {runAgent, SYSTEM_PROMPT};
