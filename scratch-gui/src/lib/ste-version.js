/*
   版本号的唯一来源（GUI 侧）
   ---------------------------------------------------------------------------
   GUI 里不要再写死 "1.0.1" 这种字面量：DOCK 角标、设置里的版本页、.star 清单
   都从这里取。桌面端真正的包版本在 desktop/package.json，发版时两处一起改；
   两者不一致会让人看不出版本，所以构建前先对一眼。
*/

const STE_VERSION = '1.0.1';
const STE_CHANNEL = '先锋测试版';
const STE_CHANNEL_EN = 'BETA';

export {STE_VERSION, STE_CHANNEL, STE_CHANNEL_EN};
