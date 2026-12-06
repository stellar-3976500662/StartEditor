/**
 * Custom theme management for Bilup
 * Handles creation, storage, and management of user-defined themes including custom gradients and accents
 */

import defaultsDeep from 'lodash.defaultsdeep';
import * as blocksThree from './blocks/three.js';
import * as blocksHighContrast from './blocks/high-contrast.js';
import * as blocksDark from './blocks/dark.js';
import {Theme, GUI_MAP} from './index.js';
import {getItem as getStorageItem} from '../utils/safe-storage.js';
import {mergeStoredAppearance} from './appearance.js';

const CUSTOM_THEMES_STORAGE_KEY = 'tw:custom-themes';
const MAX_CUSTOM_THEMES = 50; // Reasonable limit to prevent storage issues

/**
 * 按顶层分隔符切分字符串，忽略括号内部的同名分隔符。
 * CSS 里 color-mix(in srgb, #fff 80%, transparent) 自带逗号，
 * 直接 split(',') 会把一个色标切成三段。
 * @param {string} str - 待切分字符串
 * @param {string} [separator] - 分隔符，默认逗号
 * @returns {Array<string>} 切分并去空白后的片段
 */
const splitTopLevel = (str, separator = ',') => {
    const parts = [];
    let depth = 0;
    let current = '';
    for (let i = 0; i < str.length; i++) {
        const char = str[i];
        if (char === '(') depth++;
        else if (char === ')') depth--;
        if (char === separator && depth === 0) {
            parts.push(current);
            current = '';
        } else {
            current += char;
        }
    }
    parts.push(current);
    return parts
        .map(part => part.trim())
        .filter(part => part.length > 0);
};

/**
 * 把 rgb 分量转成 6 位 hex。
 * @param {number} r - 红
 * @param {number} g - 绿
 * @param {number} b - 蓝
 * @returns {string} #rrggbb
 */
const rgbComponentsToHex = (r, g, b) => `#${[r, g, b].map(value => {
    const num = Math.min(255, Math.max(0, Math.round(Number(value) || 0)));
    return num.toString(16).padStart(2, '0');
}).join('')}`;

/**
 * 解析单个颜色表达式，返回 hex 形式的颜色。
 * 支持 #hex / rgb() / rgba() / oklab() / color-mix(in srgb, C P%, transparent)。
 * @param {string} expression - 颜色表达式
 * @param {Function} [oklabToRgbFn] - 可选的 oklab → rgb 转换函数
 * @returns {string|null} hex 颜色，无法识别时返回 null
 */
