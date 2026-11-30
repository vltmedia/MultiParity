-- Views: read-only projects that show files from other projects of the same organization,
-- picked by folder, patterns and (optionally) a tag. The server keeps a view's Main branch in
-- step with its sources, so everything that reads a project works on a view unchanged; only
-- writing to it is refused.
ALTER TABLE projects ADD COLUMN is_view BOOLEAN NOT NULL DEFAULT FALSE;
-- When the server last brought the view up to date, and anything it could not show.
ALTER TABLE projects ADD COLUMN view_checked_at TIMESTAMPTZ;
ALTER TABLE projects ADD COLUMN view_problems JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE view_sources (
    id        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    view_id   UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    position  INTEGER NOT NULL,
    source_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    -- NULL: the source's main branch. No foreign key: a removed branch or tag is reported and
    -- shows nothing, instead of quietly widening what the view shows.
    branch_id UUID,
    -- Only what is inside this folder (and its subfolders); '' is the whole project.
    folder    TEXT NOT NULL DEFAULT '',
    -- Patterns, relative to the folder. No include patterns: everything in the folder.
    include   TEXT[] NOT NULL DEFAULT '{}',
    exclude   TEXT[] NOT NULL DEFAULT '{}',
    -- Only files with this tag (on the file or a folder above it). NULL: no tag needed.
    tag_id    UUID,
    -- Where the files go in the view; '' is its top level.
    put_in    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX view_sources_view ON view_sources (view_id, position);
CREATE INDEX view_sources_source ON view_sources (source_id);
