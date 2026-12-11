-- 地形区分に基づく液状化の発生傾向 (250m メッシュ)
SELECT mesh_code, landform_code, landform, liquefaction_level, liquefaction_note
FROM reinfolib.disaster.liquefaction_tendency_by_mesh_250m
