const std = @import("std");
const pg = @import("pg");
const config = @import("config.zig");
const server = @import("server.zig");
const postgres = @import("internal/index/postgres_track_store.zig");
const postgres_composed_tracks = @import("internal/index/postgres_composed_track_store.zig");
const postgres_track_charts = @import("internal/index/postgres_track_chart_store.zig");
const postgres_track_suggestions = @import("internal/index/postgres_track_suggestion_store.zig");
const postgres_playlist_suggestions = @import("internal/index/postgres_playlist_suggestion_store.zig");
const postgres_radio = @import("internal/radio/postgres_store.zig");
const radio_live = @import("internal/radio/live.zig");
const radio_memory_module = @import("internal/radio/memory.zig");
const radio_service = @import("internal/radio/service.zig");
const track_record_json = @import("internal/index/track_record_json_store.zig");
const postgres_likes = @import("internal/index/postgres_like_query_store.zig");
const postgres_comments = @import("internal/index/postgres_comment_query_store.zig");
const access_index = @import("internal/space/access_index.zig");
const postgres_notifications = @import("internal/notification/postgres_store.zig");
const service_auth = @import("internal/atproto/service_auth.zig");
const notification_service_config = @import("internal/notification/service.zig");
const postgres_playback = @import("internal/index/postgres_playback_store.zig");
const postgres_search = @import("internal/index/postgres_search_store.zig");
const postgres_artists = @import("internal/index/postgres_artist_store.zig");
const postgres_verified_lists = @import("internal/index/postgres_verified_list_store.zig");
const postgres_record_status = @import("internal/index/postgres_record_status_store.zig");
const postgres_ingest_status = @import("internal/index/postgres_ingest_status_store.zig");
const postgres_play_metrics = @import("internal/metrics/postgres_play_metric_store.zig");
const postgres_platform_stats = @import("internal/metrics/postgres_platform_stats_store.zig");
const postgres_artist_metrics = @import("internal/metrics/postgres_artist_metric_store.zig");
const repair_runner = @import("internal/ingest/repair_runner.zig");
const share_feed = @import("internal/ingest/share_feed.zig");
const stream_runner = @import("internal/ingest/stream_runner.zig");
const FeedLag = @import("internal/ingest/feed_lag.zig").FeedLag;
const catalog_reconcile_runner = @import("internal/ingest/catalog_reconcile_runner.zig");
const account_reconciler = @import("internal/account/reconciler.zig");
const blob_mirror = @import("internal/delivery/blob_mirror.zig");
const served_files = @import("internal/delivery/served_files.zig");
const duration_probe = @import("internal/delivery/duration_probe.zig");
const waveform_probe = @import("internal/delivery/waveform_probe.zig");
const ingest_heartbeat = @import("internal/index/ingest_heartbeat.zig");
const moderation_api = @import("api/moderation.zig");
const postgres_moderation = @import("internal/moderation/postgres_log.zig");
const Labeler = @import("internal/moderation/labeler.zig").Labeler;
const actor_identity_refresher = @import("internal/identity/actor_identity_refresher.zig");
const postgres_restrictions = @import("internal/space/postgres_restrictions.zig");
const telemetry = @import("internal/telemetry.zig");

var threaded_io: std.Io.Threaded = undefined;
pub const std_options_debug_threaded_io: ?*std.Io.Threaded = &threaded_io;
pub const std_options: std.Options = .{ .log_level = std.log.default_level, .logFn = telemetry.logFn };
pub const panic = std.debug.FullPanic(telemetry.panicFn);

