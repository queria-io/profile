-- 市区町村 (政令指定都市は区ごと) と、区が属する市のコード。区のコードは境界タイルの city と同じ
SELECT
  m.lg_code AS city_code,
  m.prefecture_code,
  coalesce(d.lg_code, m.lg_code) AS designated_city_code
FROM nlftp.boundary.municipality AS m
LEFT JOIN nlftp.boundary.designated_city AS d
  ON m.ward_name IS NOT NULL AND d.prefecture_code = m.prefecture_code AND d.city_name = m.city_name
