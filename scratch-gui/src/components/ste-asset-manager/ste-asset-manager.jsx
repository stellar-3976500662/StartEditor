import classNames from 'classnames';
import PropTypes from 'prop-types';
import React from 'react';
import {
    Check,
    Download,
    FileArchive,
    FolderPlus,
    Image as ImageIcon,
    Loader2,
    Music2,
    Search,
    Trash2,
    X
} from 'lucide-react';
import VM from 'scratch-vm';

import Modal from '../../containers/windowed-modal.jsx';
import downloadBlob from '../../lib/utils/download-blob.js';
import {costumeUpload, soundUpload, spriteUpload} from '../../lib/file-uploader.js';
import {buildItemsFromFiles, getJSZip, repairThumb} from '../../lib/ste-asset-library/importers.js';
import {listAll, putMany, removeMany} from '../../lib/ste-asset-library/db.js';

import styles from './ste-asset-manager.css';

/*
   素材管理
   ---------------------------------------------------------------------------
   一个跨项目的本地素材库：文件夹 / ZIP 进来，挑要用的再放进当前项目。
   入口只做三件事——导入、导出、删除；项目文件不被改动，库存在 IndexedDB 里。

   导入项目有两条路：
     · 角色（sprite3 / sb3 拆出来的角色）走 vm.addSprite，原样还原积木与变量
     · 图片默认也建成新角色，切到「作为造型」则挂到当前选中的角色上
*/

const KIND_LABEL = {
    sprite: '角色',
    image: '图片',
    sound: '声音'
};

const FILTERS = [
    {id: 'all', label: '全部'},
    {id: 'sprite', label: '角色'},
    {id: 'image', label: '图片'},
    {id: 'sound', label: '声音'}
];

