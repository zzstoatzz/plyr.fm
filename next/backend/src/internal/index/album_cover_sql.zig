//! The album cover a coverless track is drawn with.

const public_media = @import("../delivery/public_media.zig");

/// A track with no cover of its own is drawn with the cover of its artist's
/// album that lists it (earliest album first), as old plyr.fm did. plyr's
/// album upload put the cover only on the album record, so its tracks have none.
pub const sql =
    \\  CASE WHEN v.image_url IS NULL THEN (
    \\    SELECT COALESCE(album_legacy.cover_url, '
++ public_media.image_origin ++
    \\' || albums.cover_blob_cid || '?did=' || albums.owner_did)
    \\    FROM plyr_index.list_members AS album_members
    \\    JOIN plyr_index.list_records AS albums ON albums.record_uri = album_members.list_uri
    \\    LEFT JOIN plyr_index.legacy_album_covers AS album_legacy ON album_legacy.record_uri = albums.record_uri
    \\    WHERE album_members.track_uri = v.record_uri AND albums.owner_did = v.owner_did
    \\      AND albums.list_type = 'album' AND NOT albums.deleted
    \\      AND (albums.cover_blob_cid IS NOT NULL OR album_legacy.cover_url IS NOT NULL)
    \\    ORDER BY albums.record_created_at_us NULLS LAST, albums.record_uri
    \\    LIMIT 1
    \\  ) END
;
