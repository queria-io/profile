-- 洪水・内水・高潮・津波の浸水想定区域を 1 つの表にし、3 次メッシュで切り分けた表。
-- Worker は点のメッシュの行だけを読み、点を含む行を hazard ごとにまとめる。
-- 全国を 1 回で並べ替えるとメモリが足りないので、1 次メッシュの緯度の帯ごとに作る (macros/inundation.sql)。
-- 帯は行の量がおおよそそろうように分ける。最初の帯で表を作り、残りの帯を post-hook で足して、最後に設定を戻す
{{ config(post_hook=[
  "INSERT INTO {{ this }} {{ inundation_band(51, 53) }}",
  "INSERT INTO {{ this }} {{ inundation_band(53, 54) }}",
  "INSERT INTO {{ this }} {{ inundation_band(54, 55) }}",
  "INSERT INTO {{ this }} {{ inundation_band(55, 58) }}",
  "INSERT INTO {{ this }} {{ inundation_band(58, 100) }}",
  "RESET threads",
  "RESET partitioned_write_flush_threshold",
  "RESET memory_limit",
  "RESET partitioned_write_max_open_files",
]) }}
{{ inundation_band(0, 51) }}