const parseColorExpression = (expression, oklabToRgbFn) => {
    const text = String(expression || '').trim();
    if (!text) return null;

    // color-mix(in srgb, <color> <alpha>%, transparent)
    // 注意：这里的百分比是颜色的**透明度**，不是色标位置。
    if (/^color-mix\s*\(/i.test(text)) {
        const inner = text.slice(text.indexOf('(') + 1, text.lastIndexOf(')'));
        const parts = splitTopLevel(inner);
        const colorPart = parts.find(part =>
            !/^in\s+/i.test(part) && part.toLowerCase() !== 'transparent');
        if (!colorPart) return null;
        // 剥掉尾部的不透明度百分比，剩下的才是真正的颜色
        const pureColor = colorPart.replace(/\s+[\d.]+%\s*$/, '').trim();
        return parseColorExpression(pureColor, oklabToRgbFn);
    }

    const rgbMatch = text.match(/^rgba?\s*\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    if (rgbMatch) {
        return rgbComponentsToHex(rgbMatch[1], rgbMatch[2], rgbMatch[3]);
    }

    const oklabMatch = text.match(
        /^oklab\s*\(\s*([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)/i
    );
    if (oklabMatch && typeof oklabToRgbFn === 'function') {
        const {r, g, b} = oklabToRgbFn(
            parseFloat(oklabMatch[1]),
            parseFloat(oklabMatch[2]),
            parseFloat(oklabMatch[3])
        );
        return rgbComponentsToHex(r, g, b);
    }

    const hexMatch = text.match(/^#([a-fA-F0-9]{3,8})$/);
    if (hexMatch) {
        const hex = text.toLowerCase();
        if (hex.length === 4) {
            return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
        }
        return hex;
    }

    return null;
};

/**
 * 把 oklab 颜色转成 sRGB 分量（0–255）。
 * 基于 Björn Ottosson 的参考实现。
 * @param {number} L - OKLab 的 L 分量
 * @param {number} a - OKLab 的 a 分量
 * @param {number} b - OKLab 的 b 分量
 * @returns {object} {r, g, b}
 */
const oklabToRgbComponents = (L, a, b) => {
    // OKLab → LMS
    const l_ = L + (0.3963377774 * a) + (0.2158037573 * b);
    const m_ = L - (0.1055613458 * a) - (0.0638541728 * b);
    const s_ = L - (0.0894841775 * a) - (1.2914855480 * b);

    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;

    // LMS → linear sRGB
    const r = (4.0767416621 * l) - (3.3077115913 * m) + (0.2309699292 * s);
    const g = (-1.2684380046 * l) + (2.6097574011 * m) - (0.3413193965 * s);
    const b2 = (-0.0041960863 * l) - (0.7034186147 * m) + (1.7076147010 * s);

    // linear → gamma
    const compand = x =>
        (x <= 0.0031308 ?
            12.92 * x :
            (1.055 * Math.pow(x, 1 / 2.4)) - 0.055);

    const clamp = v => Math.min(255, Math.max(0, Math.round(v * 255)));

    return {
        r: clamp(compand(r)),
        g: clamp(compand(g)),
        b: clamp(compand(b2))
    };
};

/**
 * Utility functions for custom gradients and accent creation
 */
class GradientUtils {
    /**
     * Create a linear gradient CSS string from color stops
     * @param {Array} colorStops - Array of {color: string, position: number} objects
     * @param {number} direction - Gradient direction in degrees (default: 90 for horizontal)
     * @returns {string} CSS linear-gradient string
     */
    static createLinearGradient (colorStops, direction = 90) {
        if (!Array.isArray(colorStops) || colorStops.length < 2) {
            throw new Error('At least 2 color stops are required');
        }

        const sortedStops = colorStops
            .sort((a, b) => a.position - b.position)
            .map(stop => `${stop.color} ${stop.position}%`);

        return `linear-gradient(${direction}deg, ${sortedStops.join(', ')})`;
    }

    /**
     * 把 CSS 渐变字符串解析回色标数组。
     *
     * 为什么不能只用正则硬抠：
     *   色标既可能是 `#ff6b6b 50%`，也可能是 `rgba(255,107,107,.8) 50%`，
     *   还可能是 `color-mix(in srgb, #ff6b6b 80%, transparent) 50%`。
     *   最后这种里的 `80%` 是**颜色自身的不透明度**，不是色标位置。
     *   早期实现用 `/(rgba?\(|#[0-9a-f]{3,8})\s*([\d.]+%?)/` 去抠，
     *   会把 80% 当成位置写回去 —— 于是"渐变保存后再进入"色标位置全错，
     *   整条渐变塌成一块颜色。
     * 这里按 CSS 语法分层拆：先按顶层逗号切色标 → 再取"末尾百分比"当位置
     * → 颜色表达式单独解析。
     *
     * @param {string} cssGradient - 形如 linear-gradient(90deg, #fff 0%, #000 100%)
     * @param {Function} [oklabToRgb] - 可选的 oklab → rgb 转换函数
     * @returns {object|null} {direction, stops:[{color, position}]}，无法解析时返回 null
     */
    static parseGradientStops (cssGradient, oklabToRgbFn) {
        if (typeof cssGradient !== 'string' || !cssGradient.trim()) return null;

        const convertOklab = typeof oklabToRgbFn === 'function' ? oklabToRgbFn : oklabToRgbComponents;

        const fnMatch = cssGradient.trim().match(/^([a-z-]+)\s*\(([\s\S]*)\)\s*$/i);
        if (!fnMatch) return null;

        const fnName = fnMatch[1].toLowerCase();
        if (fnName !== 'linear-gradient' && fnName !== 'repeating-linear-gradient') {
            return null;
        }

        const args = splitTopLevel(fnMatch[2]);
        if (!args.length) return null;

        let direction = 90;
        let stopParts = args;

        const degMatch = args[0].match(/^(-?[\d.]+)deg$/i);
        if (degMatch) {
            direction = parseFloat(degMatch[1]);
            stopParts = args.slice(1);
        }

        const stops = [];
        stopParts.forEach((part, index) => {
            // 色标末尾的百分比 = 位置
            const posMatch = part.match(/([\d.]+)%\s*$/);
            let position = null;
            let colorExpression = part;

            if (posMatch) {
                position = parseFloat(posMatch[1]);
                colorExpression = part.slice(0, posMatch.index).trim();
            }

            const color = parseColorExpression(colorExpression, convertOklab);
            if (!color) return;

            if (position === null) {
                position = stopParts.length > 1 ? (index / (stopParts.length - 1)) * 100 : 0;
            }
            stops.push({color, position});
        });

        if (!stops.length) return null;

        stops.sort((a, b) => a.position - b.position);
        return {direction, stops};
    }

    /**
     * Convert a color to an RGBA-ish value with the given opacity.
     *
     * ⚠ 不要再用"substr 抠 6 位 hex"的老写法：调用方传进来的 primaryColor 文档写着
     *   "hex, rgb, hsl, etc."，只要它不是 6 位 hex（#abc / #rrggbbaa / rgb() / hsl()），
     *   老写法会算出 rgba(107, 9, NaN, 0.35) 这种非法值。而它生成的是
     *   --looks-transparent / --looks-light-transparent 等 CSS 变量 ——
     *   变量一旦非法，所有 var(--looks-transparent) 的地方（侧栏选中底框、
     *   精灵选中光晕、find-bar 聚焦环……）都会静默变透明，表现为"状态色消失"。
     * 用 color-mix 让浏览器解析颜色，任何合法颜色表达式都成立；
     * 对 6 位 hex 来说结果与 rgba(r,g,b,a) 完全等价，不会改变既有观感。
     * @param {string} color - 任意合法 CSS 颜色（hex / rgb() / hsl() / 具名色）
     * @param {number} opacity - Opacity value (0-1)
     * @returns {string} color-mix 表达式
     */
    static hexToRgba (color, opacity = 1) {
        return `color-mix(in srgb, ${color} ${Math.round(opacity * 100)}%, transparent)`;
    }

    /**
     * Convert hex to HSL
     * @param {string} hex - Hex color string
     * @returns {object} HSL object {h, s, l}
     */
    static hexToHsl (hex) {
        const r = parseInt(hex.slice(1, 3), 16) / 255;
        const g = parseInt(hex.slice(3, 5), 16) / 255;
        const b = parseInt(hex.slice(5, 7), 16) / 255;

        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        let h; let s; const l = (max + min) / 2;

        if (max === min) {
            h = s = 0; // achromatic
        } else {
            const d = max - min;
            s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
            switch (max) {
            case r: h = ((g - b) / d) + (g < b ? 6 : 0); break;
            case g: h = ((b - r) / d) + 2; break;
            case b: h = ((r - g) / d) + 4; break;
            }
            h /= 6;
        }

        return {
            h: Math.round(h * 360),
            s: Math.round(s * 100),
            l: Math.round(l * 100)
        };
    }

    /**
     * Convert HSL to hex
     * @param {number} h - Hue (0-360)
     * @param {number} s - Saturation (0-100)
     * @param {number} l - Lightness (0-100)
     * @returns {string} Hex color string
     */
    static hslToHex (h, s, l) {
        h /= 360;
        s /= 100;
        l /= 100;

        const hue2rgb = (p, q, t) => {
            if (t < 0) t += 1;
            if (t > 1) t -= 1;
            if (t < 1 / 6) return p + (((q - p) * 6) * t);
            if (t < 1 / 2) return q;
            if (t < 2 / 3) return p + (((q - p) * ((2 / 3) - t)) * 6);
            return p;
        };

        let r; let g; let b;
        if (s === 0) {
            r = g = b = l; // achromatic
        } else {
            const q = l < 0.5 ? l * (1 + s) : l + s - (l * s);
            const p = (2 * l) - q;
            r = hue2rgb(p, q, h + (1 / 3));
            g = hue2rgb(p, q, h);
            b = hue2rgb(p, q, h - (1 / 3));
        }

        const toHex = c => {
            const hex = Math.round(c * 255).toString(16);
            return hex.length === 1 ? `0${hex}` : hex;
        };

        return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    }

    /**
     * Lighten a color by percentage
     * @param {string} hex - Hex color string
     * @param {number} percent - Percentage to lighten (0-100)
     * @returns {string} Lightened hex color
     */
    static lightenColor (hex, percent) {
        const hsl = this.hexToHsl(hex);
        hsl.l = Math.min(100, hsl.l + percent);
        return this.hslToHex(hsl.h, hsl.s, hsl.l);
    }

    /**
     * Darken a color by percentage
     * @param {string} hex - Hex color string
     * @param {number} percent - Percentage to darken (0-100)
     * @returns {string} Darkened hex color
     */
    static darkenColor (hex, percent) {
        const hsl = this.hexToHsl(hex);
        hsl.l = Math.max(0, hsl.l - percent);
        return this.hslToHex(hsl.h, hsl.s, hsl.l);
    }

    /**
     * Generate color variations for an accent theme
     * @param {string} baseColor - Base hex color
     * @returns {object} Color variations
     */
    static generateColorVariations (baseColor) {
        return {
            primary: baseColor,
            light: this.lightenColor(baseColor, 15),
            lighter: this.lightenColor(baseColor, 30),
            dark: this.darkenColor(baseColor, 15),
            darker: this.darkenColor(baseColor, 30),
            transparent: this.hexToRgba(baseColor, 0.35),
            lightTransparent: this.hexToRgba(baseColor, 0.15),
            mediumTransparent: this.hexToRgba(baseColor, 0.75)
        };
    }

    /**
     * Generate accent theme colors from a primary color
     * @param {string} primaryColor - Primary color (hex, rgb, hsl, etc.)
     * @param {object} options - Options for color generation
     * @returns {object} Generated accent colors
     */
    static generateAccentColors (primaryColor) {
        const variations = this.generateColorVariations(primaryColor);

        return {
            'motion-primary': variations.primary,
            'motion-primary-transparent': variations.mediumTransparent,
            'motion-tertiary': variations.dark,

            'looks-secondary': variations.primary,
            'looks-tertiary': variations.dark,
            'looks-transparent': variations.transparent,
            'looks-light-transparent': variations.lightTransparent,
            'looks-secondary-dark': variations.dark,

            'extensions-primary': variations.light,
            'extensions-tertiary': variations.lighter,
            'extensions-transparent': variations.transparent,
            'extensions-light': variations.lighter,

            'drop-highlight': variations.light
        };
    }

    /**
     * Create a custom gradient accent theme
     * @param {Array} colorStops - Gradient color stops
     * @param {string} primaryColor - Primary accent color
     * @param {object} options - Additional options
     * @returns {object} Custom accent theme object
     */
    static createGradientAccent (colorStops, primaryColor, options = {}) {
        const baseColors = this.generateAccentColors(primaryColor, options);

        // Create a version with reduced opacity for menu bar background
        const gradientStopsWithOpacity = colorStops.map(stop => ({
            color: this.hexToRgba(stop.color, 0.8),
            position: stop.position
        }));
        const gradientWithOpacity = this.createLinearGradient(gradientStopsWithOpacity, options.direction || 90);

        return {
            guiColors: {
                ...baseColors,
                'menu-bar-background-image': gradientWithOpacity
            },
            blockColors: {
                checkboxActiveBackground: primaryColor,
                checkboxActiveBorder: this.darkenColor(primaryColor, 10)
            }
        };
    }

    /**
     * Generate complementary colors for color harmonies
     * @param {string} baseColor - Base hex color
     * @returns {object} Complementary color schemes
     */
    static generateColorHarmonies (baseColor) {
        const hsl = this.hexToHsl(baseColor);

        const complementary = this.hslToHex((hsl.h + 180) % 360, hsl.s, hsl.l);
        const triadic1 = this.hslToHex((hsl.h + 120) % 360, hsl.s, hsl.l);
        const triadic2 = this.hslToHex((hsl.h + 240) % 360, hsl.s, hsl.l);
        const analogous1 = this.hslToHex((hsl.h + 30) % 360, hsl.s, hsl.l);
        const analogous2 = this.hslToHex((hsl.h - 30 + 360) % 360, hsl.s, hsl.l);

        return {
            complementary: [baseColor, complementary],
            triadic: [baseColor, triadic1, triadic2],
            analogous: [baseColor, analogous1, analogous2],
            monochromatic: [
                baseColor,
                this.lightenColor(baseColor, 20),
                this.darkenColor(baseColor, 20)
            ]
        };
    }

    /**
     * Generate gradient presets
     * @returns {Array} Array of gradient presets
     */
    static getGradientPresets () {
        return [
            {
                name: 'Sunset',
                colors: ['#ff6b6b', '#feca57', '#ff9ff3'],
                direction: 90
            },
            {
                name: 'Ocean',
                colors: ['#667eea', '#764ba2', '#6dd5ed'],
                direction: 45
            },
            {
                name: 'Forest',
                colors: ['#134e5e', '#71b280', '#a8e6cf'],
                direction: 135
            },
            {
                name: 'Purple Rain',
                colors: ['#667eea', '#764ba2', '#f093fb'],
                direction: 90
            },
            {
                name: 'Fire',
                colors: ['#ff416c', '#ff4b2b', '#ffb347'],
                direction: 45
            },
            {
                name: 'Aurora',
                colors: ['#00c9ff', '#92fe9d', '#a8e6cf'],
                direction: 90
            },
            {
                name: 'Space',
                colors: ['#2c3e50', '#4ca1af', '#c0392b'],
                direction: 180
            },
            {
                name: 'Cherry',
                colors: ['#eb3349', '#f45c43', '#ff8a80'],
                direction: 90
            }
        ];
    }

    /**
     * Create gradient from preset
     * @param {string} presetName - Name of the preset
     * @param {string} primaryColor - Primary color override (optional)
     * @returns {object} Gradient accent theme
     */
    static createPresetGradient (presetName, primaryColor = null) {
        const preset = this.getGradientPresets().find(p => p.name === presetName);
        if (!preset) {
            throw new Error(`Gradient preset "${presetName}" not found`);
        }

        const colorStops = preset.colors.map((color, index) => ({
            color: color,
            position: (index / (preset.colors.length - 1)) * 100
        }));

        const primary = primaryColor || preset.colors[0];

        return this.createGradientAccent(colorStops, primary, {
            direction: preset.direction
        });
    }
}

/**
 * CustomTheme class extends Theme with additional metadata
 */
class CustomTheme extends Theme {
    constructor (
        name, description, accent, gui, blocks, menuBarAlign, wallpaper, fonts, author = 'User',
        appearance = {}
    ) {
        // If accent is an object (custom gradient),
        // pass a default string to parent and store the custom accent separately
        const accentKey = typeof accent === 'object' ? 'red' : accent; // Default to 'red' as fallback
        super(accentKey, gui, blocks, menuBarAlign, wallpaper, fonts, null, appearance);

        /** @readonly */
        this.name = name;
        /** @readonly */
        this.description = description;
        /** @readonly */
        this.author = author;
        /** @readonly */
        this.createdAt = new Date().toISOString();
        /** @readonly */
        this.uuid = this.generateUUID();

        // Raw gradient data ({colors, direction}) becomes a full accent, same as import()
        const isGradientData = accent && typeof accent === 'object' && Array.isArray(accent.colors);
        const resolved = isGradientData ?
            GradientUtils.createGradientAccent(
                accent.colors,
                accent.colors[0] ? accent.colors[0].color : '#ff6b6b',
                {direction: accent.direction || '90'}
            ) :
            accent;
        this.customAccent = resolved && typeof resolved === 'object' && resolved.guiColors ? resolved : null;

        // Store the original accent data (either gradient format or full accent object)
        this.originalAccent = accent;

        // 预解析一次渐变色标并缓存住。
        // 导出时直接用这份结构化数据，不再去反解 CSS 字符串 ——
        // 反解路径对 color-mix() 这类带内嵌百分号的写法很脆弱，
        // 一旦把颜色自身的不透明度当成色标位置，保存后的渐变就会整体塌掉。
        this.gradientData = CustomTheme._extractGradientData(accent) ||
            CustomTheme._extractGradientData(resolved);
    }

    /**
     * 从 accent 数据里抽出 {colors, direction} 结构。
     * @param {object} accent - accent 数据，可能是 {colors,direction} 或完整 accent 对象
     * @returns {object|null} {colors:[{color,position}], direction} 或 null
     */
    static _extractGradientData (accent) {
        if (!accent || typeof accent !== 'object') return null;

        // 已经是渐变结构
        if (Array.isArray(accent.colors)) {
            const colors = accent.colors
                .filter(stop => stop && typeof stop.color === 'string')
                .map(stop => ({
                    color: stop.color,
                    position: typeof stop.position === 'number' ? stop.position : 0
                }));
            if (!colors.length) return null;
            return {
                colors,
                direction: (accent.direction !== undefined && accent.direction !== null) ?
                    String(accent.direction) : '90'
            };
        }

        // 完整 accent 对象 → 从 guiColors 的渐变背景图里解析
        const gradientImage = accent.guiColors && accent.guiColors['menu-bar-background-image'];
        if (typeof gradientImage !== 'string' || !gradientImage) return null;

        const parsed = GradientUtils.parseGradientStops(gradientImage);
        if (!parsed || !parsed.stops.length) return null;

        return {
            colors: parsed.stops.map(stop => ({
                color: stop.color,
                position: stop.position
            })),
            direction: parsed.direction.toString()
        };
    }

    generateUUID () {
        return `custom-theme-${Date.now()}-${Math.random().toString(36)
            .substr(2, 9)}`;
    }

    /**
     * Override getGuiColors to handle custom accent objects
     * @returns {object} GUI colors
     */
    getGuiColors () {
        if (this.customAccent) {
            // Get the base GUI colors directly without importing from index.js
            let baseGuiColors = {};

            try {
                baseGuiColors = GUI_MAP[this.gui].guiColors || {};
            } catch (e) {
                console.warn('Failed to load GUI theme modules:', e);
                // Fallback to basic colors if import fails
                baseGuiColors = {
                    'color-scheme': 'light',
                    'ui-primary': '#E5F0FF',
                    'text-primary': '#575E75'
                };
            }

            // For custom accents, use the custom accent object directly
            const mergedColors = defaultsDeep(
                {},
                this.customAccent.guiColors || {},
                baseGuiColors
            );

            return mergedColors;
        }

        // For standard accents, use the parent implementation
        return super.getGuiColors();
    }

    _getOptions () {
        return {
            ...super._getOptions(),
            accent: this.originalAccent || this.accent
        };
    }

    _create (options) {
        const theme = new CustomTheme(
            options.name,
            this.description,
            options.accent,
            options.gui,
            options.blocks,
            options.menuBarAlign,
            options.wallpaper,
            options.fonts,
            this.author,
            options.appearance
        );
        theme.createdAt = this.createdAt;
        return theme;
    }

    /**
     * Override getBlockColors to handle custom accent objects
     * @returns {object} Block colors
     */
    getBlockColors () {
        if (this.customAccent) {
            // Get base block colors directly without importing from index.js
            let baseGuiColors = {};
            let baseBlockColors = {};

            try {
                // Import block theme modules directly
                if (this.blocks === 'high-contrast') {
                    baseBlockColors = blocksHighContrast.blockColors || {};
                } else if (this.blocks === 'dark') {
                    baseBlockColors = blocksDark.blockColors || {};
                } else {
                    baseBlockColors = blocksThree.blockColors || {};
                }
 
                baseGuiColors = GUI_MAP[this.gui].blockColors || {};
            } catch (e) {
                console.warn('Failed to load block theme modules:', e);
                // Fallback to basic block colors if import fails
                baseBlockColors = {
                    motion: {primary: '#4C97FF', secondary: '#4280D7', tertiary: '#3373CC'},
                    looks: {primary: '#9966FF', secondary: '#855CD6', tertiary: '#774DCB'}
                };
            }

            // For custom accents, use the custom accent object directly
            const mergedColors = defaultsDeep(
                {},
                this.customAccent.blockColors || {},
                baseGuiColors,
                baseBlockColors
            );

            return mergedColors;
        }

        // For standard accents, use the parent implementation
        return super.getBlockColors();
    }

    /**
     * Export theme to JSON format
     * @returns {object} Theme data
     */
    export () {
        const accentExport = this._exportGradient();

        const menuBarForeground = this.customAccent && this.customAccent.guiColors &&
            this.customAccent.guiColors['menu-bar-foreground'];

        return {
            uuid: this.uuid,
            createdAt: this.createdAt,
            name: this.name,
            description: this.description,
            author: this.author,
            accent: accentExport || (typeof this.originalAccent === 'string' ? this.originalAccent : null),
            menuBarForeground: menuBarForeground || null,
            gui: this.gui,
            blocks: this.blocks,
            menuBarAlign: this.menuBarAlign,
            appearance: this.appearance,
            wallpaper: this.wallpaper || {url: '', opacity: 0.3, darkness: 0, gridVisible: true, history: []},
            fonts: this.fonts || {system: [], google: [], history: []}
        };
    }

    /**
     * Convert OKLab to sRGB (0–255)
     * Based on Björn Ottosson's reference implementation
     * @param {number} L OKLab L component
     * @param {number} a OKLab a component
     * @param {number} b OKLab b component
     * @returns {object} An object of {r, g, b}
     */
    oklabToRgb (L, a, b) {
        return oklabToRgbComponents(L, a, b);
    }

    
    /**
  * Export gradient accent to format
 * @returns {object} Gradient format
  */
    _exportGradient () {
        if (this.originalAccent && typeof this.originalAccent === 'object' &&
            Array.isArray(this.originalAccent.colors)) {
            return this.originalAccent;
        }

        // 构造时已经把渐变解析成结构化数据并缓存住，直接用这份缓存，
        // 保证"保存 → 重新进入 → 再保存"这条链路原样往返。
        if (this.gradientData) {
            return this.gradientData;
        }

        // Only ever derive the gradient from this theme's own stored colors.
        // Reading the live DOM here would export whatever theme is currently
        // applied and silently overwrite every other theme with it.
        const menuBarImage = (this.customAccent && this.customAccent.guiColors &&
            this.customAccent.guiColors['menu-bar-background-image']) || '';

        if (!menuBarImage) return null;

        // 用统一的 CSS 解析器反解色标。
        // 旧实现用正则直接抠 rgba()/hex，遇到 color-mix(in srgb, C 80%, transparent)
        // 会把 80% 当成色标位置写回去，导致保存后渐变位置全错。
        const parsed = GradientUtils.parseGradientStops(menuBarImage);
        if (!parsed || !parsed.stops.length) return null;

        return {
            colors: parsed.stops.map(stop => ({
                color: stop.color,
                position: stop.position
            })),
            direction: parsed.direction.toString()
        };
    }

    /**
     * Export standard accent to format
     * @param {string} accent - Standard accent color name
     * @returns {object} Standard accent format
     */
    _exportStandardAccent (accent) {
        return {
            type: 'standard',
            name: accent
        };
    }

    /**
     * Create CustomTheme from exported data
     * @param {object} data the inputted custom theme data
     * @returns {CustomTheme} the finished custom theme object
     */
    static import (data) {
        if (!data || typeof data !== 'object') {
            throw new Error('Invalid theme data');
        }

        if (!data.name || !data.gui || !data.blocks) {
            throw new Error('Missing required theme properties');
        }

        let accentToUse = data.accent;

        // Handle null/undefined accent - create a default accent
        if (!accentToUse) {
            accentToUse = {
                guiColors: GradientUtils.generateAccentColors('#ff6b6b')
            };
        } else if (accentToUse && typeof accentToUse === 'object' && Array.isArray(accentToUse.colors)) {
            // Check if accent is in gradient format (colors array)
            const colors = accentToUse.colors;
            const direction = accentToUse.direction || '90';
            const primaryColor = colors[0] ? colors[0].color : '#ff6b6b';
            accentToUse = GradientUtils.createGradientAccent(colors, primaryColor, {direction});
        }

        if (data.menuBarForeground && accentToUse && typeof accentToUse === 'object') {
            accentToUse = {
                ...accentToUse,
                guiColors: {
                    ...(accentToUse.guiColors || {}),
                    'menu-bar-foreground': data.menuBarForeground
                }
            };
        }

        const theme = new CustomTheme(
            data.name,
            data.description || '',
            accentToUse, // This will be the gradient object for custom themes
            data.gui,
            data.blocks,
            data.menuBarAlign,
            data.wallpaper,
            data.fonts,
            data.author || 'Unknown',
            data.appearance || {
                menuBarLayout: data.menuBarLayout || null,
                styles: data.styleSettings || null
            }
        );

        // Preserve original UUID and creation date if available
        if (data.uuid) {
            Object.defineProperty(theme, 'uuid', {value: data.uuid, writable: false});
        }
        if (data.createdAt) {
            Object.defineProperty(theme, 'createdAt', {value: data.createdAt, writable: false});
        }

        // Keep the stored gradient data as the export source of truth so the
        // theme round-trips losslessly through import/export cycles.
        if (data.accent && typeof data.accent === 'object' && Array.isArray(data.accent.colors)) {
            theme.originalAccent = data.accent;
        }

        return theme;
    }
}

/**
 * CustomThemeManager handles storage and management of custom themes
 */
class CustomThemeManager {
    constructor () {
        this.themes = new Map();
        this._listeners = new Set();
        this.loadCustomThemes();
    }

    subscribe (listener) {
        if (typeof listener !== 'function') {
            throw new Error('Listener must be a function');
        }
        this._listeners.add(listener);
        return () => {
            this._listeners.delete(listener);
        };
    }

    _emitChange () {
        for (const listener of this._listeners) {
            try {
                listener();
            } catch (e) {
                // Ignore listener errors
            }
        }
    }

    /**
     * Load custom themes from localStorage
     */
    loadCustomThemes () {
        try {
            const stored = getStorageItem(CUSTOM_THEMES_STORAGE_KEY);
            if (!stored) {
                console.log('No custom themes found in storage');
                return;
            }

            const themesData = JSON.parse(stored);
            if (!Array.isArray(themesData)) {
                console.warn('Invalid themes data format in storage - not an array');
                return;
            }

            console.log(`Loading ${themesData.length} custom themes from storage`);

            let loadedCount = 0;
            for (const themeData of themesData) {
                try {
                    const theme = CustomTheme.import(themeData);
                    this.themes.set(theme.uuid, theme);
                    loadedCount++;
                } catch (e) {
                    console.warn(`Failed to load custom theme "${themeData?.name || 'unknown'}":`, e);
                }
            }

            console.log(`Successfully loaded ${loadedCount}/${themesData.length} custom themes`);
        } catch (e) {
            console.error('Failed to load custom themes from storage:', e);
        }
    }

    /**
     * Save custom themes to localStorage
     */
    saveCustomThemes () {
        try {
            const themesData = Array.from(this.themes.values()).map(theme => theme.export());

            if (themesData.length === 0) {
                localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
                console.log('Cleared custom themes storage (no themes)');
                try {
                    require('../rotur/cloud-sync.js').notifyLocalChange();
                } catch (_) {
                    // cloud sync optional
                }
                this._emitChange();
                return;
            }

            const jsonString = JSON.stringify(themesData, null, 2);

            if (jsonString.length > 5 * 1024 * 1024) {
                console.warn('Theme data is very large (over 5MB), may cause storage issues');
            }

            localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, jsonString);

            console.log(`Saved ${themesData.length} custom themes to storage (${jsonString.length} bytes)`);

            try {
                require('../rotur/cloud-sync.js').notifyLocalChange();
            } catch (_) {
                // cloud sync optional
            }

            this._emitChange();
        } catch (e) {
            console.error('Failed to save custom themes to storage:', e);

            if (e.name === 'QuotaExceededError') {
                // 备份现有数据时可能因隐私模式/存储被禁再次抛异常，必须兜住，
                // 否则会把"备份失败"误当主错误抛出，且异常逃逸会导致流程中断
                try {
                    const currentData = getStorageItem(CUSTOM_THEMES_STORAGE_KEY);
                    if (currentData) {
                        localStorage.setItem(`${CUSTOM_THEMES_STORAGE_KEY}_backup`, currentData);
                    }
                } catch (_) {
                    // 备份失败可忽略，主题仍在内存中
                }
                throw new Error('Storage quota exceeded - try deleting some themes');
            }

            throw new Error(`Failed to save themes: ${e.message}`);
        }
    }

    /**
     * Add a new custom theme
     * @param {CustomTheme} theme a custom theme
     */
    addTheme (theme) {
        if (!(theme instanceof CustomTheme)) {
            throw new Error('Theme must be an instance of CustomTheme');
        }

        if (this.themes.size >= MAX_CUSTOM_THEMES) {
            throw new Error(`Maximum number of custom themes (${MAX_CUSTOM_THEMES}) reached`);
        }

        // Check for duplicate names
        for (const existingTheme of this.themes.values()) {
            if (existingTheme.name === theme.name) {
                throw new Error(`Theme with name "${theme.name}" already exists`);
            }
        }

        this.themes.set(theme.uuid, theme);
        this.saveCustomThemes();
    }

    /**
     * Remove a custom theme
     * @param {string} uuid the uuid of a custom theme
     * @returns {boolean} whether the deletion was successful
     */
    removeTheme (uuid) {
        if (this.themes.has(uuid)) {
            this.themes.delete(uuid);
            this.saveCustomThemes();
            return true;
        }
        return false;
    }

    /**
     * Get a custom theme by UUID
     * @param {string} uuid a custom theme uuid
     * @returns {CustomTheme|null} a custom theme
     */
    getTheme (uuid) {
        return this.themes.get(uuid) || null;
    }

    /**
     * Get all custom themes
     * @returns {CustomTheme[]} all custom themes
     */
    getAllThemes () {
        return Array.from(this.themes.values()).sort((a, b) => a.name.localeCompare(b.name));
    }

    /**
     * Update an existing theme
     * @param {string} uuid a custom theme uuid
     * @param {object} updates an object of key value pairs to edit
     * @throws when the theme doesnt exist
     * @returns {CustomTheme} the updated custom theme
     */
    updateTheme (uuid, updates) {
        const existingTheme = this.themes.get(uuid);
        if (!existingTheme) {
            throw new Error('Theme not found');
        }

        // Create new theme with updates
        const updatedTheme = new CustomTheme(
            updates.name || existingTheme.name,
            typeof updates.description === 'undefined' ? existingTheme.description : updates.description,
            updates.accent || existingTheme.originalAccent || existingTheme.accent,
            updates.gui || existingTheme.gui,
            updates.blocks || existingTheme.blocks,
            updates.menuBarAlign || existingTheme.menuBarAlign,
            updates.wallpaper || existingTheme.wallpaper,
            updates.fonts || existingTheme.fonts,
            existingTheme.author,
            updates.appearance || existingTheme.appearance
        );

        // Preserve original UUID and creation date
        Object.defineProperty(updatedTheme, 'uuid', {value: uuid, writable: false});
        Object.defineProperty(updatedTheme, 'createdAt', {value: existingTheme.createdAt, writable: false});

        this.themes.set(uuid, updatedTheme);
        this.saveCustomThemes();

        return updatedTheme;
    }

    /**
     * Update gradient for an existing custom theme
     * @param {string} uuid - Theme UUID
     * @param {Array} colorStops - New gradient color stops
     * @param {string} primaryColor - New primary accent color
     * @param {object} options - Additional options
     * @returns {CustomTheme} Updated theme
     */
    updateThemeGradient (uuid, colorStops, primaryColor, options = {}) {
        const existingTheme = this.themes.get(uuid);
        if (!existingTheme) {
            throw new Error('Theme not found');
        }

        // Generate new gradient accent
        const gradientAccent = GradientUtils.createGradientAccent(colorStops, primaryColor, options);

        // Create updated theme with new gradient
        const updatedTheme = new CustomTheme(
            existingTheme.name,
            existingTheme.description,
            gradientAccent, // Updated gradient accent
            existingTheme.gui,
            existingTheme.blocks,
            existingTheme.menuBarAlign,
            existingTheme.wallpaper,
            existingTheme.fonts,
            existingTheme.author,
            existingTheme.appearance
        );

        // Preserve original UUID and creation date
        Object.defineProperty(updatedTheme, 'uuid', {value: uuid, writable: false});
        Object.defineProperty(updatedTheme, 'createdAt', {value: existingTheme.createdAt, writable: false});

        this.themes.set(uuid, updatedTheme);
        this.saveCustomThemes();

        return updatedTheme;
    }

    /**
     * Check if a theme has a custom gradient
     * @param {string} uuid - Theme UUID
     * @returns {boolean} True if theme has custom gradient
     */
    hasCustomGradient (uuid) {
        const theme = this.themes.get(uuid);
        return theme && theme.customAccent && theme.customAccent.guiColors &&
            theme.customAccent.guiColors['menu-bar-background-image'];
    }

    /**
     * Convert RGBA color to hex
     * @param {string} rgba - RGBA color string like "rgba(255, 107, 107, 0.8)"
     * @returns {string} Hex color string
     */
    rgbaToHex (rgba) {
        const match = rgba.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*[\d.]+)?\)/);
        if (!match) return rgba; // Return original if not RGBA format

        const r = parseInt(match[1], 10);
        const g = parseInt(match[2], 10);
        const b = parseInt(match[3], 10);

        const toHex = n => {
            const hex = n.toString(16);
            return hex.length === 1 ? `0${hex}` : hex;
        };

        return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
    }

    /**
     * Extract gradient information from a custom theme
     * @param {string} uuid - Theme UUID
     * @returns {object|null} Gradient information or null if not a gradient theme
     */
    getThemeGradientInfo (uuid) {
        const theme = this.themes.get(uuid);
        if (!theme || !this.hasCustomGradient(uuid)) {
            return null;
        }

        const gradientString = theme.customAccent.guiColors['menu-bar-background-image'];

        // 统一走 CSS 渐变解析器：能同时认出 hex / rgb() / rgba() / oklab() / color-mix()。
        // 旧实现的正则只认 rgba()/hex，遇到 color-mix(in srgb, C 80%, transparent)
        // 会把颜色里的 80% 不透明度当成色标位置 —— 于是"编辑渐变"页面里
        // 色标全部挤在同一个位置上，重新保存后整条渐变就废了。
        const parsed = GradientUtils.parseGradientStops(gradientString);
        if (!parsed || !parsed.stops.length) {
            return null;
        }

        const direction = parsed.direction;
        const colorStops = parsed.stops.map(stop => ({
            color: stop.color,
            position: stop.position
        }));

        // Try to extract primary color from accent colors
        let primaryColor = '#ff6b6b'; // fallback
        if (theme.customAccent.guiColors['motion-primary']) {
            primaryColor = theme.customAccent.guiColors['motion-primary'];
        }

        // If we have color stops, use the first one as primary color
        if (colorStops.length > 0) {
            primaryColor = colorStops[0].color;
        }

        return {
            colorStops,
            direction,
            primaryColor,
            gradientString
        };
    }

    /**
     * Export all custom themes
     * @returns {object} all your custom themes
     */
    exportAllThemes () {
        const themes = this.getAllThemes().map(theme => theme.export());
        return {
            version: '2.0',
            platform: 'Bilup',
            timestamp: Date.now(),
            themes: themes
        };
    }

    /**
     * Import themes from exported data
     * @param {object} data your custom theme json file
     * @param {boolean} overwrite Whether to overwrite existing themes with same name
     * @returns {object} Import results
     */
    importThemes (data, overwrite = false) {
        const isPlainObject = obj => obj && typeof obj === 'object' && !Array.isArray(obj);

        const looksLikeNitroboltTheme = obj => isPlainObject(obj) &&
            typeof obj.name === 'string' &&
            (typeof obj.isGradient === 'boolean' || isPlainObject(obj.gradient) || obj.gradient === null) &&
            (typeof obj.primaryColor === 'string' ||
            typeof obj.secondaryColor === 'string' ||
            typeof obj.tertiaryColor === 'string');

        const toNumberOrNull = value => {
            if (typeof value === 'number' && Number.isFinite(value)) return value;
            if (typeof value === 'string' && value.trim() !== '') {
                const parsed = Number(value);
                if (Number.isFinite(parsed)) return parsed;
            }
            return null;
        };

        const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

        const importNitroboltTheme = nitrobolt => {
            const name = (nitrobolt.name || '').trim();
            if (!name) throw new Error('Theme name is required');

            const description = '';

            // Nitrobolt format provides a few colors; treat primary as the accent base.
            const primaryColor = typeof nitrobolt.primaryColor === 'string' ? nitrobolt.primaryColor : '#ff6b6b';

            const gradient = nitrobolt.gradient;
            const hasGradient = Boolean(nitrobolt.isGradient) &&
                isPlainObject(gradient) &&
                Array.isArray(gradient.colors);

            let accent;
            if (hasGradient) {
                const directionRaw = toNumberOrNull(gradient.direction);
                const direction = directionRaw === null ? 90 : directionRaw;

                const colorStops = gradient.colors
                    .filter(stop => stop && typeof stop.color === 'string')
                    .map(stop => {
                        const pos = toNumberOrNull(stop.position);
                        return {
                            color: stop.color,
                            position: pos === null ? 0 : clamp(pos, 0, 100)
                        };
                    })
                    .sort((a, b) => a.position - b.position);

                if (colorStops.length < 2) {
                    throw new Error('Gradient themes must have at least 2 color stops');
                }

                accent = GradientUtils.createGradientAccent(colorStops, primaryColor, {direction});
            } else {
                // No gradient (or gradient is null/missing): keep default GUI theme background.
                accent = {
                    guiColors: GradientUtils.generateAccentColors(primaryColor),
                    blockColors: {
                        checkboxActiveBackground: primaryColor,
                        checkboxActiveBorder: GradientUtils.darkenColor(primaryColor, 10)
                    }
                };
            }

            return new CustomTheme(
                name,
                description,
                accent,
                'light',
                'three',
                'left',
                null,
                null
            );
        };

        let themesToImport;
        if (data && Array.isArray(data.themes)) {
            themesToImport = data.themes.map(t => ({kind: 'bilup', data: t}));
        } else if (Array.isArray(data) && data.every(looksLikeNitroboltTheme)) {
            themesToImport = data.map(t => ({kind: 'nitrobolt', data: t}));
        } else if (looksLikeNitroboltTheme(data)) {
            themesToImport = [{kind: 'nitrobolt', data}];
        } else {
            throw new Error('Invalid import data format');
        }

        const results = {
            imported: 0,
            skipped: 0,
            errors: []
        };

        for (const entry of themesToImport) {
            try {
                const theme = entry.kind === 'bilup' ?
                    CustomTheme.import(entry.data) :
                    importNitroboltTheme(entry.data);

                // Check for existing theme with same name
                const existingTheme = Array.from(this.themes.values())
                    .find(t => t.name === theme.name);

                if (existingTheme && !overwrite) {
                    results.skipped++;
                    continue;
                }

                if (existingTheme && overwrite) {
                    this.removeTheme(existingTheme.uuid);
                }

                this.addTheme(theme);
                results.imported++;
            } catch (e) {
                const themeName = entry && entry.data && entry.data.name ? entry.data.name : 'Unknown';
                results.errors.push(`Failed to import theme "${themeName}": ${e.message}`);
            }
        }

        return results;
    }

    /**
     * Clear all custom themes
     */
    clearAllThemes () {
        this.themes.clear();
        try {
            localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
        } catch (e) {
            console.warn('Failed to clear custom themes storage:', e);
        }
    }

    /**
     * Create a custom theme from current theme
     * @param {Theme} currentTheme the current theme
     * @param {string} name the name for the new theme
     * @param {string} description the description for the new theme
     * @returns {CustomTheme} the new custom theme
     */
    createFromCurrentTheme (currentTheme, name, description = '') {
        if (!name || typeof name !== 'string') {
            throw new Error('Theme name is required');
        }

        const customTheme = new CustomTheme(
            name.trim(),
            description.trim(),
            currentTheme.accent,
            currentTheme.gui,
            currentTheme.blocks,
            currentTheme.menuBarAlign,
            currentTheme.wallpaper,
            currentTheme.fonts,
            'User',
            mergeStoredAppearance(currentTheme.appearance)
        );

        this.addTheme(customTheme);
        return customTheme;
    }

    /**
     * Create a custom gradient theme
     * @param {string} name - Theme name
     * @param {string} description - Theme description
     * @param {Array} colorStops - Gradient color stops
     * @param {string} primaryColor - Primary accent color
     * @param {object} options - Additional options
     * @param {Theme} baseTheme - Base theme for GUI and block settings
     * @returns {CustomTheme} the new theme
     */
    createGradientTheme (name, description, colorStops, primaryColor, options = {}, baseTheme) {
        if (!name || typeof name !== 'string') {
            throw new Error('Theme name is required');
        }

        // Generate gradient accent
        const gradientAccent = GradientUtils.createGradientAccent(colorStops, primaryColor, options);

        const customTheme = new CustomTheme(
            name.trim(),
            description.trim(),
            gradientAccent, // Custom gradient accent
            baseTheme?.gui || 'light',
            baseTheme?.blocks || 'three',
            baseTheme?.menuBarAlign || 'left',
            baseTheme?.wallpaper || null,
            baseTheme?.fonts || null,
            'User',
            mergeStoredAppearance(baseTheme?.appearance)
        );

        this.addTheme(customTheme);
        return customTheme;
    }

    /**
     * Whether a theme name is already in use
     * @param {string} name theme name
     * @returns {boolean} true if taken
     */
    isNameTaken (name) {
        const trimmed = (name || '').trim().toLowerCase();
        if (!trimmed) return false;
        for (const theme of this.themes.values()) {
            if (theme.name.toLowerCase() === trimmed) return true;
        }
        return false;
    }

    /**
     * Produce a unique library name, appending (2), (3), …
     * @param {string} baseName preferred name
     * @returns {string} unique name
     */
    uniqueName (baseName) {
        const base = (baseName || 'Imported Theme').trim() || 'Imported Theme';
        if (!this.isNameTaken(base)) return base;
        let n = 2;
        while (this.isNameTaken(`${base} (${n})`)) n += 1;
        return `${base} (${n})`;
    }

    /**
     * Add a theme from BilupTheme / Bilup export JSON into the local library.
     * Always assigns a fresh UUID so marketplace ids never collide with local ones.
     * @param {object} data export payload ({themes:[…]}) or a single theme object
     * @param {object} [meta] optional overrides {name, description, author}
     * @returns {CustomTheme} the saved theme
     */
    addFromExportData (data, meta = {}) {
        let config = data;
        if (data && Array.isArray(data.themes) && data.themes.length > 0) {
            config = data.themes[0];
        }
        if (!config || typeof config !== 'object') {
            throw new Error('Invalid theme data');
        }

        const name = this.uniqueName(meta.name || config.name || 'Imported Theme');
        const description = typeof meta.description === 'string' ?
            meta.description :
            (config.description || '');
        const author = meta.author || config.author || 'User';

        // Drop marketplace uuid so CustomTheme generates a local one.
        const rest = Object.assign({}, config);
        delete rest.uuid;
        delete rest.createdAt;
        const theme = CustomTheme.import({
            ...rest,
            name,
            description,
            author
        });

        this.addTheme(theme);
        return theme;
    }

    /**
     * Get storage diagnostics
     * @returns {object} Storage information
     */
    getStorageInfo () {
        try {
            const stored = getStorageItem(CUSTOM_THEMES_STORAGE_KEY);
            const size = stored ? new Blob([stored]).size : 0;
            const parsed = stored ? JSON.parse(stored) : [];

            return {
                hasData: Boolean(stored),
                themeCount: Array.isArray(parsed) ? parsed.length : 0,
                dataSize: size,
                dataSizeFormatted: `${(size / 1024).toFixed(2)} KB`,
                isValid: Array.isArray(parsed),
                quotaEstimate: {
                    used: size,
                    total: 5 * 1024 * 1024,
                    percentage: ((size / (5 * 1024 * 1024)) * 100).toFixed(2)
                }
            };
        } catch (e) {
            return {
                error: e.message,
                hasData: !!getStorageItem(CUSTOM_THEMES_STORAGE_KEY)
            };
        }
    }
}

// Singleton instance
const customThemeManager = new CustomThemeManager();

export {
    CustomTheme,
    CustomThemeManager,
    GradientUtils,
    customThemeManager
};