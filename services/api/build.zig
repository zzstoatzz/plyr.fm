const std = @import("std");
const audio_format = @import("src/internal/media/audio_format.zig");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const openssl_include_path = b.option(
        std.Build.LazyPath,
        "openssl_include_path",
        "OpenSSL include directory forwarded to pg.zig",
    );
    const openssl_lib_path = b.option(
        std.Build.LazyPath,
        "openssl_lib_path",
        "OpenSSL library directory forwarded to pg.zig",
    );
    if ((openssl_include_path == null) != (openssl_lib_path == null))
        @panic("openssl_include_path and openssl_lib_path must be supplied together");

    const root_module = b.createModule(.{
        .root_source_file = b.path("src/main.zig"),
        .target = target,
        .optimize = optimize,
    });
    root_module.addAnonymousImport("upload_contract", .{
        .root_source_file = b.path(b.option([]const u8, "upload_contract", "Shared upload policy contract") orelse "upload_contract.json"),
    });
    const audio_format_ts = "../../packages/core/src/audio-format.gen.ts";
    const write_audio_format = b.addUpdateSourceFiles();
    write_audio_format.addBytesToSource(audio_format.renderTypeScript(b.allocator) catch @panic("OOM"), audio_format_ts);
    b.step("gen-audio-format", "Render packages/core/src/audio-format.gen.ts from the zig audio format table").dependOn(&write_audio_format.step);
    root_module.addAnonymousImport("migration_0029_like_counts", .{
        .root_source_file = b.path("migrations/0029_add_track_like_counts.sql"),
    });
    root_module.addAnonymousImport("migration_0030_like_counts", .{
        .root_source_file = b.path("migrations/0030_like_counts_statement_triggers.sql"),
    });
    root_module.addAnonymousImport("migration_0072_like_counts", .{
        .root_source_file = b.path("migrations/0072_count_likes_per_track.sql"),
    });
    root_module.addAnonymousImport("migration_0032_track_tags", .{
        .root_source_file = b.path("migrations/0032_add_verified_track_tags.sql"),
    });
    root_module.addAnonymousImport("migration_0033_tag_annotations", .{
        .root_source_file = b.path("migrations/0033_add_legacy_tag_annotations.sql"),
    });
    root_module.addAnonymousImport("migration_0034_tag_normalization", .{
        .root_source_file = b.path("migrations/0034_normalize_derived_tags.sql"),
    });
    root_module.addAnonymousImport("migration_0035_queue_records", .{
        .root_source_file = b.path("migrations/0035_add_queue_records.sql"),
    });
    root_module.addAnonymousImport("migration_0046_jam_room_records", .{
        .root_source_file = b.path("migrations/0046_add_jam_room_records.sql"),
    });
    root_module.addAnonymousImport("migration_0036_account_preferences", .{
        .root_source_file = b.path("migrations/0036_add_account_preferences.sql"),
    });
    root_module.addAnonymousImport("migration_0078_terms_acceptances", .{
        .root_source_file = b.path("migrations/0078_add_terms_acceptances.sql"),
    });
    root_module.addAnonymousImport("migration_0037_account_labels", .{
        .root_source_file = b.path("migrations/0037_add_account_label_policies.sql"),
    });
    root_module.addAnonymousImport("migration_0038_download_policy", .{
        .root_source_file = b.path("migrations/0038_add_track_download_policy.sql"),
    });
    root_module.addAnonymousImport("migration_0048", .{
        .root_source_file = b.path("migrations/0048_add_moderation_log.sql"),
    });
    root_module.addAnonymousImport("migration_0055_measured_durations", .{
        .root_source_file = b.path("migrations/0055_add_track_measured_durations.sql"),
    });
    root_module.addAnonymousImport("migration_0077_list_member_adds", .{
        .root_source_file = b.path("migrations/0077_add_list_member_adds.sql"),
    });
    root_module.addAnonymousImport("migration_0062_track_waveforms", .{
        .root_source_file = b.path("migrations/0062_add_track_waveforms.sql"),
    });
    root_module.addAnonymousImport("migration_0073_waveform_audio_key", .{
        .root_source_file = b.path("migrations/0073_key_waveforms_on_audio.sql"),
    });
    root_module.addAnonymousImport("migration_0049", .{
        .root_source_file = b.path("migrations/0049_add_moderation_labels.sql"),
    });
    root_module.addAnonymousImport("migration_0075_moderation_agents", .{
        .root_source_file = b.path("migrations/0075_add_moderation_agents_and_rules.sql"),
    });
    root_module.addAnonymousImport("migration_0064_quota", .{
        .root_source_file = b.path("migrations/0064_add_quota.sql"),
    });
    root_module.addAnonymousImport("migration_0065_scan_holds", .{
        .root_source_file = b.path("migrations/0065_add_scan_holds.sql"),
    });
    root_module.addAnonymousImport("migration_0047_track_record_json", .{
        .root_source_file = b.path("migrations/0047_add_track_record_json.sql"),
    });
    root_module.addAnonymousImport("migration_0039_notification_seen", .{
        .root_source_file = b.path("migrations/0039_add_notification_seen.sql"),
    });
    root_module.addAnonymousImport("migration_0099_notifications", .{
        .root_source_file = b.path("migrations/0099_add_notifications.sql"),
    });
    root_module.addAnonymousImport("migration_0100_share_records", .{
        .root_source_file = b.path("migrations/0100_add_share_records.sql"),
    });
    root_module.addAnonymousImport("migration_0043_legacy_album_covers", .{
        .root_source_file = b.path("migrations/0043_add_legacy_album_covers.sql"),
    });
    root_module.addAnonymousImport("migration_0040_space_copies", .{
        .root_source_file = b.path("migrations/0040_add_space_copies.sql"),
    });
    root_module.addAnonymousImport("migration_0051_space_removals", .{
        .root_source_file = b.path("migrations/0051_add_space_removals.sql"),
    });
    root_module.addAnonymousImport("migration_0052_drop_space_removals", .{
        .root_source_file = b.path("migrations/0052_drop_space_removals.sql"),
    });
    root_module.addAnonymousImport("migration_0079_access_records", .{
        .root_source_file = b.path("migrations/0079_add_access_records.sql"),
    });
    root_module.addAnonymousImport("migration_0044_legacy_track_links", .{
        .root_source_file = b.path("migrations/0044_add_legacy_track_links.sql"),
    });
    root_module.addAnonymousImport("migration_0090_track_files", .{
        .root_source_file = b.path("migrations/0090_files_public_tracks_name.sql"),
    });
    root_module.addAnonymousImport("migration_0091_old_site_files", .{
        .root_source_file = b.path("migrations/0091_old_site_files_public_tracks_name.sql"),
    });
    root_module.addAnonymousImport("migration_0092_cover_files", .{
        .root_source_file = b.path("migrations/0092_covers_public_records_name.sql"),
    });
    root_module.addAnonymousImport("migration_0093_closed_files_go", .{
        .root_source_file = b.path("migrations/0093_closed_files_go.sql"),
    });
    root_module.addAnonymousImport("migration_0094_open_files", .{
        .root_source_file = b.path("migrations/0094_files_something_public_names.sql"),
    });
    root_module.addAnonymousImport("migration_0095_track_versions", .{
        .root_source_file = b.path("migrations/0095_versions_of_a_track.sql"),
    });
    root_module.addAnonymousImport("migration_0096_own_files", .{
        .root_source_file = b.path("migrations/0096_files_are_their_owners.sql"),
    });
    root_module.addAnonymousImport("migration_0097_version_room", .{
        .root_source_file = b.path("migrations/0097_versions_past_the_room.sql"),
    });
    root_module.addAnonymousImport("migration_0098_first_buckets", .{
        .root_source_file = b.path("migrations/0098_songs_from_the_first_buckets.sql"),
    });
    root_module.addAnonymousImport("migration_0071_legacy_audio_copies", .{
        .root_source_file = b.path("migrations/0071_add_legacy_audio_copies.sql"),
    });
    const zat_module = b.dependency("zat", .{
        .target = target,
        .optimize = optimize,
    }).module("zat");
    const websocket_module = b.dependency("websocket", .{
        .target = target,
        .optimize = optimize,
    }).module("websocket");
    zat_module.addImport("websocket", websocket_module);
    root_module.addImport("zat", zat_module);
    root_module.addImport("websocket", websocket_module);
    const pg_dependency = if (openssl_include_path) |include_path|
        b.dependency("pg", .{
            .target = target,
            .optimize = optimize,
            .openssl = true,
            .openssl_include_path = include_path,
            .openssl_lib_path = openssl_lib_path.?,
        })
    else
        b.dependency("pg", .{
            .target = target,
            .optimize = optimize,
            .openssl = true,
        });
    root_module.addImport("pg", pg_dependency.module("pg"));
    // httpz is assembled here, as zds does, so it shares next's websocket
    // module instead of building a second copy with a clashing options file
    const httpz_module = b.createModule(.{
        .root_source_file = b.dependency("httpz", .{}).path("src/httpz.zig"),
        .target = target,
        .optimize = optimize,
        .link_libc = true,
        .imports = &.{
            .{ .name = "metrics", .module = b.dependency("metrics", .{ .target = target, .optimize = optimize }).module("metrics") },
            .{ .name = "websocket", .module = websocket_module },
        },
    });
    const httpz_options = b.addOptions();
    httpz_options.addOption(bool, "httpz_blocking", false);
    httpz_module.addOptions("build", httpz_options);
    root_module.addImport("httpz", httpz_module);
    root_module.addImport("redis", b.dependency("redis", .{
        .target = target,
        .optimize = optimize,
    }).module("redis"));
    root_module.addImport("logfire", b.dependency("logfire", .{
        .target = target,
        .optimize = optimize,
    }).module("logfire"));

    const executable = b.addExecutable(.{
        .name = "plyr-backend",
        .root_module = root_module,
    });
    b.installArtifact(executable);

    const run_command = b.addRunArtifact(executable);
    run_command.step.dependOn(b.getInstallStep());
    run_command.addPassthruArgs();

    const run_step = b.step("run", "Run the selected backend process role");
    run_step.dependOn(&run_command.step);

    const test_filter = b.option([]const u8, "test-filter", "Run tests whose names contain this text");
    const tests = b.addTest(.{
        .root_module = root_module,
        .filters = if (test_filter) |filter| &.{filter} else &.{},
    });
    const run_tests = b.addRunArtifact(tests);
    run_tests.has_side_effects = true;
    const test_step = b.step("test", "Run Zig backend tests");
    test_step.dependOn(&run_tests.step);

    // One audio format table for zig and TS. Its tests read core (the
    // rendered TS copy, which must not be stale, and the shared corpus), so
    // they get their own module: the image build sees only backend.
    const audio_format_module = b.createModule(.{
        .root_source_file = b.path("src/internal/media/audio_format_conformance.zig"),
        .target = target,
        .optimize = optimize,
    });
    audio_format_module.addAnonymousImport("audio_format_ts", .{ .root_source_file = b.path(audio_format_ts) });
    const audio_corpus = b.addOptions();
    audio_corpus.addOptionPathDirectory("path", b.path("../../packages/core/tests/fixtures/audio"));
    audio_format_module.addOptions("audio_corpus", audio_corpus);
    const audio_format_tests = b.addTest(.{
        .root_module = audio_format_module,
        .filters = if (test_filter) |filter| &.{filter} else &.{},
    });
    test_step.dependOn(&b.addRunArtifact(audio_format_tests).step);

    // declared before the lazy fetch, which reruns configure without it
    const cases = b.option(u64, "fuzz-cases", "cases per property (default: HEGEL_TEST_CASES, else 100)");
    const only = b.option([]const u8, "fuzz-only", "run the property groups whose name contains this");
    if (b.option(bool, "hegel", "build the property harnesses with the native Hegel engine") orelse false) {
        // same mode as the harness: an optimized engine sends the whole harness through LLVM,
        // a minute more to compile and no faster to run (measured 2026-12-24)
        const hegel_dep = b.lazyDependency("hegel", .{ .target = target, .optimize = optimize });
        if (hegel_dep) |hegel| {
            const fuzz_module = b.createModule(.{
                .root_source_file = b.path("src/fuzz.zig"),
                .target = target,
                .optimize = optimize,
                .imports = &.{
                    .{ .name = "hegel", .module = hegel.module("hegel") },
                    .{ .name = "zat", .module = root_module.import_table.get("zat").? },
                    .{ .name = "pg", .module = root_module.import_table.get("pg").? },
                    .{ .name = "redis", .module = root_module.import_table.get("redis").? },
                },
            });
            // the stores' test schemas embed migrations, so the harnesses
            // see every one the backend does
            for (root_module.import_table.keys(), root_module.import_table.values()) |name, module| {
                if (std.mem.startsWith(u8, name, "migration_")) fuzz_module.addImport(name, module);
            }
            const fuzz = b.addExecutable(.{ .name = "fuzz", .root_module = fuzz_module });
            const run_fuzz = b.addRunArtifact(fuzz);
            run_fuzz.has_side_effects = true;
            if (cases) |n| run_fuzz.setEnvironmentVariable("HEGEL_TEST_CASES", b.fmt("{d}", .{n}));
            // an option, not only the environment: zig caches the configured
            // graph with the environment it was built under
            if (only) |name| run_fuzz.setEnvironmentVariable("FUZZ_ONLY", name);
            // CI saves what this compiles (.tangled/ci/api-packages): the Hegel engine and pg's openssl
            // bindings take most of a clean build and only change with build.zig.zon
            const dependencies = b.addExecutable(.{ .name = "dependencies", .root_module = b.createModule(.{
                .root_source_file = b.addWriteFiles().add("dependencies.zig", "comptime {\n    _ = @import(\"hegel\");\n    _ = @import(\"pg\");\n}\npub fn main() void {}\n"),
                .target = target,
                .optimize = optimize,
                .imports = &.{
                    .{ .name = "hegel", .module = hegel.module("hegel") },
                    .{ .name = "pg", .module = root_module.import_table.get("pg").? },
                },
            }) });
            b.step("dependencies", "compile what only changes with build.zig.zon").dependOn(&dependencies.step);
            b.step("fuzz", "run the property harnesses over untrusted-input parsers").dependOn(&run_fuzz.step);
            b.step("install-fuzz", "build the property harnesses for hegel-campaign").dependOn(&b.addInstallArtifact(fuzz, .{}).step);
            b.step("install-campaign", "install the pinned Hegel campaign runner").dependOn(&b.addInstallArtifact(hegel.artifact("hegel-campaign"), .{}).step);
        }
    }

    const collection_bench_module = b.createModule(.{
        .root_source_file = b.path("src/bench_collection.zig"),
        .target = target,
        .optimize = optimize,
    });
    collection_bench_module.addImport("zat", root_module.import_table.get("zat").?);
    const collection_bench = b.addExecutable(.{ .name = "bench-collection", .root_module = collection_bench_module });
    const run_collection_bench = b.addRunArtifact(collection_bench);
    b.step("bench-collection", "Read and verify public collection proofs without database writes").dependOn(&run_collection_bench.step);

    const snapshot_bench_module = b.createModule(.{
        .root_source_file = b.path("src/bench_snapshot.zig"),
        .target = target,
        .optimize = optimize,
    });
    snapshot_bench_module.addImport("zat", b.dependency("zat", .{
        .target = target,
        .optimize = optimize,
    }).module("zat"));
    const snapshot_bench = b.addExecutable(.{
        .name = "bench-snapshot",
        .root_module = snapshot_bench_module,
    });
    const run_snapshot_bench = b.addRunArtifact(snapshot_bench);
    const snapshot_bench_step = b.step(
        "bench-snapshot",
        "Benchmark authenticated complete-repository list extraction",
    );
    snapshot_bench_step.dependOn(&run_snapshot_bench.step);
}
