import PropTypes from 'prop-types';
import React, {useEffect, useState} from 'react';
import {connect} from 'react-redux';
import {AppWindow, Bot, FolderOpen, Settings, Users} from 'lucide-react';

import {openSettingsModal, openSteAssetsModal, toggleSteAgentPanel} from '../../reducers/modals.js';
import {openCollaborationModal} from '../../reducers/collaboration.js';
import WindowManager from '../../addons/window-system/window-manager';
import {STE_VERSION} from '../../lib/ste-version';

import styles from './ste-dock.css';

/*
   底部 DOCK
   ---------------------------------------------------------------------------
   编辑器整体上抬，底下让出一条 44px 的常驻条。三个入口都是「打开某个窗口」，
   所以这里只做派发，不持有状态；样式跟菜单栏同一套底色与细边，避免出现第二层皮肤。

   最小化的窗口也落在这里：窗口系统只发 ste:window-minimized 事件（带 restore
   闭包），DOCK 负责画成胶囊，点一下就把它叫回来。
*/

const DockButton = ({icon: Icon, label, onClick, hint}) => (
    <button
        type="button"
        className={styles.item}
        title={hint || label}
        onClick={onClick}
    >
        <Icon
            aria-hidden="true"
            className={styles.icon}
            size={15}
            strokeWidth={1.9}
        />
        <span className={styles.label}>{label}</span>
    </button>
);

DockButton.propTypes = {
    hint: PropTypes.string,
    icon: PropTypes.elementType.isRequired,
    label: PropTypes.string.isRequired,
    onClick: PropTypes.func.isRequired
};

const SteDock = ({onClickAgent, onClickAssets, onClickCollaboration, onClickSettings}) => {
    const [minimized, setMinimized] = useState([]);

    useEffect(() => {
        const handleMinimize = event => {
            const detail = event.detail || {};
            if (!detail.id) return;
            setMinimized(prev => (prev.some(item => item.id === detail.id) ? prev : prev.concat([{
                id: detail.id,
                title: detail.title || '窗口',
                restore: detail.restore
            }])));
        };
        const handleRestore = event => {
            const id = event.detail && event.detail.id;
            if (!id) return;
            setMinimized(prev => prev.filter(item => item.id !== id));
        };
        window.addEventListener('ste:window-minimized', handleMinimize);
        window.addEventListener('ste:window-restored', handleRestore);
        return () => {
            window.removeEventListener('ste:window-minimized', handleMinimize);
            window.removeEventListener('ste:window-restored', handleRestore);
        };
    }, []);

    return (
        <nav
            aria-label="Dock"
            className={styles.dock}
        >
            <div className={styles.group}>
                <DockButton
                    icon={Settings}
                    label="设置"
                    hint="打开设置窗口"
                    onClick={onClickSettings}
                />
                <DockButton
                    icon={Users}
                    label="实时协作"
                    hint="打开实时协作"
                    onClick={onClickCollaboration}
                />
                <DockButton
                    icon={FolderOpen}
                    label="素材管理"
                    hint="素材库：导入文件夹 / ZIP，再放进项目"
                    onClick={onClickAssets}
                />
                <DockButton
                    icon={Bot}
                    label="Start Agent"
                    hint="让 AI 直接改这个作品：建角色、拼脚本、改变量"
                    onClick={onClickAgent}
                />
            </div>

            {minimized.length > 0 && (
                <div className={styles.minimized}>
                    {minimized.map(item => (
                        <button
                            key={item.id}
                            className={styles.chip}
                            data-ste-minimized={item.id}
                            title={`恢复「${item.title}」`}
                            type="button"
                            onClick={() => {
                                if (typeof item.restore === 'function') item.restore();
                            }}
                        >
                            <AppWindow
                                aria-hidden="true"
                                size={12}
                                strokeWidth={1.9}
                            />
                            <span>{item.title}</span>
                        </button>
                    ))}
                </div>
            )}

            <span className={styles.version}>STE {STE_VERSION}</span>
        </nav>
    );
};

SteDock.propTypes = {
    onClickAgent: PropTypes.func.isRequired,
    onClickAssets: PropTypes.func.isRequired,
    onClickCollaboration: PropTypes.func.isRequired,
    onClickSettings: PropTypes.func.isRequired
};

const mapDispatchToProps = dispatch => ({
    // 弹窗被收进 DOCK 时，Redux 里「已打开」的状态还在，再派发一次 open 不会有
    // 任何反应，所以先问窗口系统能不能直接把它叫回来。
    onClickSettings: () => {
        if (!WindowManager.wakeWindow('settingsModal')) dispatch(openSettingsModal());
    },
    // 「实时协作」沿用原版入口，不另起一套会话
    onClickCollaboration: () => {
        if (!WindowManager.wakeWindow('collaborationModal')) dispatch(openCollaborationModal());
    },
    // 素材窗口已经开着就收起来（和工具栏按钮一致的手感）
    onClickAssets: () => {
        if (WindowManager.wakeWindow('steAssetsModal')) return;
        if (window.__steAssetsToggle) window.__steAssetsToggle();
        else dispatch(openSteAssetsModal());
    },
    // Agent 是抽屉，同一个按钮负责开和关
    onClickAgent: () => dispatch(toggleSteAgentPanel())
});

export default connect(null, mapDispatchToProps)(SteDock);
