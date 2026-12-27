-- Add the Security Topic to stories.topic without rebuilding the stories table
-- (other tables reference stories(id) by foreign key). No indexes, views or triggers
-- reference stories.topic.

ALTER TABLE stories ADD COLUMN topic_v2 TEXT CHECK (topic_v2 IN ('Models', 'Tools', 'Repos', 'Security', 'Industry'));
UPDATE stories SET topic_v2 = topic;
ALTER TABLE stories DROP COLUMN topic;
ALTER TABLE stories RENAME COLUMN topic_v2 TO topic;
