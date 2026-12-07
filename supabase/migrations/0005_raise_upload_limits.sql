-- Raise per-file upload limits (Pro plan). Also raise Storage > Settings > "Upload file size limit" in the dashboard.
update storage.buckets set file_size_limit = 524288000 where id in ('documents','submissions');   -- 500 MB
update storage.buckets set file_size_limit = 104857600 where id = 'audio';                       -- 100 MB
update storage.buckets set file_size_limit = 52428800  where id = 'notebooks';                   -- 50 MB
