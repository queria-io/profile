// 応答の出典 (source)。ジオコーダー・法人名寄せ・場所の検索と同じ { dataset, version, attribution } の形で、応答の頂上に置く。
// 元のデータの利用規約は出典の表示と、加工したときはその旨の記載を求めるので、結果を公開するときは attribution を一緒に表示してもらう。
// 文言は各データセットの tabledoc.yml の説明にある出典と同じにする

export type Source = { dataset: string; version: string; attribution: string };

const ATTRIBUTION = {
  "queria/area_profile": [
    "出典：「国勢調査」（総務省統計局、令和2年・令和7年）、「住民基本台帳人口移動報告」（総務省統計局）、「住民基本台帳に基づく人口、人口動態及び世帯数調査」（総務省）、「人口動態統計」「医療施設調査」（厚生労働省）、「地方財政状況調査」（総務省）、「経済センサス‐活動調査」（総務省・経済産業省、令和3年）、「日本の地域別将来推計人口（令和5年推計）」（国立社会保障・人口問題研究所）、「国土数値情報 駅別乗降客数データ」（国土交通省）、店舗・施設（Queria の poi。自治体の営業許可の台帳・公的な施設一覧・AllThePlaces・Overture Maps Foundation の Places）、「不動産情報ライブラリ」（国土交通省）、「アドレス・ベース・レジストリ」（デジタル庁）を Queria が加工して作成",
  ],
  "queria/world_area_profile": [
    "出典：「国勢調査」（総務省統計局、令和2年）、U.S. Census Bureau「American Community Survey 5-Year Estimates, 2020–2024」「Cartographic Boundary Files, 2024」、Overture Maps Foundation の Places を Queria が加工して作成。米国国勢調査局が作成・承認したものではありません",
  ],
  "queria/company_profile": [
    "出典：国税庁法人番号公表サイト（国税庁）（https://www.houjin-bangou.nta.go.jp/）のデータを Queria が加工して作成",
    "出典：gBizINFO、EDINET、調達ポータル、女性の活躍推進企業データベースの公開データを Queria が加工して作成",
  ],
  "queria/us_filings": [
    "出典：U.S. Securities and Exchange Commission, EDGAR（companyfacts.zip・submissions.zip）。Queria が加工したもので、SEC が内容を保証するものではありません",
  ],
  "queria/point_profile": [
    "出典：「国土数値情報（洪水浸水想定区域・内水浸水想定区域・高潮浸水想定区域・津波浸水想定・土砂災害警戒区域・行政区域）」（国土交通省）、「不動産情報ライブラリ（都市計画決定GISデータ・地形区分に基づく液状化の発生傾向図）」（国土交通省）を Queria が加工して作成",
    "出典：国土地理院（標高タイル）",
  ],
  "queria/e_stat": [
    "出典：「作物統計調査」（農林水産省）、「消費者物価指数」「小売物価統計調査」「家計調査」（総務省統計局）、「貿易統計」（財務省）を Queria が加工して作成。政府統計総合窓口（e-Stat）の API 機能を使用していますが、内容は国によって保証されたものではありません",
  ],
} as const;

/** version は読んだデータセットのバージョン (FDL のバージョンの ID) */
export const sourceOf = (dataset: keyof typeof ATTRIBUTION, version: string): Source => ({
  dataset,
  version,
  attribution: ATTRIBUTION[dataset].join(" / "),
});
