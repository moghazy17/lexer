-- The match stage reads Items in (first_seen_at, id) pages. Without this index every page scans and sorts all Items.
CREATE INDEX items_first_seen_idx ON items (first_seen_at, id);
