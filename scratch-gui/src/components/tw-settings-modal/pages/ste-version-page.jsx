import PropTypes from 'prop-types';
import React from 'react';

import pageStyles from './ste-version-page.css';
import styles from '../settings-modal.css';
import {STE_CHANNEL, STE_CHANNEL_EN, STE_VERSION} from '../../../lib/ste-version';
import AppLogo from './ste-app-logo.jsx';

/*
   版本页
   ---------------------------------------------------------------------------
   只讲「现在装的是哪一版」，不再罗列历代版本：一张深色身份卡（标志 + 名字 +
   一句话），右边写明版本与渠道；下面两块小卡交代运行内核与许可证，末尾一句
   免责说明。
   颜色刻意走中性炭黑 + 细描边，不用渐变光晕和霓虹；名字与版本的字重差拉大，
   让一眼就能读到版本号。
*/

const MetaCard = ({label, value}) => (
    <article className={pageStyles.metaCard}>
        <span className={pageStyles.metaLabel}>{label}</span>
        <span className={pageStyles.metaValue}>{value}</span>
    </article>
);

MetaCard.propTypes = {
    label: PropTypes.string.isRequired,
    value: PropTypes.string.isRequired
};

const SteVersionPage = () => (
    <div className={`${styles.body} ${pageStyles.root}`}>
        <section className={pageStyles.hero}>
            <div className={pageStyles.glare} />
            <div className={pageStyles.heroInner}>
                <div className={pageStyles.identity}>
                    <AppLogo />
                    <div className={pageStyles.names}>
                        <h2 className={pageStyles.appName}>Start Editor</h2>
                        <p className={pageStyles.slogan}>星之所向，皆是星辰</p>
                    </div>
                </div>

                <div className={pageStyles.versionBlock}>
                    <div className={pageStyles.versionHead}>
                        <span className={pageStyles.versionLabel}>编辑器版本</span>
                        <span className={pageStyles.currentBadge}>当前安装</span>
                    </div>
                    <div className={pageStyles.versionLines}>
                        <span className={pageStyles.versionChannel}>
                            {STE_CHANNEL_EN} {STE_VERSION}
                        </span>
                        <span className={pageStyles.versionChannelCn}>{STE_CHANNEL}</span>
                    </div>
                    <p className={pageStyles.versionHint}>
                        反馈问题时可以附上此版本号，便于定位问题。
                    </p>
                </div>
            </div>
        </section>

        <div className={pageStyles.metaGrid}>
            <MetaCard
                label="运行内核"
                value="TurboWarp"
            />
            <MetaCard
                label="开源许可"
                value="GPL-3.0"
            />
        </div>

        <p className={pageStyles.footnote}>
            Start Editor 是开源项目，非 Scratch 官方产品。
        </p>
    </div>
);

export default SteVersionPage;
