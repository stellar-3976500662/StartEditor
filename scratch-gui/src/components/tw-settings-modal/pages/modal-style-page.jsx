import PropTypes from 'prop-types';
import React, {useCallback, useEffect, useState} from 'react';
import {intlShape} from 'react-intl';
import {Settings as SettingsIcon} from 'lucide-react';

import pageStyles from './modal-style-page.css';
import styles from '../settings-modal.css';
import StylePreview from '../style-preview.jsx';
import {STYLE_GROUPS} from '../../../lib/mw-style-settings';
import {
    MODAL_STYLE_LIMITS,
    getModalStyle,
    setModalStyle,
    resetModalStyle,
    subscribeModalStyle,
    modalShadowCss
} from '../../../lib/mw-modal-style';

/*
   弹窗样式
   ---------------------------------------------------------------------------
   一页只做一件事：把「窗口长什么样」和「按钮长什么样」拆开。
     · 窗口样式（MistWarp / macOS / Windows 10）只换按钮
     · 圆角、标题栏厚度、按钮在哪边、标题怎么对齐，都在下面四档里调
   所有改动写进一张全局样式表，设置窗口自己也吃这套规则 —— 拖滑条时
   眼前的窗口会跟着变，等于自带一块实时预览。
*/

const WINDOW_STYLE_GROUP = STYLE_GROUPS.find(group => group.id === 'window-style');

const WINDOW_STYLES = [
    {value: 'mistwarp', label: 'MistWarp'},
    {value: 'macos', label: 'macOS'},
    {value: 'windows10', label: 'Windows 10'}
];

const getWindowStyleCss = value => {
    if (!WINDOW_STYLE_GROUP) return null;
    const option = WINDOW_STYLE_GROUP.options.find(item => item.value === value);
    return option ? option.css : null;
};

const BUTTON_SIDES = [
    {value: 'left', label: '靠左'},
    {value: 'right', label: '靠右'}
];

const TITLE_ALIGNS = [
    {value: 'left', label: '靠左'},
    {value: 'center', label: '居中'},
    {value: 'right', label: '靠右'}
];

const SIDE_LABELS = {left: '靠左', right: '靠右'};
const ALIGN_LABELS = {left: '靠左', center: '居中', right: '靠右'};

const PreviewControls = ({variant, barHeight}) => (
    <span
        className={pageStyles.previewControls}
        data-variant={variant}
    >
        <i className={`${pageStyles.previewBtn} ${pageStyles.previewBtnClose}`}>×</i>
        <i
            className={`${pageStyles.previewBtn} ${pageStyles.previewBtnMin}`}
            style={variant === 'windows10' ? {height: `${barHeight}px`} : null}
        >–</i>
        <i
            className={`${pageStyles.previewBtn} ${pageStyles.previewBtnMax}`}
            style={variant === 'windows10' ? {height: `${barHeight}px`} : null}
        >□</i>
    </span>
);
PreviewControls.propTypes = {
    variant: PropTypes.string,
    barHeight: PropTypes.number
};

const Segmented = ({label, hint, options, value, onChange}) => {
    const index = Math.max(0, options.findIndex(option => option.value === value));
    return (
        <div className={pageStyles.field}>
            <div className={pageStyles.fieldHead}>
                <span className={pageStyles.fieldLabel}>{label}</span>
                {hint && <span className={pageStyles.fieldHint}>{hint}</span>}
            </div>
            <div
                className={pageStyles.segmented}
                style={{
                    '--se-count': options.length,
                    '--se-index': index
                }}
            >
                <span
                    aria-hidden="true"
                    className={pageStyles.segmentedThumb}
                />
                {options.map(option => (
                    <button
                        key={option.value}
                        className={`${pageStyles.segment} ${
                            option.value === value ? pageStyles.segmentActive : ''
                        }`}
                        type="button"
                        onClick={() => onChange(option.value)}
                    >
                        {option.label}
                    </button>
                ))}
            </div>
        </div>
    );
};
Segmented.propTypes = {
    label: PropTypes.string.isRequired,
    hint: PropTypes.string,
    options: PropTypes.arrayOf(PropTypes.shape({
        value: PropTypes.string.isRequired,
        label: PropTypes.string.isRequired
    })).isRequired,
    value: PropTypes.string.isRequired,
    onChange: PropTypes.func.isRequired
};

