/*
   Start Agent 工具表
   ---------------------------------------------------------------------------
   所有工具都只走 scratch-vm 的公开/半公开 API：读目标是 guest 属性，改目标是
   官方方法（setXY / setSize / createVariable …）。没有任何「直接改内存」的
   捷径，这样撤销、刷新、保存都不会因为 Agent 而失真。
   删除角色需要二次确认：第一调用返回 needsConfirmation，模型得回来问人。
*/

const blockCount = target => {
    const blocks = target.blocks && target.blocks._blocks ? target.blocks._blocks : {};
    return Object.keys(blocks).filter(id => !blocks[id].shadow).length;
};

const sprites = vm => (vm.runtime.targets || []).filter(target => !target.isStage);

const stage = vm => (vm.runtime.targets || []).find(target => target.isStage);

const nameOf = target => (typeof target.getName === 'function' ? target.getName() : target.sprite.name);

const findSprite = (vm, name) => {
    const key = String(name || '').trim().toLowerCase();
    const list = sprites(vm);
    if (!key) {
        throw new Error('需要角色名。当前角色：' + (list.map(nameOf).join('、') || '无'));
    }
    const exact = list.find(target => nameOf(target).toLowerCase() === key);
    if (exact) return exact;
    const fuzzy = list.find(target => nameOf(target).toLowerCase().includes(key));
    if (fuzzy) return fuzzy;
    throw new Error(`没有找到叫「${name}」的角色。当前角色：${list.map(nameOf).join('、') || '无'}`);
};

// 这个版本的 scratch-vm 把列表也放在 target.variables 里（type === 'list'），
// 没有单独的 target.lists，别照老代码写。
const allVariables = target => Object.keys(target.variables || {})
    .map(id => target.variables[id]);

const variableList = target => allVariables(target)
    .filter(item => item.type !== 'list')
    .map(item => ({name: item.name, value: item.value}));

const listItems = target => allVariables(target)
    .filter(item => item.type === 'list')
    .map(item => ({name: item.name, value: item.value}));

const makeId = prefix => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const summarize = target => ({
    name: nameOf(target),
    x: Math.round(target.x),
    y: Math.round(target.y),
    size: target.size,
    direction: target.direction,
    visible: target.visible,
    costumes: (target.getCostumes ? target.getCostumes() : target.sprite.costumes).length,
    sounds: (target.getSounds ? target.getSounds() : target.sprite.sounds).length,
    blocks: blockCount(target),
    variables: variableList(target).map(v => v.name),
    lists: listItems(target).map(v => v.name)
});

const serializedCostume = target => {
    const costumes = target.getCostumes ? target.getCostumes() : target.sprite.costumes;
    const costume = costumes && costumes[0];
    if (!costume) return null;
    const out = {
        name: costume.name || 'costume1',
        dataFormat: costume.dataFormat,
        assetId: costume.assetId,
        md5ext: costume.md5ext || `${costume.assetId}.${costume.dataFormat}`,
        rotationCenterX: Math.round(costume.rotationCenterX),
        rotationCenterY: Math.round(costume.rotationCenterY)
    };
    if (costume.bitmapResolution) out.bitmapResolution = costume.bitmapResolution;
    return out;
};

const buildSpriteJson = (vm, name) => {
    // 造型复用项目里已有的资产：不新增字节，导入时 storage 里直接命中，
    // 不会出现「角色是空的、渲染层报缺资源」。
    const donor = sprites(vm)[0] || stage(vm);
    const costume = donor ? serializedCostume(donor) : null;
    if (!costume) {
        throw new Error('项目里没有任何造型可借用，先在编辑器里给舞台或角色加一个造型，我再建角色。');
    }
    const order = (vm.runtime.targets || []).length;
    return {
        isStage: false,
        name,
        variables: {},
        lists: {},
        broadcasts: {},
        blocks: {},
        comments: {},
        currentCostume: 0,
        costumes: [costume],
        sounds: [],
        volume: 100,
        layerOrder: order,
        visible: true,
        x: 0,
        y: 0,
        size: 100,
        direction: 90,
        draggable: false,
        rotationStyle: 'all around'
    };
};

