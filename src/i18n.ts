export type Lang = 'zh-TW' | 'ja' | 'en';

const dict = {
  'zh-TW': {
    appName: '對齊點 Alignment Spot',
    tapToPlace: '點地圖放置目標（塔、山頂…）',
    searchPlaceholder: '搜尋地點…',
    structureHeight: '目標高度（公尺）',
    sun: '太陽',
    moon: '月亮',
    noAlignment: '這天 {km} km 內沒有可用的對齊時段',
    occludedNote: '灰色虛線＝視線被地形擋住',
    approxBadge: '無高程資料・概算',
    distance: '距離',
    azimuth: '方位',
    bodyAlt: '天體高度',
    navigate: '導航到這裡',
    settings: '設定',
    alignMode: '對齊方式',
    modeBottom: '下緣貼頂（鑽石富士型）',
    modeCenter: '中心對齊',
    eyeHeight: '視線高度（公尺）',
    refraction: '大氣折射補正',
    searchRange: '搜尋範圍',
    language: '語言 / Language',
    solving: '計算中…',
    date: '日期',
    movePin: '再點地圖可移動目標',
    lockPin: '鎖定目標',
    syncNow: '跳到現在時刻',
    unlockPin: '解除鎖定',
    lockedHint: '目標已鎖定，點地圖不會移動',
    share: '分享',
    linkCopied: '已複製連結',
    copyFailed: '複製失敗，請直接複製網址',
  },
  ja: {
    appName: 'Alignment Spot',
    tapToPlace: '地図をタップしてターゲットを置く（塔・山頂…）',
    searchPlaceholder: '場所を検索…',
    structureHeight: 'ターゲットの高さ（m）',
    sun: '太陽',
    moon: '月',
    noAlignment: 'この日は {km} km 以内で重なりが起きません',
    occludedNote: 'グレー破線＝地形で視線が遮られる区間',
    approxBadge: '標高データなし・概算',
    distance: '距離',
    azimuth: '方位',
    bodyAlt: '天体高度',
    navigate: 'ここへナビ',
    settings: '設定',
    alignMode: '重なりの定義',
    modeBottom: '下端タッチ（ダイヤモンド富士型）',
    modeCenter: '中心一致',
    eyeHeight: '目線の高さ（m）',
    refraction: '大気差補正',
    searchRange: '探索範囲',
    language: '言語 / Language',
    solving: '計算中…',
    date: '日付',
    movePin: '地図をタップでターゲット移動',
    lockPin: 'ターゲットを固定',
    syncNow: '今の時刻に合わせる',
    unlockPin: '固定を解除',
    lockedHint: 'ターゲット固定中・タップしても動かない',
    share: '共有',
    linkCopied: 'リンクをコピーしました',
    copyFailed: 'コピー失敗・アドレスバーから共有して',
  },
  en: {
    appName: 'Alignment Spot',
    tapToPlace: 'Tap the map to place the target (tower, summit…)',
    searchPlaceholder: 'Search places…',
    structureHeight: 'Target height (m)',
    sun: 'Sun',
    moon: 'Moon',
    noAlignment: 'No alignment within {km} km on this date',
    occludedNote: 'Gray dashes = sightline blocked by terrain',
    approxBadge: 'No elevation data — approximate',
    distance: 'Distance',
    azimuth: 'Azimuth',
    bodyAlt: 'Body altitude',
    navigate: 'Navigate here',
    settings: 'Settings',
    alignMode: 'Alignment mode',
    modeBottom: 'Bottom touch (diamond-Fuji)',
    modeCenter: 'Center on tip',
    eyeHeight: 'Eye height (m)',
    refraction: 'Atmospheric refraction',
    searchRange: 'Search range',
    language: 'Language',
    solving: 'Solving…',
    date: 'Date',
    movePin: 'Tap the map again to move the target',
    lockPin: 'Lock target',
    syncNow: 'Jump to current time',
    unlockPin: 'Unlock target',
    lockedHint: 'Target locked — map taps won’t move it',
    share: 'Share',
    linkCopied: 'Link copied',
    copyFailed: 'Copy failed — share the address bar URL',
  },
} as const;

export type StrKey = keyof (typeof dict)['en'];

let lang: Lang = (localStorage.getItem('lang') as Lang) || 'zh-TW';

/** Translate; `{name}` placeholders are filled from `vars`. */
export function t(key: StrKey, vars?: Record<string, string | number>): string {
  const s: string = dict[lang][key];
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

export function getLang(): Lang {
  return lang;
}

export function setLang(l: Lang): void {
  lang = l;
  localStorage.setItem('lang', l);
}

export const LANGS: { value: Lang; label: string }[] = [
  { value: 'zh-TW', label: '繁體中文' },
  { value: 'ja', label: '日本語' },
  { value: 'en', label: 'English' },
];