const formatSize = bytes => {
    if (!bytes && bytes !== 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

class SteAssetManager extends React.Component {
    constructor (props) {
        super(props);
        this.state = {
            items: [],
            selected: [],
            query: '',
            filter: 'all',
            importMode: 'sprite',
            busy: null,
            progress: 0,
            toast: null,
            confirmDelete: false,
            dragging: false,
            unavailable: false,
            // 缩略图加载失败（坏文件、格式不支持）时退回类型图标，别让浏览器画「图片损坏」
            brokenThumbs: {}
        };
        this.thumbUrls = new Map();
        this.folderInput = null;
        this.zipInput = null;
        this.toastTimer = null;
        this.dragDepth = 0;
    }

    componentDidMount () {
        this.loadItems();
    }

    componentDidUpdate (prevProps) {
        if (this.props.visible && !prevProps.visible) this.loadItems();
    }

    componentWillUnmount () {
        this.revokeThumbs();
        if (this.toastTimer) clearTimeout(this.toastTimer);
    }

    setFolderInput = ref => {
        this.folderInput = ref;
    };

    setZipInput = ref => {
        this.zipInput = ref;
    };

    revokeThumbs () {
        this.thumbUrls.forEach(url => URL.revokeObjectURL(url));
        this.thumbUrls.clear();
    }

    toast (message) {
        if (this.toastTimer) clearTimeout(this.toastTimer);
        this.setState({toast: message});
        this.toastTimer = setTimeout(() => this.setState({toast: null}), 3200);
    }

    loadItems () {
        listAll()
            .then(async items => {
                // 老条目：缩略图 Blob 没有 MIME（SVG 会显示成「图片损坏」），先修一遍再存回去
                const fixed = [];
                const repaired = await Promise.all(items.map(async item => {
                    if (!item.thumbBlob) return item;
                    if (item.thumbBlob.type && item.thumbBlob.type.indexOf('image/') === 0) return item;
                    try {
                        const thumbBlob = await repairThumb(item.thumbBlob);
                        const next = Object.assign({}, item, {thumbBlob});
                        fixed.push(next);
                        return next;
                    } catch (err) {
                        return item;
                    }
                }));
                if (fixed.length) putMany(fixed).catch(() => {});
                repaired.sort((a, b) => b.addedAt - a.addedAt);
                this.revokeThumbs();
                repaired.forEach(item => {
                    if (item.thumbBlob) this.thumbUrls.set(item.id, URL.createObjectURL(item.thumbBlob));
                });
                this.setState({items: repaired, unavailable: false});
            })
            .catch(() => this.setState({unavailable: true}));
    }

    handleThumbError = id => {
        this.setState(prev => ({
            brokenThumbs: Object.assign({}, prev.brokenThumbs, {[id]: true})
        }));
    };

    handlePickFolder = () => {
        const input = this.folderInput;
        if (!input) return;
        // 这两个属性只能直接设在 DOM 上，React 会把驼峰写法丢掉
        input.setAttribute('webkitdirectory', '');
        input.setAttribute('directory', '');
        input.setAttribute('multiple', '');
        input.value = null;
        input.click();
    };

    handlePickZip = () => {
        const input = this.zipInput;
        if (!input) return;
        input.value = null;
        input.click();
    };

    handleFileInput = event => {
        this.ingest(event.target.files);
    };

    handleDragEnter = event => {
        event.preventDefault();
        this.dragDepth += 1;
        this.setState({dragging: true});
    };

    handleDragOver = event => {
        event.preventDefault();
    };

    handleDragLeave = event => {
        event.preventDefault();
        this.dragDepth = Math.max(0, this.dragDepth - 1);
        if (this.dragDepth === 0) this.setState({dragging: false});
    };

    handleDrop = event => {
        event.preventDefault();
        this.dragDepth = 0;
        this.setState({dragging: false});
        if (event.dataTransfer && event.dataTransfer.files) {
            this.ingest(event.dataTransfer.files);
        }
    };

    ingest (files) {
        const list = Array.from(files || []);
        if (!list.length) return;
        const supported = list.filter(file => /\.(zip|sb3|sprite3|png|jpe?g|webp|gif|bmp|svg|wav|mp3|ogg)$/i
            .test(file.name));
        if (!supported.length) {
            this.toast('这些文件里没有可用的角色、图片或声音');
            return;
        }
        this.setState({busy: '正在解析素材…', progress: 0});
        buildItemsFromFiles(supported, (done, total) => {
            this.setState({progress: Math.round((done / total) * 100)});
        })
            .then(items => {
                if (!items.length) {
                    this.toast('没有解析出可用素材，检查一下文件格式');
                    this.setState({busy: null, progress: 0});
                    return null;
                }
                return putMany(items).then(() => {
                    this.setState({busy: null, progress: 0});
                    this.loadItems();
                    this.toast(`已加入 ${items.length} 项素材`);
                });
            })
            .catch(error => {
                console.error(error);
                this.setState({busy: null, progress: 0});
                this.toast('导入失败，文件可能已损坏');
            });
    }

    handleToggle = id => {
        this.setState(state => {
            const selected = state.selected.includes(id) ?
                state.selected.filter(item => item !== id) :
                state.selected.concat(id);
            return {selected, confirmDelete: false};
        });
    };

    handleSelectAll = () => {
        this.setState({selected: this.visibleItems().map(item => item.id)});
    };

    handleClearSelection = () => {
        this.setState({selected: [], confirmDelete: false});
    };

    handleModeChange = event => {
        this.setState({importMode: event.target.value});
    };

    importOne (item) {
        const {vm} = this.props;
        const targetId = vm.editingTarget ? vm.editingTarget.id : null;
        return item.blob.arrayBuffer().then(buffer => new Promise((resolve, reject) => {
            if (item.kind === 'sprite') {
                spriteUpload(buffer, 'application/x-scratch3-sprite', item.name, vm, sprite => {
                    vm.addSprite(sprite).then(resolve, reject);
                }, reject);
                return;
            }
            if (item.kind === 'image') {
                if (this.state.importMode === 'costume') {
                    costumeUpload(buffer, item.mime, vm, costumes => {
                        Promise.all(costumes.map(costume => vm.addCostume(costume.md5, costume, targetId)))
                            .then(resolve, reject);
                    }, reject);
                    return;
                }
                spriteUpload(buffer, item.mime, item.name, vm, sprite => {
                    vm.addSprite(sprite).then(resolve, reject);
                }, reject);
                return;
            }
            if (item.kind === 'sound') {
                soundUpload(buffer, item.mime, vm.runtime.storage, sound => {
                    vm.addSound(sound, targetId).then(resolve, reject);
                }, reject);
                return;
            }
            reject(new Error(`unsupported kind: ${item.kind}`));
        }));
    }

    handleImport = () => {
        const {items, selected, busy} = this.state;
        if (busy || !selected.length) return;
        const picked = items.filter(item => selected.includes(item.id));
        this.setState({busy: '正在放进项目…', progress: 0});
        let done = 0;
        const failed = [];
        const next = index => {
            if (index >= picked.length) return Promise.resolve();
            return this.importOne(picked[index])
                .then(() => {
                    done += 1;
                })
                .catch(error => {
                    console.error(error);
                    failed.push(picked[index].name);
                })
                .then(() => {
                    this.setState({progress: Math.round(((index + 1) / picked.length) * 100)});
                    return next(index + 1);
                });
        };
        next(0).then(() => {
            this.setState({busy: null, progress: 0});
            if (done) this.toast(`已导入 ${done} 项到项目${failed.length ? `，${failed.length} 项失败` : ''}`);
            else this.toast('导入失败，检查素材是否完整');
        });
    };

    handleExport = () => {
        const {items, selected} = this.state;
        const picked = items.filter(item => selected.includes(item.id));
        if (!picked.length) return;
        const fileNameOf = item => item.fileName || `${item.name}.${item.ext}`;
        if (picked.length === 1) {
            const [item] = picked;
            downloadBlob(fileNameOf(item), item.blob);
            this.toast('已导出 1 项');
            return;
        }
        this.setState({busy: '正在打包导出…'});
        getJSZip()
            .then(JSZip => {
                const zip = new JSZip();
                const used = new Set();
                picked.forEach(item => {
                    let name = fileNameOf(item);
                    while (used.has(name)) name = `_${name}`;
                    used.add(name);
                    zip.file(name, item.blob);
                });
                return zip.generateAsync({type: 'blob', compression: 'STORE'});
            })
            .then(blob => {
                downloadBlob(`素材导出-${picked.length}项.zip`, blob);
                this.setState({busy: null});
                this.toast(`已导出 ${picked.length} 项`);
            })
            .catch(error => {
                console.error(error);
                this.setState({busy: null});
                this.toast('导出失败');
            });
    };

    handleDelete = () => {
        if (!this.state.confirmDelete) {
            this.setState({confirmDelete: true});
            return;
        }
        const ids = this.state.selected.slice();
        removeMany(ids).then(() => {
            this.setState({selected: [], confirmDelete: false});
            this.loadItems();
            this.toast(`已从素材库移除 ${ids.length} 项`);
        });
    };

    visibleItems () {
        const {items, query, filter} = this.state;
        const keyword = query.trim().toLowerCase();
        return items.filter(item => {
            if (filter !== 'all' && item.kind !== filter) return false;
            if (!keyword) return true;
            return `${item.name} ${item.fileName || ''} ${item.folder || ''}`
                .toLowerCase().includes(keyword);
        });
    }

    renderItem (item) {
        const {selected} = this.state;
        const isSelected = selected.includes(item.id);
        const thumb = this.thumbUrls.get(item.id);
        const meta = item.kind === 'sprite' ?
            `${KIND_LABEL.sprite}${item.meta && item.meta.costumes ? ` · ${item.meta.costumes} 造型` : ''}` :
            `${KIND_LABEL[item.kind] || ''}${item.ext ? ` · ${item.ext.toUpperCase()}` : ''}`;
        return (
            <button
                key={item.id}
                type="button"
                className={classNames(styles.card, {[styles.cardSelected]: isSelected})}
                title={`${item.name}${item.folder ? ` · ${item.folder}` : ''}\n双击直接导入项目`}
                onClick={() => this.handleToggle(item.id)}
                onDoubleClick={() => {
                    this.setState({selected: [item.id]}, this.handleImport);
                }}
            >
                <span className={styles.thumb}>
                    {thumb && !this.state.brokenThumbs[item.id] ? (
                        <img
                            alt=""
                            draggable={false}
                            src={thumb}
                            onError={() => this.handleThumbError(item.id)}
                        />
                    ) : (
                        <span className={styles.thumbFallback}>
                            {item.kind === 'sound' ? <Music2 size={22} /> : <ImageIcon size={22} />}
                        </span>
                    )}
                    <span className={styles.check}>{isSelected ? <Check size={12} /> : null}</span>
                </span>
                <span className={styles.cardName}>{item.name}</span>
                <span className={styles.cardMeta}>
                    {meta}
                    <em>{formatSize(item.size)}</em>
                </span>
            </button>
        );
    }

    render () {
        const {items, selected, query, filter, busy, progress, toast, confirmDelete,
            dragging, unavailable, importMode} = this.state;
        const visible = this.visibleItems();
        const selectedCount = selected.length;
        return (
            <Modal
                className={styles.modalContent}
                contentLabel="素材管理"
                height={610}
                id="steAssetsModal"
                maximizable
                minHeight={420}
                minWidth={560}
                resizable
                width={920}
                onRequestClose={this.props.onClose}
            >
                <div
                    className={classNames(styles.body, {[styles.dragOver]: dragging})}
                    onDragEnter={this.handleDragEnter}
                    onDragLeave={this.handleDragLeave}
                    onDragOver={this.handleDragOver}
                    onDrop={this.handleDrop}
                >
                    <div className={styles.toolbar}>
                        <button
                            type="button"
                            className={styles.toolButton}
                            onClick={this.handlePickFolder}
                        >
                            <FolderPlus size={15} />
                            导入文件夹
                        </button>
                        <button
                            type="button"
                            className={styles.toolButton}
                            onClick={this.handlePickZip}
                        >
                            <FileArchive size={15} />
                            导入 ZIP
                        </button>
                        <span className={styles.toolDivider} />
                        <div className={styles.search}>
                            <Search
                                className={styles.searchIcon}
                                size={14}
                            />
                            <input
                                className={styles.searchInput}
                                placeholder="搜索名字或文件夹"
                                type="search"
                                value={query}
                                onChange={e => this.setState({query: e.target.value})}
                            />
                            {query ? (
                                <button
                                    aria-label="清空搜索"
                                    className={styles.searchClear}
                                    type="button"
                                    onClick={() => this.setState({query: ''})}
                                >
                                    <X size={12} />
                                </button>
                            ) : null}
                        </div>
                        <div className={styles.filters}>
                            {FILTERS.map(entry => (
                                <button
                                    key={entry.id}
                                    type="button"
                                    className={classNames(styles.filter, {
                                        [styles.filterActive]: filter === entry.id
                                    })}
                                    onClick={() => this.setState({filter: entry.id})}
                                >
                                    {entry.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className={styles.selectionBar}>
                        <span className={styles.count}>
                            共 {items.length} 项
                            {selectedCount ? ` · 已选 ${selectedCount} 项` : ''}
                        </span>
                        <button
                            type="button"
                            className={styles.linkButton}
                            onClick={this.handleSelectAll}
                        >
                            全选当前
                        </button>
                        <button
                            type="button"
                            className={styles.linkButton}
                            disabled={!selectedCount}
                            onClick={this.handleClearSelection}
                        >
                            清空选择
                        </button>
                        <span className={styles.hint}>
                            {unavailable ?
                                '本地素材库不可用（浏览器禁用了 IndexedDB）' :
                                '把文件夹或 ZIP 拖进来，也可以直接用上面的按钮'}
                        </span>
                    </div>

                    <div className={styles.gridWrap}>
                        {visible.length ? (
                            <div className={styles.grid}>
                                {visible.map(item => this.renderItem(item))}
                            </div>
                        ) : (
                            <div className={styles.empty}>
                                <FolderPlus size={30} />
                                <p className={styles.emptyTitle}>
                                    {items.length ? '这里没有匹配的素材' : '素材库还是空的'}
                                </p>
                                <p className={styles.emptyText}>
                                    {items.length ?
                                        '换一个关键词，或把筛选切回「全部」。' :
                                        '导入文件夹或 ZIP，里面可以是角色（.sprite3）、' +
                                        '整包工程（.sb3，会拆成一个个角色）、PNG / SVG 图片和音频。'}
                                </p>
                            </div>
                        )}
                        {busy ? (
                            <div className={styles.busy}>
                                <Loader2
                                    className={styles.spinner}
                                    size={16}
                                />
                                {busy}
                                <span className={styles.busyBar}>
                                    <i style={{width: `${progress}%`}} />
                                </span>
                            </div>
                        ) : null}
                    </div>

                    <div className={styles.footer}>
                        <div className={styles.footerLeft}>
                            {confirmDelete ? (
                                <span className={styles.confirm}>
                                    删除 {selectedCount} 项？素材库里的原文件会一起消失。
                                </span>
                            ) : (
                                <span className={styles.status}>
                                    {toast || `已选 ${selectedCount} 项`}
                                </span>
                            )}
                        </div>
                        <div className={styles.footerActions}>
                            {confirmDelete ? (
                                <React.Fragment>
                                    <button
                                        type="button"
                                        className={styles.toolButton}
                                        onClick={() => this.setState({confirmDelete: false})}
                                    >
                                        取消
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.dangerButton}
                                        onClick={this.handleDelete}
                                    >
                                        确认删除
                                    </button>
                                </React.Fragment>
                            ) : (
                                <React.Fragment>
                                    <select
                                        aria-label="图片导入方式"
                                        className={styles.modeSelect}
                                        value={importMode}
                                        onChange={this.handleModeChange}
                                    >
                                        <option value="sprite">图片建立为新角色</option>
                                        <option value="costume">图片作为当前角色造型</option>
                                    </select>
                                    <button
                                        type="button"
                                        className={styles.toolButton}
                                        disabled={!selectedCount || Boolean(busy)}
                                        onClick={this.handleExport}
                                    >
                                        <Download size={14} />
                                        导出
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.toolButton}
                                        disabled={!selectedCount || Boolean(busy)}
                                        onClick={this.handleDelete}
                                    >
                                        <Trash2 size={14} />
                                        删除
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.primaryButton}
                                        disabled={!selectedCount || Boolean(busy)}
                                        onClick={this.handleImport}
                                    >
                                        导入到项目{selectedCount ? `（${selectedCount}）` : ''}
                                    </button>
                                </React.Fragment>
                            )}
                        </div>
                    </div>

                    <input
                        ref={this.setFolderInput}
                        className={styles.fileInput}
                        type="file"
                        onChange={this.handleFileInput}
                    />
                    <input
                        ref={this.setZipInput}
                        accept=".zip,.sb3,.sprite3,.png,.jpg,.jpeg,.webp,.gif,.bmp,.svg"
                        className={styles.fileInput}
                        type="file"
                        multiple
                        onChange={this.handleFileInput}
                    />
                </div>
            </Modal>
        );
    }
}

SteAssetManager.propTypes = {
    onClose: PropTypes.func,
    visible: PropTypes.bool,
    vm: PropTypes.instanceOf(VM).isRequired
};

SteAssetManager.defaultProps = {
    onClose: () => {},
    visible: false
};

export default SteAssetManager;