const Slider = ({label, hint, min, max, value, suffix, onChange}) => (
    <div className={pageStyles.field}>
        <div className={pageStyles.fieldHead}>
            <span className={pageStyles.fieldLabel}>{label}</span>
            <span className={pageStyles.fieldValue}>
                <b>{value}</b>
                {suffix}
            </span>
        </div>
        <input
            aria-label={label}
            className={pageStyles.slider}
            max={max}
            min={min}
            step="1"
            type="range"
            value={value}
            onChange={onChange}
        />
        <div className={pageStyles.scale}>
            {hint && <span>{hint}</span>}
            <span>{min} – {max}{suffix}</span>
        </div>
    </div>
);
Slider.propTypes = {
    label: PropTypes.string.isRequired,
    hint: PropTypes.string,
    min: PropTypes.number.isRequired,
    max: PropTypes.number.isRequired,
    value: PropTypes.number.isRequired,
    suffix: PropTypes.string,
    onChange: PropTypes.func.isRequired
};

const ModalStylePage = ({windowStyle, onWindowStyleChange, intl}) => {
    const [style, setStyle] = useState(() => getModalStyle());

    useEffect(() => subscribeModalStyle(setStyle), []);

    const update = useCallback(patch => {
        setStyle(setModalStyle(patch));
    }, []);

    const handleReset = useCallback(() => {
        setStyle(resetModalStyle());
    }, []);

    const buttonsLeft = style.buttons === 'left';
    const controls = <PreviewControls barHeight={style.barHeight} variant={windowStyle} />;
    const titleStyle = {
        textAlign: style.titleAlign,
        // 标题里现在有图标，光靠 text-align 推不动，得配 justify-content
        justifyContent: style.titleAlign === 'right' ? 'flex-end' :
            (style.titleAlign === 'center' ? 'center' : 'flex-start')
    };
    if (style.titleAlign === 'center') {
        Object.assign(titleStyle, {
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: '50%',
            width: '62%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            transform: 'translateX(-50%)'
        });
    }

    return (
        <div className={`${styles.body} ${pageStyles.root}`}>
            <header className={pageStyles.pageHead}>
                <div>
                    <span className={pageStyles.kicker}>MODAL APPEARANCE</span>
                    <h2 className={pageStyles.title}>弹窗样式</h2>
                    <p className={pageStyles.lead}>
                        编辑器里所有浮窗的外形都在这一页：圆角、顶部栏厚度、描边、
                        投影，还有按钮与名字靠哪边。窗口样式只负责按钮的样子，
                        不会动角，也不会挪按钮。
                    </p>
                </div>
                <button
                    className={pageStyles.reset}
                    type="button"
                    onClick={handleReset}
                >
                    恢复默认
                </button>
            </header>

            <div className={pageStyles.previewPanel}>
                <div className={pageStyles.previewStage}>
                    <div
                        className={pageStyles.previewWindow}
                        style={{
                            borderRadius: `${style.radius}px`,
                            borderWidth: `${style.borderWidth}px`,
                            borderStyle: style.borderWidth > 0 ? 'solid' : 'none',
                            boxShadow: modalShadowCss(style.shadow)
                        }}
                    >
                        <div
                            className={pageStyles.previewBar}
                            style={{
                                height: `${style.barHeight}px`,
                                justifyContent: style.titleAlign === 'center' ?
                                    (buttonsLeft ? 'flex-start' : 'flex-end') : 'flex-start'
                            }}
                        >
                            {buttonsLeft && controls}
                            <span
                                className={pageStyles.previewTitle}
                                style={titleStyle}
                            >
                                <SettingsIcon
                                    className={pageStyles.previewTitleIcon}
                                    size={14}
                                    strokeWidth={2}
                                />
                                <span className={pageStyles.previewTitleText}>窗口标题</span>
                            </span>
                            {!buttonsLeft && controls}
                        </div>
                        <div
                            className={pageStyles.previewBody}
                            style={{
                                borderBottomLeftRadius: `${style.radius}px`,
                                borderBottomRightRadius: `${style.radius}px`
                            }}
                        >
                            <span
                                className={pageStyles.previewLine}
                                style={{width: '42%'}}
                            />
                            <span
                                className={pageStyles.previewLine}
                                style={{width: '78%'}}
                            />
                            <div className={pageStyles.previewActions}>
                                <span className={`${pageStyles.previewPill} ${pageStyles.previewGhost}`}>
                                    取消
                                </span>
                                <span className={`${pageStyles.previewPill} ${pageStyles.previewPrimary}`}>
                                    确定
                                </span>
                            </div>
                        </div>
                    </div>
                </div>
                <div className={pageStyles.readout}>
                    <span>圆角 <b>{style.radius}</b> px</span>
                    <span>顶部栏 <b>{style.barHeight}</b> px</span>
                    <span>描边 <b>{style.borderWidth}</b> px</span>
                    <span>阴影 <b>{style.shadow}</b>%</span>
                    <span>按钮 <b>{SIDE_LABELS[style.buttons]}</b></span>
                    <span>标题 <b>{ALIGN_LABELS[style.titleAlign]}</b></span>
                </div>
            </div>

            <section className={pageStyles.block}>
                <div className={pageStyles.blockHead}>
                    <span className={pageStyles.blockIndex}>01</span>
                    <h3 className={pageStyles.blockTitle}>窗口样式</h3>
                    <span className={pageStyles.blockHint}>只换按钮</span>
                </div>
                <div className={pageStyles.styleGrid}>
                    {WINDOW_STYLES.map(option => (
                        <button
                            key={option.value}
                            className={`${pageStyles.styleCard} ${
                                windowStyle === option.value ? pageStyles.styleCardSelected : ''
                            }`}
                            type="button"
                            onClick={() => onWindowStyleChange(option.value)}
                        >
                            <span className={pageStyles.styleCardPreview}>
                                <StylePreview
                                    css={getWindowStyleCss(option.value)}
                                    fill
                                    intl={intl}
                                    type="bar"
                                    variant={option.value}
                                />
                            </span>
                            <span className={pageStyles.styleCardLabel}>{option.label}</span>
                        </button>
                    ))}
                </div>
            </section>

            <section className={pageStyles.block}>
                <div className={pageStyles.blockHead}>
                    <span className={pageStyles.blockIndex}>02</span>
                    <h3 className={pageStyles.blockTitle}>外形</h3>
                    <span className={pageStyles.blockHint}>拖动即时生效</span>
                </div>
                <Slider
                    hint="直角"
                    label="窗口圆角"
                    max={MODAL_STYLE_LIMITS.radius[1]}
                    min={MODAL_STYLE_LIMITS.radius[0]}
                    suffix=" px"
                    value={style.radius}
                    onChange={event => update({radius: Number(event.target.value)})}
                />
                <Slider
                    hint="薄"
                    label="顶部栏宽度"
                    max={MODAL_STYLE_LIMITS.barHeight[1]}
                    min={MODAL_STYLE_LIMITS.barHeight[0]}
                    suffix=" px"
                    value={style.barHeight}
                    onChange={event => update({barHeight: Number(event.target.value)})}
                />
                <Slider
                    hint="无描边"
                    label="描边粗细"
                    max={MODAL_STYLE_LIMITS.borderWidth[1]}
                    min={MODAL_STYLE_LIMITS.borderWidth[0]}
                    suffix=" px"
                    value={style.borderWidth}
                    onChange={event => update({borderWidth: Number(event.target.value)})}
                />
                <Slider
                    hint="压平"
                    label="阴影强度"
                    max={MODAL_STYLE_LIMITS.shadow[1]}
                    min={MODAL_STYLE_LIMITS.shadow[0]}
                    suffix="%"
                    value={style.shadow}
                    onChange={event => update({shadow: Number(event.target.value)})}
                />
            </section>

            <section className={pageStyles.block}>
                <div className={pageStyles.blockHead}>
                    <span className={pageStyles.blockIndex}>03</span>
                    <h3 className={pageStyles.blockTitle}>排列</h3>
                    <span className={pageStyles.blockHint}>按钮与名字的位置</span>
                </div>
                <Segmented
                    hint="关闭、最小化这一组"
                    label="按钮靠哪边"
                    options={BUTTON_SIDES}
                    value={style.buttons}
                    onChange={value => update({buttons: value})}
                />
                <Segmented
                    hint="窗口标题"
                    label="名字靠哪边"
                    options={TITLE_ALIGNS}
                    value={style.titleAlign}
                    onChange={value => update({titleAlign: value})}
                />
            </section>

            <p className={pageStyles.footnote}>
                设置立即生效并保存在本机；这里改的是编辑器内所有浮窗，不影响系统窗口。
            </p>
        </div>
    );
};

ModalStylePage.propTypes = {
    windowStyle: PropTypes.string,
    onWindowStyleChange: PropTypes.func,
    intl: intlShape
};

export default ModalStylePage;
