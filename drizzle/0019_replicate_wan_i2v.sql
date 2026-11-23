-- Wan 3.0 image to video now runs on Replicate; move plans off the dropped Higgsfield model.
UPDATE "production_plans" SET "video_model" = 'replicate-wan-3-i2v' WHERE "video_model" = 'wan-3.0-i2v';