const primitiveInput = value => {
    if (typeof value === 'number' && Number.isFinite(value)) return [1, [4, String(value)]];
    if (typeof value === 'boolean') return [1, [4, value ? '1' : '0']];
    return [1, [10, String(value)]];
};

const normalizeInputs = inputs => {
    const out = {};
    Object.keys(inputs || {}).forEach(key => {
        out[key] = primitiveInput(inputs[key]);
    });
    return out;
};

/**
 * 把「顺序写下来的积木清单」接成一条脚本
 * @param {object} target 角色目标
 * @param {Array<{opcode:string, inputs?:object, fields?:object}>} specs
 * @returns {number} 生成的积木数量
 */
const insertScript = (target, specs) => {
    if (!Array.isArray(specs) || specs.length === 0) {
        throw new Error('blocks 不能为空，至少给一个 opcode。');
    }
    const ids = specs.map(() => makeId('steAgent'));
    specs.forEach((spec, index) => {
        if (!spec || !spec.opcode) {
            throw new Error(`第 ${index + 1} 个积木缺少 opcode。`);
        }
        const isFirst = index === 0;
        const block = {
            id: ids[index],
            opcode: spec.opcode,
            next: index < specs.length - 1 ? ids[index + 1] : null,
            parent: isFirst ? null : ids[index - 1],
            inputs: normalizeInputs(spec.inputs),
            fields: spec.fields || {},
            shadow: false,
            topLevel: isFirst
        };
        if (isFirst) {
            block.x = 60;
            block.y = 60;
        }
        target.blocks.createBlock(block);
    });
    return specs.length;
};

const readScripts = target => {
    const blocks = target.blocks && target.blocks._blocks ? target.blocks._blocks : {};
    return (target.blocks.getScripts ? target.blocks.getScripts() : []).map(topId => {
        const chain = [];
        let id = topId;
        let guard = 0;
        while (id && blocks[id] && guard < 60) {
            const block = blocks[id];
            chain.push({
                opcode: block.opcode,
                inputs: Object.keys(block.inputs || {}),
                fields: block.fields || {}
            });
            id = block.next;
            guard++;
        }
        return chain;
    });
};

const ensureEditing = (vm, target) => {
    if (vm.editingTarget !== target) {
        vm.setEditingTarget(target.id);
    }
};