pub fn main() !void {
    const allocator = std.heap.smp_allocator;
    threaded_io = std.Io.Threaded.init(allocator, .{});
    const io = threaded_io.io();

    const settings = config.Config.fromEnvironment() catch |err| {
        std.log.err("invalid configuration: {}", .{err});
        return err;
    };

    telemetry.configure(settings.role);
    defer telemetry.shutdown();

    if (settings.role == .jams) return @import("internal/coordinator/server.zig").run(allocator, io, settings);

    var postgres_store: ?postgres.PostgresTrackStore = if (settings.database_url) |url|
        try postgres.PostgresTrackStore.init(allocator, io, url, settings.database_pool_size)
    else
        null;
    defer if (postgres_store) |*store| store.deinit();
    if (settings.role != .api) if (postgres_store) |*store| logDatabaseUser(store.pool);
    // DATABASE_ROLE pins the api to its least-privilege login; workers in the
    // same app connect with their own credential (WORKER_DATABASE_URL).
    if (settings.role == .api) if (settings.database_role) |expected_role| {
        const store = if (postgres_store) |*value| value else return error.DatabaseRoleWithoutDatabase;
        try store.requireRole(expected_role);
    };

    var postgres_composed_track_store: ?postgres_composed_tracks.PostgresComposedTrackStore = if (postgres_store) |*store|
        .{
            .pool = store.pool,
            .profile_collection = settings.profile_collection,
            .like_collection = settings.like_collection,
        }
    else
        null;
    const track_store = if (postgres_composed_track_store) |*store| store.store() else null;
    const liked_track_store = if (postgres_composed_track_store) |*store| store.likedStore() else null;
    var postgres_track_chart_store: ?postgres_track_charts.PostgresTrackChartStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const track_chart_store = if (postgres_track_chart_store) |*store| store.store() else null;
    var postgres_track_suggestion_store: ?postgres_track_suggestions.PostgresTrackSuggestionStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const track_suggestion_store = if (postgres_track_suggestion_store) |*store| store.store() else null;
    var postgres_playlist_suggestion_store: ?postgres_playlist_suggestions.PostgresPlaylistSuggestionStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const playlist_suggestion_store = if (postgres_playlist_suggestion_store) |*store| store.store() else null;
    var postgres_radio_store: ?postgres_radio.PostgresRadioStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    var radio_probe: radio_live.Probe = .{ .io = io, .allocator = allocator };
    var radio_memory: radio_memory_module.Memory = .init(allocator, io);
    const radio: ?radio_service.Service = if (postgres_radio_store) |*store| .{
        .store = store.store(),
        .collections = .{
            .track = settings.track_collection,
            .profile = settings.profile_collection,
            .like = settings.like_collection,
        },
        .probe = &radio_probe,
        .memory = &radio_memory,
    } else null;
    var postgres_track_record_json_store: ?track_record_json.PostgresStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const track_record_json_store = if (postgres_track_record_json_store) |*store| store.store() else null;
    var postgres_like_store: ?postgres_likes.PostgresLikeQueryStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const like_store = if (postgres_like_store) |*store| store.store() else null;
    var postgres_comment_store: ?postgres_comments.PostgresCommentQueryStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const comment_store = if (postgres_comment_store) |*store| store.store() else null;
    var postgres_playback_store: ?postgres_playback.PostgresPlaybackStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const playback_store = if (postgres_playback_store) |*store| store.store() else null;
    var postgres_artist_store: ?postgres_artists.PostgresArtistStore = if (postgres_store) |*store|
        .{ .pool = store.pool, .profile_collection = settings.profile_collection, .track_collection = settings.track_collection }
    else
        null;
    const artist_store = if (postgres_artist_store) |*store| store.store() else null;
    var postgres_verified_list_store: ?postgres_verified_lists.PostgresVerifiedListStore = if (postgres_store) |*store|
        .{ .pool = store.pool, .like_collection = settings.like_collection }
    else
        null;
    const verified_list_store = if (postgres_verified_list_store) |*store| store.store() else null;
    var postgres_record_status_store: ?postgres_record_status.PostgresRecordStatusStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const record_status_store = if (postgres_record_status_store) |*store| store.store() else null;
    var postgres_ingest_status_store: ?postgres_ingest_status.PostgresIngestStatusStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const ingest_status_store = if (postgres_ingest_status_store) |*store| store.store() else null;
    var postgres_search_store: ?postgres_search.PostgresSearchStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const search_store = if (postgres_search_store) |*store| store.store() else null;
    var postgres_play_metric_store: ?postgres_play_metrics.PostgresPlayMetricStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const play_metric_store = if (postgres_play_metric_store) |*store| store.store() else null;
    var postgres_artist_metric_store: ?postgres_artist_metrics.PostgresArtistMetricStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const artist_metric_store = if (postgres_artist_metric_store) |*store| store.store() else null;
    var postgres_notification_store: ?postgres_notifications.PostgresNotificationStore = if (postgres_store) |*store|
        .{ .pool = store.pool }
    else
        null;
    const notification_store = if (postgres_notification_store) |*store| store.store() else null;
    // notifications answer to the same service DID as the managed spaces
    // the space's PLC directory, once for everything that checks who is asking
    var signing_keys: ?service_auth.SigningKeys = if (settings.managed_space) |space| .init(allocator, io, space.plc_url) else null;
    const notification_service: ?notification_service_config.Config = if (settings.managed_space) |space|
        try notification_service_config.Config.init(allocator, space.service_did, space.public_did, &signing_keys.?, .{
            .track = settings.track_collection,
            .profile = settings.profile_collection,
        })
    else
        null;
    var moderation_log: ?postgres_moderation.PostgresModerationLog = if (postgres_store) |*store|
        .{ .pool = store.pool, .track_collection = settings.track_collection }
    else
        null;
    // next's labeler: LABELER_SIGNING_KEY set signs labels as LABELER_DID
    // (default: the service DID, whose document then carries the key)
    const labeler: ?Labeler = if (settings.managed_space) |space|
        try Labeler.fromEnvironment(space.service_did)
    else
        null;
    if (moderation_log) |*log| {
        if (labeler) |*value| log.labeler = value;
    }
    var managed_space = settings.managed_space;
    if (managed_space) |*space| {
        if (labeler) |*value| {
            if (std.mem.eql(u8, value.did, space.service_did)) space.label_key = try value.publicKeyMultibase(allocator);
        }
    }
    var moderation_service: ?moderation_api.Config = if (notification_service) |notify|
        try moderation_api.Config.init(
            allocator,
            notify.audiences,
            notify.keys,
            settings.track_collection,
            try moderation_api.parseOperators(allocator, if (std.c.getenv("MODERATION_OPERATOR_DIDS")) |raw| std.mem.span(raw) else ""),
        )
    else
        null;
    if (moderation_service) |*service| service.group = try @import("internal/moderation/group_access.zig").Config.fromEnvironment();
    var space_restrictions: ?postgres_restrictions.PostgresRestrictions = if (postgres_store) |*store| .{ .pool = store.pool } else null;
    var space_caches = @import("internal/space/network.zig").Caches.init(allocator, io);
    var track_mentions = @import("internal/application/track_mentions.zig").Mentions.init(allocator, io);
    var list_copies = @import("api/public_lists.zig").Copies.init(allocator, io, settings.list_ttl_seconds);
    var space_index: ?access_index.PostgresAccessIndex = if (postgres_store) |*store| .{ .pool = store.pool, .collections = try access_index.configured(if (settings.managed_space) |space| space.policy_collection else null) } else null;
    var platform_stats: ?postgres_platform_stats.PostgresPlatformStatsStore = if (postgres_store) |*store| .{ .pool = store.pool, .io = io, .collection = settings.track_collection } else null;
    var legacy_audio: ?@import("internal/index/postgres_legacy_audio_store.zig").PostgresLegacyAudioStore = if (postgres_store) |*store| .{ .pool = store.pool } else null;
    var stats_overview: ?@import("internal/metrics/postgres_stats_overview_store.zig").PostgresStatsOverviewStore = if (postgres_store) |*store| .{ .pool = store.pool, .io = io, .collection = settings.track_collection, .like_collection = settings.like_collection } else null;
    var stats_people: ?@import("internal/metrics/postgres_stats_people_store.zig").PostgresStatsPeopleStore = if (postgres_store) |*store| .{ .pool = store.pool, .io = io, .collection = settings.track_collection, .like_collection = settings.like_collection, .list_collection = settings.list_collection, .profile_collection = settings.profile_collection } else null;
    switch (settings.role) {
        .jams => unreachable,
        .account_reconciler => {
            const store = if (postgres_store) |*value| value else return error.AccountReconcilerDatabaseRequired;
            try account_reconciler.run(io, allocator, store.pool, .{
                .normal_interval_us = settings.account_check_interval_us,
                .retry_interval_us = settings.account_check_retry_us,
                .lease_duration_us = settings.account_check_lease_us,
                .seed_interval_us = settings.account_check_seed_us,
                .idle_sleep_ms = settings.account_check_idle_ms,
            });
        },
        .api => {
            if (space_index) |*index| if (settings.managed_space) |space| @import("internal/space/storefront_warmer.zig").spawnBeside(io, &space_caches, space.plc_url, index, space.policy_collection);
            if (radio) |service| radio_memory_module.spawnBeside(io, service);
            try server.run(io, settings.port, .{
                .max_connections = settings.max_connections,
                .handler_threads = settings.handler_threads,
                .request_timeout_s = settings.request_timeout_s,
                .keepalive_timeout_s = settings.keepalive_timeout_s,
            }, .{
                .io = io,
                .track_store = track_store,
                .track_chart_store = track_chart_store,
                .track_suggestion_store = track_suggestion_store,
                .playlist_suggestion_store = playlist_suggestion_store,
                .radio = radio,
                .track_record_json_store = track_record_json_store,
                .like_store = like_store,
                .comment_store = comment_store,
                .liked_track_store = liked_track_store,
                .playback_store = playback_store,
                .artist_store = artist_store,
                .artist_metric_store = artist_metric_store,
                .stats_store = if (platform_stats) |*store| store.store() else null,
                .stats_overview_store = if (stats_overview) |*store| store else null,
                .stats_people_store = if (stats_people) |*store| store else null,
                .legacy_audio = if (legacy_audio) |*store| store else null,
                .waveform_store = if (postgres_store) |*store| .{ .pool = store.pool } else null,
                .verified_list_store = verified_list_store,
                .record_status_store = record_status_store,
                .ingest_status_store = ingest_status_store,
                .search_store = search_store,
                .play_metric_store = play_metric_store,
                .track_collection = settings.track_collection,
                .list_collection = settings.list_collection,
                .profile_collection = settings.profile_collection,
                .like_collection = settings.like_collection,
                .comment_collection = settings.comment_collection,
                .cors = .{ .allowed_origins = settings.cors_allowed_origins },
                .managed_space = managed_space,
                .oauth_signer = try @import("internal/oauth/client_signer.zig").Signer.create(allocator, io, settings.oauth_signer),
                .notifications = notification_service,
                .notification_store = notification_store,
                .moderation = moderation_service,
                .moderation_log = if (moderation_log) |*value| value else null,
                .space_restrictions = if (space_restrictions) |*value| value else null,
                .space_caches = &space_caches,
                .track_mentions = &track_mentions,
                .list_copies = &list_copies,
                .space_index = if (space_index) |*value| value else null,
            });
        },
        .mirror => {
            const store = if (postgres_store) |*value| value else return error.MirrorDatabaseRequired;
            try blob_mirror.run(io, allocator, store.pool);
        },
        .catalog_reconciler => {
            const store = if (postgres_store) |*value| value else return error.CatalogReconcilerDatabaseRequired;
            const report = try catalog_reconcile_runner.run(
                io,
                allocator,
                store.pool,
                settings.list_collection,
                settings.track_collection,
                settings.profile_collection,
                settings.like_collection,
                settings.comment_collection,
                settings.discovery_relay,
            );
            std.log.info(
                "catalog reconciliation: {d} candidates, {d} verified, {d} absent, {d} retryable, {d} untrusted, {d} rejected",
                .{ report.candidates, report.verified, report.absent, report.retryable, report.untrusted, report.rejected },
            );
            // an account's records can't be served until it has a handle
            try actor_identity_refresher.run(io, allocator, store.pool, .none_due);
            if (report.failed()) return error.CatalogReconciliationFailed;
        },
        .repair => {
            const store = if (postgres_store) |*value| value else return error.RepairDatabaseRequired;
            const did = settings.repair_did orelse return error.RepairDidRequired;
            const outcome = try repair_runner.run(
                io,
                allocator,
                store.pool,
                did,
                settings.list_collection,
                settings.track_collection,
                settings.profile_collection,
                settings.like_collection,
                settings.comment_collection,
            );
            std.log.info("verified repository repair for {s}: {s}", .{ did, @tagName(outcome) });
            if (!repair_runner.succeeded(outcome)) return error.RepairNotApplied;
        },
        .ingester => {
            const store = if (postgres_store) |*value| value else return error.IngesterDatabaseRequired;
            blob_mirror.spawnBeside(io, allocator, store.pool);
            served_files.spawnBeside(io, allocator, store.pool);
            duration_probe.spawnBeside(io, allocator, store.pool);
            waveform_probe.spawnBeside(io, allocator, store.pool);
            var lags: [stream_runner.cursor_sources.len]FeedLag = @splat(.{});
            var share_lag: FeedLag = .{};
            ingest_heartbeat.spawnBeside(io, store.pool, &lags, &share_lag);
            if (settings.share_stream_hosts) |hosts|
                try share_feed.spawnBeside(io, allocator, store.pool, hosts, settings.track_collection, &share_lag);
            actor_identity_refresher.spawnBeside(io, allocator, store.pool);
            const first: stream_runner.Feed = .{ .hosts = settings.stream_hosts, .lag = &lags[0] };
            const feeds: []const stream_runner.Feed = if (settings.second_stream_hosts) |hosts|
                &.{ first, .{ .hosts = hosts, .lag = &lags[1] } }
            else
                &.{first};
            try stream_runner.run(io, allocator, store.pool, feeds, .{
                .list = settings.list_collection,
                .track = settings.track_collection,
                .profile = settings.profile_collection,
                .like = settings.like_collection,
                .comment = settings.comment_collection,
            }, .{
                .collections = try access_index.configured(if (settings.managed_space) |space| space.policy_collection else null),
                .policy_collection = if (settings.managed_space) |space| space.policy_collection else null,
                .relay = settings.discovery_relay orelse "https://relay1.us-east.bsky.network",
            });
        },
    }
}

