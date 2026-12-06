import PropTypes from 'prop-types';
import React from 'react';
import {connect} from 'react-redux';
import VM from 'scratch-vm';

import {closeSteAssetsModal, openSteAssetsModal} from '../reducers/modals.js';

// 弹窗连同 JSZip 一起懒加载：不开这个窗口就完全不参与首屏解析
const SteAssetManagerModal = React.lazy(() => import('../components/ste-asset-manager/ste-asset-manager.jsx'));

/*
   素材管理容器
   ---------------------------------------------------------------------------
   窗口开关挂在 redux 上（DOCK 只负责派发），这样快捷键、菜单、DOCK 三处
   打开的是同一个实例，也不会因为父组件重渲染把正在导入的进度冲掉。
*/

class SteAssetManagerContainer extends React.Component {
    componentDidMount () {
        window.__steAssetsToggle = this.handleToggle;
    }

    componentWillUnmount () {
        if (window.__steAssetsToggle === this.handleToggle) {
            window.__steAssetsToggle = null;
        }
    }

    handleToggle = () => {
        if (this.props.visible) this.props.onClose();
        else this.props.onOpen();
    };

    render () {
        if (!this.props.visible) return null;
        return (
            <React.Suspense fallback={null}>
                <SteAssetManagerModal
                    visible={this.props.visible}
                    vm={this.props.vm}
                    onClose={this.props.onClose}
                />
            </React.Suspense>
        );
    }
}

SteAssetManagerContainer.propTypes = {
    onClose: PropTypes.func.isRequired,
    onOpen: PropTypes.func.isRequired,
    visible: PropTypes.bool,
    vm: PropTypes.instanceOf(VM).isRequired
};

const mapStateToProps = state => ({
    visible: state.scratchGui.modals.steAssetsModal,
    vm: state.scratchGui.vm
});

const mapDispatchToProps = dispatch => ({
    onOpen: () => dispatch(openSteAssetsModal()),
    onClose: () => dispatch(closeSteAssetsModal())
});

export default connect(mapStateToProps, mapDispatchToProps)(SteAssetManagerContainer);
