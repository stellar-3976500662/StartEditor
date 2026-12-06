import React from 'react';
import PropTypes from 'prop-types';
import {FormattedMessage, injectIntl, intlShape} from 'react-intl';
import FancyCheckbox from '../tw-fancy-checkbox/checkbox.jsx';

import styles from './settings-modal.css';

const Header = props => (
    <div className={styles.header}>
        {props.children}
    </div>
);

Header.propTypes = {
    children: PropTypes.node
};

const AddonsPage = ({intl}) => {
    const iframeRef = React.useRef(null);

    let locale = 'en';
    try {
        locale = document.documentElement.lang || 'en';
    } catch (e) { /* ignore */ }

    // 内嵌页（单文件产物）优先；否则退到相对路径。
    // 绝对路径 /addons.html 在 file:// 下会解析到盘符根目录（file:///addons.html），
    // 桌面版与解压即用的部署包都会因此报「文件未找到」。
    const embeddedPages = typeof window !== 'undefined' ? window.__SE_EMBEDDED_PAGES__ : null;
    const [src, setSrc] = React.useState(() => (
        embeddedPages && embeddedPages.has('addons') ? '' : `addons.html?locale=${encodeURIComponent(locale)}`
    ));

    React.useEffect(() => {
        if (!embeddedPages || !embeddedPages.has('addons')) {
            return undefined;
        }
        let alive = true;
        embeddedPages.url('addons').then(blobUrl => {
            if (alive && blobUrl) {
                setSrc(blobUrl);
            }
        });
        return () => {
            alive = false;
        };
    }, [embeddedPages]);

    const syncCSSVariables = React.useCallback(() => {
        if (!iframeRef.current) return;

        const iframe = iframeRef.current;
        let iframeDoc;
        try {
            // 单文件产物里插件页是 blob URL，file:// 下可能被判为跨源；
            // 这时访问 contentDocument 会抛 SecurityError，样式变量同步直接跳过即可。
            iframeDoc = iframe.contentDocument;
        } catch (e) {
            return;
        }
        if (!iframeDoc) return;
        const iframeHtml = iframeDoc.documentElement;
        const iframeBody = iframeDoc.body;

        if (!iframeBody) return;

        iframeBody.style.background = 'transparent';
        iframeHtml.style.background = 'transparent';

        const rootStyle = window.getComputedStyle(document.documentElement);
        const bodyStyle = window.getComputedStyle(document.body);

        const variables = [];

        for (let i = rootStyle.length - 1; i >= 0; i--) {
            const prop = rootStyle[i];
            if (prop.startsWith('--')) {
                const value = rootStyle.getPropertyValue(prop);
                variables.push(`${prop}: ${value};`);
            }
        }

        for (let i = bodyStyle.length - 1; i >= 0; i--) {
            const prop = bodyStyle[i];
            if (prop.startsWith('--')) {
                const value = bodyStyle.getPropertyValue(prop);
                variables.push(`${prop}: ${value};`);
            }
        }

        if (variables.length > 0) {
            const style = iframeDoc.createElement('style');
            style.textContent = `
                html, body {
                    background: transparent !important;
                }
                :root, html, body {
                    ${variables.join(' ')}
                }
            `;
            iframeDoc.head.appendChild(style);
        }
    }, []);

    const handleIframeLoad = React.useCallback(() => {
        syncCSSVariables();
    }, [syncCSSVariables]);

    React.useEffect(() => {
        const iframe = iframeRef.current;
        if (iframe) {
            iframe.addEventListener('load', handleIframeLoad);
            return () => {
                iframe.removeEventListener('load', handleIframeLoad);
            };
        }
        return undefined;
    }, [handleIframeLoad, src]);

    return (
        <div className={styles.addonsContainer}>
            {src ? (
                <iframe
                    ref={iframeRef}
                    className={styles.addonsIframe}
                    title={intl.formatMessage({
                        id: 'mw.settings.addonsSettings',
                        defaultMessage: 'Addons settings'
                    })}
                    src={src}
                    frameBorder="0"
                    sandbox="allow-same-origin allow-scripts allow-modals allow-forms allow-popups"
                />
            ) : null}
        </div>
    );
};

const ProjectPage = props => (
    <React.Fragment>
        <Header>
            <FormattedMessage
                defaultMessage="Project Settings"
                id="tw.settingsModal.projectSettings"
            />
        </Header>
        <div className={styles.setting}>
            <button
                onClick={props.onStoreProjectOptions}
                className={styles.button}
            >
                <FormattedMessage
                    defaultMessage="Store settings in project"
                    id="tw.settingsModal.storeProjectOptions"
                />
            </button>
            <p className={styles.detail}>
                <FormattedMessage
                    // eslint-disable-next-line max-len
                    defaultMessage="Stores the selected settings in the project so they will be automatically applied when the project is loaded."
                    id="tw.settingsModal.storeProjectOptionsHelp"
                />
            </p>
            <label className={styles.label}>
                <FancyCheckbox
                    className={styles.checkbox}
                    checked={props.storeThemeInProject}
                    onChange={props.onStoreThemeInProjectChange}
                />
                <FormattedMessage
                    defaultMessage="Also store theme in project"
                    id="tw.settingsModal.storeThemeInProject"
                />
            </label>
            <p className={styles.detail}>
                <FormattedMessage
                    // eslint-disable-next-line max-len
                    defaultMessage="If enabled, the current Bilup theme will also be saved with the project settings."
                    id="tw.settingsModal.storeThemeInProjectHelp"
                />
            </p>
        </div>
    </React.Fragment>
);

ProjectPage.propTypes = {
    onStoreProjectOptions: PropTypes.func,
    storeThemeInProject: PropTypes.bool,
    onStoreThemeInProjectChange: PropTypes.func
};

AddonsPage.propTypes = {
    intl: intlShape
};

const AddonsPageWithIntl = injectIntl(AddonsPage);

export {
    AddonsPageWithIntl as AddonsPage,
    ProjectPage
};