test {
    _ = @import("internal/index/check_accounts.zig");
    _ = @import("internal/projection/collection_proof.zig");
    _ = @import("internal/redis/connection_config.zig");
    _ = @import("internal/application/list_viewer_liked_tracks.zig");
    _ = @import("internal/application/verified_track_subject.zig");
    _ = @import("internal/account/availability.zig");
    _ = @import("internal/account/current_pds_status_source.zig");
    _ = @import("internal/account/check_schedule.zig");
    _ = @import("internal/account/postgres_availability_store.zig");
    _ = @import("internal/account/postgres_check_schedule.zig");
    _ = @import("internal/account/reconciler.zig");
    _ = @import("internal/account/repo_status.zig");
    _ = @import("api/public_lists.zig");
    _ = @import("internal/index/catalog.zig");
    _ = @import("api/response.zig");
    _ = @import("api/router.zig");
    _ = @import("api/xrpc.zig");
    _ = @import("api/managed_space.zig");
    _ = @import("api/notifications.zig");
    _ = @import("api/catalog.zig");
    _ = @import("internal/application/list_track_suggestions.zig");
    _ = @import("internal/application/list_playlist_suggestions.zig");
    _ = @import("api/radio.zig");
    _ = @import("api/legacy_links.zig");
    _ = @import("internal/index/postgres_legacy_audio_store.zig");
    _ = @import("internal/application/public_catalog.zig");
    _ = @import("internal/index/track_record_json_store.zig");
    _ = @import("internal/application/notifications.zig");
    _ = @import("internal/atproto/service_auth.zig");
    _ = @import("internal/atproto/space_uri.zig");
    _ = @import("api/bearer.zig");
    _ = @import("internal/ingest/share_feed.zig");
    _ = @import("internal/notification/postgres_store.zig");
    _ = @import("internal/share/shared_record.zig");
    _ = @import("internal/share/postgres_store.zig");
    _ = @import("internal/notification/service.zig");
    _ = @import("internal/space/managed_space.zig");
    _ = @import("internal/space/network.zig");
    _ = @import("internal/space/attested.zig");
    _ = @import("internal/space/access.zig");
    _ = @import("internal/space/policy.zig");
    _ = @import("internal/space/postgres_restrictions.zig");
    _ = @import("internal/ingest/relay_repository_candidates.zig");
    _ = @import("api/artists.zig");
    _ = @import("api/charts.zig");
    _ = @import("api/albums.zig");
    _ = @import("api/tracks.zig");
    _ = @import("api/actors.zig");
    _ = @import("api/playlists.zig");
    _ = @import("api/search.zig");
    _ = @import("config.zig");
    _ = @import("internal/application/get_artist.zig");
    _ = @import("internal/application/get_artist_metrics.zig");
    _ = @import("internal/http/path_segment.zig");
    _ = @import("internal/application/get_album.zig");
    _ = @import("internal/application/list_albums.zig");
    _ = @import("internal/application/get_track.zig");
    _ = @import("internal/application/get_playback.zig");
    _ = @import("internal/application/list_tracks.zig");
    _ = @import("internal/application/list_track_chart.zig");
    _ = @import("internal/application/await_record.zig");
    _ = @import("internal/index/postgres_record_status_store.zig");
    _ = @import("internal/index/postgres_ingest_status_store.zig");
    _ = @import("internal/application/get_ingest_status.zig");
    _ = @import("internal/application/list_track_likes.zig");
    _ = @import("internal/application/get_playlist.zig");
    _ = @import("internal/application/list_playlists.zig");
    _ = @import("internal/application/search_catalog.zig");
    _ = @import("internal/application/record_play.zig");
    _ = @import("internal/domain/artist.zig");
    _ = @import("internal/domain/track_chart.zig");
    _ = @import("internal/domain/like.zig");
    _ = @import("internal/domain/artist_metrics.zig");
    _ = @import("internal/domain/playback.zig");
    _ = @import("internal/domain/verified_list.zig");
    _ = @import("internal/domain/search.zig");
    _ = @import("internal/atproto/list_record.zig");
    _ = @import("internal/atproto/lexicon_value.zig");
    _ = @import("internal/atproto/profile_record.zig");
    _ = @import("internal/atproto/like_record.zig");
    _ = @import("internal/atproto/comment_record.zig");
    _ = @import("internal/atproto/track_record.zig");
    _ = @import("internal/index/artist_store.zig");
    _ = @import("internal/index/postgres_artist_store.zig");
    _ = @import("internal/index/like_query_store.zig");
    _ = @import("internal/index/liked_track_store.zig");
    _ = @import("internal/index/postgres_like_query_store.zig");
    _ = @import("internal/identity/track_id.zig");
    _ = @import("internal/identity/track_cursor.zig");
    _ = @import("internal/identity/record_id.zig");
    _ = @import("internal/identity/record_cursor.zig");
    _ = @import("internal/identity/album_id.zig");
    _ = @import("internal/http/query.zig");
    _ = @import("internal/index/postgres_track_store.zig");
    _ = @import("internal/index/postgres_composed_track_store.zig");
    _ = @import("internal/index/postgres_read.zig");
    _ = @import("internal/index/playback_store.zig");
    _ = @import("internal/index/postgres_playback_store.zig");
    _ = @import("internal/index/verified_list_store.zig");
    _ = @import("internal/index/search_store.zig");
    _ = @import("internal/index/postgres_search_store.zig");
    _ = @import("internal/index/postgres_verified_list_store.zig");
    _ = @import("internal/metrics/play_metric_store.zig");
    _ = @import("internal/metrics/artist_metric_store.zig");
    _ = @import("internal/metrics/postgres_play_metric_store.zig");
    _ = @import("internal/metrics/postgres_artist_metric_store.zig");
    _ = @import("internal/metrics/postgres_platform_stats_store.zig");
    _ = @import("internal/identity/playlist_id.zig");
    _ = @import("internal/identity/scoped_record_cursor.zig");
    _ = @import("internal/cache/lru.zig");
    _ = @import("internal/ingest/cached_signing_key_resolver.zig");
    _ = @import("internal/ingest/catalog_reconciler.zig");
    _ = @import("internal/delivery/blob_mirror.zig");
    _ = @import("internal/delivery/served_files.zig");
    _ = @import("internal/delivery/duration_probe.zig");
    _ = @import("internal/delivery/waveform_probe.zig");
    _ = @import("api/waveforms.zig");
    _ = @import("internal/moderation/log.zig");
    _ = @import("internal/moderation/postgres_log.zig");
    _ = @import("internal/moderation/group_access.zig");
    _ = @import("internal/moderation/postgres_agent_keys.zig");
    _ = @import("internal/moderation/postgres_labels.zig");
    _ = @import("internal/quota/postgres_quota.zig");
    _ = @import("api/moderation.zig");
    _ = @import("api/labels.zig");
    _ = @import("internal/moderation/labeler.zig");
    _ = @import("internal/delivery/postgres_mirror_store.zig");
    _ = @import("internal/delivery/public_media.zig");
    _ = @import("internal/identity/actor_identity_refresher.zig");
    _ = @import("internal/identity/postgres_actor_identity_store.zig");
    _ = @import("internal/ingest/catalog_reconcile_runner.zig");
    _ = @import("internal/ingest/stream_runner.zig");
    _ = @import("internal/ingest/record_apply.zig");
    _ = @import("internal/atproto/json_record.zig");
    _ = @import("internal/ingest/postgres_relay_cursor.zig");
    _ = @import("internal/ingest/postgres_repository_candidates.zig");
    _ = @import("internal/net/pinned_tls.zig");
    _ = @import("internal/application/track_mentions.zig");
    _ = @import("api/mentions.zig");
    _ = @import("internal/ingest/relay_cursor.zig");
    _ = @import("internal/ingest/repository_source.zig");
    _ = @import("internal/ingest/repository_candidates.zig");
    _ = @import("internal/ingest/repair_runner.zig");
    _ = @import("internal/net/safe_endpoint.zig");
    _ = @import("internal/ingest/projector.zig");
    _ = @import("internal/ingest/signing_key.zig");
    _ = @import("internal/ingest/zat_repository_source.zig");
    _ = @import("internal/ingest/zat_pds_repository_source.zig");
    _ = @import("internal/ingest/zat_signing_key_resolver.zig");
    _ = @import("internal/ingest/watched_repositories.zig");
    _ = @import("internal/projection/list_change.zig");
    _ = @import("internal/projection/profile_change.zig");
    _ = @import("internal/projection/like_change.zig");
    _ = @import("internal/projection/comment_change.zig");
    _ = @import("internal/projection/like_counts.zig");
    _ = @import("internal/projection/track_change.zig");
    _ = @import("internal/projection/snapshot_verifier.zig");
    _ = @import("internal/projection/record_proof_verifier.zig");
    _ = @import("internal/projection/list_store.zig");
    _ = @import("internal/projection/postgres_list_store.zig");
    _ = @import("internal/projection/track_store.zig");
    _ = @import("internal/projection/postgres_track_store.zig");
    _ = @import("internal/projection/profile_store.zig");
    _ = @import("internal/projection/postgres_profile_store.zig");
    _ = @import("internal/projection/like_store.zig");
    _ = @import("internal/projection/postgres_like_store.zig");
    _ = @import("internal/projection/comment_store.zig");
    _ = @import("internal/projection/postgres_comment_store.zig");
    _ = @import("internal/index/postgres_comment_query_store.zig");
    _ = @import("internal/application/list_track_comments.zig");
    _ = @import("internal/projection/postgres_record_rejection_store.zig");
    _ = @import("internal/projection/postgres_verified_commit_store.zig");
    _ = @import("internal/projection/postgres_verified_snapshot_store.zig");
    _ = @import("internal/projection/repository_head.zig");
    _ = @import("internal/projection/record_rejection.zig");
    _ = @import("internal/projection/verified_commit.zig");
    _ = @import("internal/projection/verified_snapshot.zig");
    _ = @import("internal/jams/model.zig");
    _ = @import("internal/jams/store.zig");
    _ = @import("internal/jams/people.zig");
    _ = @import("internal/jams/queue_record.zig");
    _ = @import("internal/coordinator/preferences.zig");
    _ = @import("internal/account/terms.zig");
    _ = @import("internal/jams/auth.zig");
    _ = @import("internal/coordinator/server.zig");
    _ = @import("internal/uploads/admission.zig");
    _ = @import("internal/uploads/inspection.zig");
    _ = @import("server.zig");
    _ = @import("internal/client_app.zig");
    _ = @import("internal/telemetry.zig");
}

fn logDatabaseUser(pool: *pg.Pool) void {
    var row = (pool.row("SELECT current_user::text", .{}) catch |err| {
        std.log.warn("could not read current database user: {}", .{err});
        return;
    }) orelse return;
    defer row.deinit() catch {};
    const user = row.get([]const u8, 0) catch return;
    std.log.info("worker connected to postgres as {s}", .{user});
}
