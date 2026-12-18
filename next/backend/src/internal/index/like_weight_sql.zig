//! How much one like moves a ranking. Each person's likes count fully up to
//! `daily_budget` in a UTC day; past that, every like they made that day counts
//! budget/total, so liking the whole catalog in one sitting moves rankings no
//! more than `daily_budget` likes would. Like counts shown on tracks stay raw.

pub const daily_budget = "30.0";

/// When a like happened for rankings: its own createdAt, but never later
/// than when we first saw it, so a future-dated like can't hold a chart.
pub fn datedUs(comptime alias: []const u8) []const u8 {
    return "LEAST(" ++ alias ++ ".record_created_at_us, " ++ alias ++ ".indexed_at_us)";
}

/// A CTE body: live likes per person per UTC day, for `collection`.
pub fn dailyCounts(comptime collection: []const u8) []const u8 {
    return "SELECT d.owner_did, " ++ datedUs("d") ++ " / 86400000000 AS day, count(*)::float8 AS likes\n" ++
        "  FROM plyr_index.like_records AS d\n" ++
        "  WHERE d.collection = " ++ collection ++ " AND NOT d.deleted AND d.record_created_at_us IS NOT NULL\n" ++
        "  GROUP BY 1, 2";
}

/// Joins `days` (a dailyCounts CTE) to the like row `alias`.
pub fn joinDay(comptime days: []const u8, comptime alias: []const u8) []const u8 {
    return "JOIN " ++ days ++ " ON " ++ days ++ ".owner_did = " ++ alias ++ ".owner_did AND " ++
        days ++ ".day = " ++ datedUs(alias) ++ " / 86400000000";
}

/// Weight of one like, from its joined day.
pub fn weight(comptime days: []const u8) []const u8 {
    return "LEAST(1.0, " ++ daily_budget ++ " / " ++ days ++ ".likes)";
}
