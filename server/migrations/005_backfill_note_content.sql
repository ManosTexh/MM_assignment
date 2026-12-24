UPDATE notes
SET content = body
WHERE content IS NULL OR length(trim(content)) = 0;