const TOOLS = [
    {
        name: 'get_project',
        description: '读取当前作品的舞台尺寸、所有角色（位置/大小/造型数/积木数/变量）与舞台变量。先看再改。',
        parameters: {type: 'object', properties: {}, required: []},
        run: vm => {
            const stageTarget = stage(vm);
            return {
                stage: stageTarget ? {
                    width: vm.runtime.stageWidth,
                    height: vm.runtime.stageHeight,
                    costumes: (stageTarget.sprite.costumes || []).length,
                    variables: variableList(stageTarget).map(v => v.name),
                    lists: listItems(stageTarget).map(v => v.name)
                } : null,
                sprites: sprites(vm).map(summarize)
            };
        }
    },
    {
        name: 'read_scripts',
        description: '读某个角色的脚本结构：每条脚本按顺序列出 opcode、输入名与字段。',
        parameters: {
            type: 'object',
            properties: {sprite: {type: 'string', description: '角色名'}},
            required: ['sprite']
        },
        run: (vm, args) => {
            const target = findSprite(vm, args.sprite);
            return {sprite: nameOf(target), scripts: readScripts(target)};
        }
    },
    {
        name: 'add_sprite',
        description: '新建一个角色（不带积木）。造型会复用项目里已有的造型资产。',
        parameters: {
            type: 'object',
            properties: {name: {type: 'string', description: '新角色名，例如「小球」'}},
            required: ['name']
        },
        run: async (vm, args) => {
            const name = String(args.name || '').trim();
            if (!name) throw new Error('角色名不能为空。');
            if (sprites(vm).some(target => nameOf(target).toLowerCase() === name.toLowerCase())) {
                throw new Error(`已经有叫「${name}」的角色了。`);
            }
            await vm.addSprite(buildSpriteJson(vm, name));
            vm.emitTargetsUpdate();
            return {added: name, total: sprites(vm).length};
        }
    },
    {
        name: 'rename_sprite',
        description: '给角色改名。',
        parameters: {
            type: 'object',
            properties: {
                sprite: {type: 'string', description: '现在的角色名'},
                newName: {type: 'string', description: '新的角色名'}
            },
            required: ['sprite', 'newName']
        },
        run: (vm, args) => {
            const target = findSprite(vm, args.sprite);
            const newName = String(args.newName || '').trim();
            if (!newName) throw new Error('新名字不能为空。');
            const before = nameOf(target);
            vm.renameSprite(target.id, newName);
            vm.emitTargetsUpdate();
            return {before, after: newName};
        }
    },
    {
        name: 'delete_sprite',
        description: '删除角色。这是不可撤销的破坏性操作：第一次调用请把 confirm 留空，' +
            '拿到 needsConfirmation 后必须先问用户，得到明确同意再用 confirm=true 调用。',
        parameters: {
            type: 'object',
            properties: {
                sprite: {type: 'string', description: '要删除的角色名'},
                confirm: {type: 'boolean', description: '用户已明确同意才填 true'}
            },
            required: ['sprite']
        },
        run: (vm, args) => {
            const target = findSprite(vm, args.sprite);
            const name = nameOf(target);
            if (args.confirm !== true) {
                return {
                    needsConfirmation: true,
                    message: `即将删除角色「${name}」以及它的全部造型、声音和脚本，且无法撤销。` +
                        '请先征得用户明确同意，再带 confirm=true 重新调用。'
                };
            }
            vm.deleteSprite(target.id);
            vm.emitTargetsUpdate();
            return {deleted: name, remaining: sprites(vm).map(nameOf)};
        }
    },
    {
        name: 'move_sprite',
        description: '把角色移动到舞台坐标 (x, y)。舞台中心是 (0,0)。',
        parameters: {
            type: 'object',
            properties: {
                sprite: {type: 'string'},
                x: {type: 'number'},
                y: {type: 'number'}
            },
            required: ['sprite', 'x', 'y']
        },
        run: (vm, args) => {
            const target = findSprite(vm, args.sprite);
            target.setXY(Number(args.x) || 0, Number(args.y) || 0);
            return {sprite: nameOf(target), x: Math.round(target.x), y: Math.round(target.y)};
        }
    },
    {
        name: 'set_sprite_property',
        description: '设置角色属性：visible（显示/隐藏）、size（大小百分比）、direction（方向角度）。',
        parameters: {
            type: 'object',
            properties: {
                sprite: {type: 'string'},
                property: {type: 'string', enum: ['visible', 'size', 'direction']},
                value: {type: ['number', 'boolean']}
            },
            required: ['sprite', 'property', 'value']
        },
        run: (vm, args) => {
            const target = findSprite(vm, args.sprite);
            if (args.property === 'visible') target.setVisible(Boolean(args.value));
            else if (args.property === 'size') target.setSize(Number(args.value));
            else if (args.property === 'direction') target.setDirection(Number(args.value));
            else throw new Error('property 只能是 visible / size / direction。');
            return {sprite: nameOf(target), property: args.property, value: args.value};
        }
    },
    {
        name: 'add_variable',
        description: '给角色（或舞台）新建变量，可同时给初始值。',
        parameters: {
            type: 'object',
            properties: {
                name: {type: 'string'},
                value: {type: ['string', 'number'], description: '初始值，可省略'},
                target: {type: 'string', description: '角色名；填「舞台」则建在舞台上'}
            },
            required: ['name']
        },
        run: (vm, args) => {
            const name = String(args.name || '').trim();
            if (!name) throw new Error('变量名不能为空。');
            const owner = (!args.target || args.target === '舞台' || args.target === 'Stage') ?
                stage(vm) : findSprite(vm, args.target);
            if (!owner) throw new Error('找不到要挂变量的目标。');
            const exists = Object.keys(owner.variables || {})
                .some(id => owner.variables[id].name === name);
            if (exists) throw new Error(`「${nameOf(owner)}」上已经有同名变量了。`);
            const id = makeId('variable');
            owner.createVariable(id, name, '', false);
            if (args.value !== undefined) {
                owner.variables[id].value = args.value;
            }
            vm.emitTargetsUpdate();
            vm.emitWorkspaceUpdate();
            vm.runtime.emitProjectChanged();
            return {variable: name, target: nameOf(owner), value: owner.variables[id].value};
        }
    },
    {
        name: 'add_list',
        description: '新建列表（可给初始项目）。',
        parameters: {
            type: 'object',
            properties: {
                name: {type: 'string'},
                items: {type: 'array', items: {type: 'string'}},
                target: {type: 'string', description: '角色名；填「舞台」则建在舞台上'}
            },
            required: ['name']
        },
        run: (vm, args) => {
            const name = String(args.name || '').trim();
            if (!name) throw new Error('列表名不能为空。');
            const owner = (!args.target || args.target === '舞台' || args.target === 'Stage') ?
                stage(vm) : findSprite(vm, args.target);
            if (!owner) throw new Error('找不到要挂列表的目标。');
            const id = makeId('list');
            owner.createVariable(id, name, 'list', false);
            if (Array.isArray(args.items) && args.items.length) {
                owner.variables[id].value = args.items.map(String);
            }
            vm.emitTargetsUpdate();
            vm.emitWorkspaceUpdate();
            vm.runtime.emitProjectChanged();
            return {list: name, target: nameOf(owner), items: owner.variables[id].value};
        }
    },
    {
        name: 'add_script',
        description: '给角色拼一条从上往下执行的脚本。blocks 是数组，按顺序连起来；每个元素给 opcode，' +
            'inputs 用输入名映射（数字会转成数字输入，字符串转成文本输入），fields 给下拉字段。' +
            '常用组合：event_whenflagclicked；motion_movesteps(STEPS)；motion_turnright(DEGREES)；' +
            'motion_gotoxy(X,Y)；looks_say(MESSAGE)；looks_sayforsecs(MESSAGE,SECS)；' +
            'control_wait(DURATION)；control_repeat(TIMES + SUBSTACK 不支持，只用简单积木)；' +
            'sound_playuntildone(SOUND_MENU 字段)。只支持「无 C 形嵌套」的简单积木。',
        parameters: {
            type: 'object',
            properties: {
                sprite: {type: 'string'},
                blocks: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            opcode: {type: 'string'},
                            inputs: {type: 'object'},
                            fields: {type: 'object'}
                        },
                        required: ['opcode']
                    }
                }
            },
            required: ['sprite', 'blocks']
        },
        run: (vm, args) => {
            const target = findSprite(vm, args.sprite);
            const count = insertScript(target, args.blocks);
            ensureEditing(vm, target);
            vm.emitWorkspaceUpdate();
            vm.runtime.emitProjectChanged();
            return {sprite: nameOf(target), blocks: count, note: '已把该角色切到编辑状态，工作区可直接看到新脚本。'};
        }
    },
    {
        name: 'run_project',
        description: '控制运行：start 点绿旗，stop 全部停止。',
        parameters: {
            type: 'object',
            properties: {action: {type: 'string', enum: ['start', 'stop']}},
            required: ['action']
        },
        run: (vm, args) => {
            if (args.action === 'stop') {
                vm.stopAll();
                return {action: 'stop'};
            }
            vm.greenFlag();
            return {action: 'start'};
        }
    }
];

const TOOL_MAP = TOOLS.reduce((acc, tool) => {
    acc[tool.name] = tool;
    return acc;
}, {});

const openAiTools = () => TOOLS.map(tool => ({
    type: 'function',
    function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters
    }
}));

const anthropicTools = () => TOOLS.map(tool => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters
}));

const runTool = (vm, name, args) => {
    const tool = TOOL_MAP[name];
    if (!tool) throw new Error(`未知工具：${name}`);
    return tool.run(vm, args || {});
};

export {
    TOOLS,
    openAiTools,
    anthropicTools,
    runTool
};
