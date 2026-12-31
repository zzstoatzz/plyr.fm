// Isolated test build. Never linked into the shipped worker.
pub const fixture = true;
pub const main = @import("main.zig").main;
