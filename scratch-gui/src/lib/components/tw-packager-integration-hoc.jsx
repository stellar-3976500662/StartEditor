import React from 'react';
import { connect } from 'react-redux';
import { injectIntl } from 'react-intl';
import PropTypes from 'prop-types';
import log from '../utils/log';
import { getIsShowingProject } from '../../reducers/project-state';
import windowManager from '../../addons/window-system/window-manager';

const PACKAGER_URL = 'https://packager.bilup.org';
const PACKAGER_ORIGIN = PACKAGER_URL;

let packagerWindow = null;
let packagerFrame = null;

const getEmbeddedPages = () => (
    typeof window !== 'undefined' ? window.__SE_EMBEDDED_PAGES__ : null
);

const PackagerIntegrationHOC = function (WrappedComponent) {
    class PackagerIntegrationComponent extends React.Component {
        constructor(props) {
            super(props);
            this.handleClickPackager = this.handleClickPackager.bind(this);
            this.handleMessage = this.handleMessage.bind(this);
        }
        componentDidMount() {
            window.addEventListener('message', this.handleMessage);
        }
        componentWillUnmount() {
            window.removeEventListener('message', this.handleMessage);
        }
        handleClickPackager() {
            if (!this.props.canOpenPackager) {
                return;
            }

            if (packagerWindow && packagerWindow.isVisible) {
                packagerWindow.bringToFront();
                return;
            }

            packagerWindow = windowManager.createWindow({
                title: this.props.intl.formatMessage({
                    defaultMessage: 'Packager',
                    description: 'Title of the packager window',
                    id: 'tw.packager.title'
                }),
                width: 700,
                height: 700,
                minWidth: 600,
                minHeight: 400,
                x: Math.max(50, (window.innerWidth - 700) / 2),
                y: Math.max(50, (window.innerHeight - 700) / 2),
                onClose: () => {
                    packagerWindow = null;
                    packagerFrame = null;
                }
            });

            const container = packagerWindow.getContentElement();
            container.style.padding = '0';
            container.style.overflow = 'hidden';

            // The packager is cross-origin, so scale the whole iframe: render it at a
            // larger viewport, then transform it back down so more fits in the window.
            const scale = 0.9;
            const iframe = document.createElement('iframe');
            iframe.style.width = `${100 / scale}%`;
            iframe.style.height = `${100 / scale}%`;
            iframe.style.border = 'none';
            iframe.style.borderRadius = '0 0 8px 8px';
            iframe.style.transformOrigin = '0 0';
            iframe.style.transform = `scale(${scale})`;

            packagerFrame = iframe;
            container.appendChild(iframe);

            // 单文件产物里打包器整页被内嵌成 blob URL（离线可用）；
            // blob URL 挂不了 query 参数，import_from 改从 hash 传。
            const importFrom = encodeURIComponent(location.origin);
            const embeddedPages = getEmbeddedPages();
            if (embeddedPages && embeddedPages.has('packager')) {
                embeddedPages.url('packager').then(blobUrl => {
                    if (!iframe.isConnected) {
                        return;
                    }
                    iframe.src = blobUrl ?
                        `${blobUrl}#import_from=${importFrom}` :
                        `${PACKAGER_URL}/?import_from=${importFrom}`;
                });
            } else {
                iframe.src = `${PACKAGER_URL}/?import_from=${importFrom}`;
            }

            packagerWindow.show();
        }
        handleMessage(e) {
            // 内嵌打包器是 blob 文档（桌面版还可能是本地协议），origin 为 "null"，
            // 不能再用 PACKAGER_ORIGIN 比对；只认「消息确实来自我们自己挂上去的那个 iframe」。
            const fromOurFrame = !!packagerFrame && e.source === packagerFrame.contentWindow;
            if (!fromOurFrame && e.origin !== PACKAGER_ORIGIN) {
                return;
            }

            if (!this.props.canOpenPackager) {
                return;
            }

            const packagerData = e.data.p4;
            if (packagerData.type !== 'ready-for-import') {
                return;
            }

            // 本地场景（file:// 单文件 / 桌面版）里 e.origin 是 "file://" 或 "null"，
            // 直接拿去当 targetOrigin 会因 URL 解析失败抛错，非 http(s) 一律用 *。
            const targetOrigin = /^https?:/i.test(e.origin) ? e.origin : '*';

            // The packager needs to know that we will be importing something so it can display a loading screen
            e.source.postMessage({
                p4: {
                    type: 'start-import'
                }
            }, targetOrigin);

            this.props.vm.saveProjectSb3('arraybuffer')
                .then(buffer => {
                    const name = `${this.props.reduxProjectTitle}.sb3`;
                    e.source.postMessage({
                        p4: {
                            type: 'finish-import',
                            data: buffer,
                            name
                        }
                    }, targetOrigin, [buffer]);
                })
                .catch(err => {
                    log.error(err);
                    e.source.postMessage({
                        p4: {
                            type: 'cancel-import'
                        }
                    }, targetOrigin);
                });
        }
        render() {
            const {
                /* eslint-disable no-unused-vars */
                canOpenPackager,
                /* eslint-enable no-unused-vars */
                ...props
            } = this.props;
            return (
                <WrappedComponent
                    onClickPackager={this.handleClickPackager}
                    {...props}
                />
            );
        }
    }
    PackagerIntegrationComponent.propTypes = {
        canOpenPackager: PropTypes.bool,
        reduxProjectTitle: PropTypes.string,
        vm: PropTypes.shape({
            saveProjectSb3: PropTypes.func
        })
    };
    const mapStateToProps = state => ({
        canOpenPackager: getIsShowingProject(state.scratchGui.projectState.loadingState),
        reduxProjectTitle: state.scratchGui.projectTitle,
        vm: state.scratchGui.vm
    });
    const mapDispatchToProps = () => ({});
    return connect(
        mapStateToProps,
        mapDispatchToProps
    )(injectIntl(PackagerIntegrationComponent));
};

export {
    PackagerIntegrationHOC as default
};
