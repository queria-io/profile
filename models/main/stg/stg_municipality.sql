-- 市区町村 (政令指定都市は区ごと) と、区が属する市のコード。区のコードは境界タイルの city と同じ
SELECT
  m.city_code AS city_code,
  m.prefecture_code,
  coalesce(d.city_code, m.city_code) AS designated_city_code
FROM nlftp.boundary.municipalities AS m
LEFT JOIN nlftp.boundary.municipalities_wards_merged AS d
  ON m.ward IS NOT NULL AND d.prefecture_code = m.prefecture_code AND d.city_and_county = m.city_and_county
