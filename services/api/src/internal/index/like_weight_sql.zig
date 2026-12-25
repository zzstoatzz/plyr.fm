//! How much one like moves a ranking. Each person's likes count fully up to
//! `daily_budget` in a UTC day; past that, every like they made that day counts
//! budget/total, so liking the whole catalog in one sitting moves rankings no
//! more than `daily_budget` likes would. Like counts shown on tracks stay raw.
//! Days come from createdAt, which the liker writes: backdating each like to
//! a different day gets past the budget. Nothing server-side survives a
//! replay (first-seen times all become the replay), so this is the limit.

pub const daily_most = "30";
pub const daily_budget = daily_most ++ ".0";

/// When a like happened for rankings: its own createdAt, but never later
/// than when we first saw it, so a future-dated like can't hold a chart.
pub fn datedUs(comptime alias: []const u8) []const u8 {
    return "LEAST(" ++ alias ++ ".record_created_at_us, " ++ alias ++ ".indexed_at_us)";
}

/// A CTE body: the UTC days on which a person went past `daily_budget`, with
/// how many live likes they made, for `collection`, from the day holding
/// `since_us` (a bigint SQL expression, NULL for all time). Most people never
/// have such a day, so joining it back costs next to nothing.
/// createdAt bounds the scan too, since a like is never dated after it.
pub fn overBudgetDays(comptime collection: []const u8, comptime since_us: []const u8) []const u8 {
    const day_start = "(" ++ since_us ++ ") / 86400000000 * 86400000000";
    return "SELECT d.owner_did, " ++ datedUs("d") ++ " / 86400000000 AS day, count(*)::float8 AS likes\n" ++
        "  FROM plyr_index.like_records AS d\n" ++
        "  WHERE d.collection = " ++ collection ++ " AND NOT d.deleted AND d.record_created_at_us IS NOT NULL\n" ++
        "    AND (" ++ since_us ++ " IS NULL OR (d.record_created_at_us >= " ++ day_start ++
        " AND " ++ datedUs("d") ++ " >= " ++ day_start ++ "))\n" ++
        "  GROUP BY 1, 2 HAVING count(*) > " ++ daily_most;
}

/// Joins `days` (an overBudgetDays CTE) to a like by its owner and datedUs.
pub fn joinDay(comptime days: []const u8, comptime owner: []const u8, comptime dated_us: []const u8) []const u8 {
    return "LEFT JOIN " ++ days ++ " ON " ++ days ++ ".owner_did = " ++ owner ++ " AND " ++
        days ++ ".day = " ++ dated_us ++ " / 86400000000";
}

/// Weight of one like, from its joined day if that went over.
pub fn weight(comptime days: []const u8) []const u8 {
    return "COALESCE(" ++ daily_budget ++ " / " ++ days ++ ".likes, 1.0)";
}
