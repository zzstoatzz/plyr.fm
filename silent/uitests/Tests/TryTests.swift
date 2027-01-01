import XCTest

/// Uses the signed-out app the way a person would. Every step leaves a screenshot and a line starting with "TRY".
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var step = 0
  let began = Date()

  override func setUp() {
    continueAfterFailure = true
    executionTimeAllowance = 600
  }

  func say(_ words: String) { print("TRY \(name) \(words)") }

  func shot(_ words: String) {
    step += 1
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    let test = name.replacingOccurrences(of: "-[TryTests ", with: "").replacingOccurrences(of: "]", with: "")
    picture.name = "\(test)-\(String(format: "%02d", step))-\(words)"
    picture.lifetime = .keepAlways
    add(picture)
    say("shot \(step) \(words)")
  }

  func check(_ ok: Bool, _ words: String) { say("\(ok ? "PASS" : "FAIL") \(words)"); XCTAssertTrue(ok, words) }

  func button(_ start: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch }
  var mini: XCUIElement { button("Open now playing") }
  var close: XCUIElement { app.buttons["Close"].firstMatch }
  func tab(_ word: String) -> XCUIElement { app.segmentedControls.buttons[word].firstMatch }

  func launch() {
    app.launch()
    _ = app.segmentedControls.firstMatch.waitForExistence(timeout: 40)
  }

  @discardableResult func ask(_ path: String) -> String {
    let done = expectation(description: path); var said = ""
    URLSession.shared.dataTask(with: URL(string: "http://localhost:8123/\(path)")!) { data, _, _ in said = String(data: data ?? Data(), encoding: .utf8) ?? ""; done.fulfill() }.resume()
    wait(for: [done], timeout: 10)
    return said
  }
  func state() -> String { ask("last") }
  func at() -> Double { Double(state().components(separatedBy: "at=").last?.components(separatedBy: " ").first ?? "") ?? -1 }
  func until(_ seconds: Int, _ ok: (String) -> Bool) -> Bool {
    for _ in 0..<seconds { if ok(state()) { return true }; sleep(1) }
    return false
  }
  func moves(_ words: String, from: Double) {
    let first = at(); sleep(4); let then = at()
    say("PASS? \(words): \(first) -> \(then), broke at \(from)")
    check(then > first + 2, "\(words): the song is moving")
  }

  /// a song playing in now playing, with the whole connection there
  func playing() {
    ask("mode/back"); launch()
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'")).firstMatch
    _ = row.waitForExistence(timeout: 30); row.tap()
    check(until(60) { $0.contains("playing=true") && !$0.contains("at=0.0") }, "it plays")
    mini.tap(); _ = close.waitForExistence(timeout: 10)
    let got = app.buttons["got it"].firstMatch
    if got.waitForExistence(timeout: 3) { got.tap() }
  }
  /// loses the connection and asks for the next song
  func nextWhileGone() { playing(); ask("mode/cut"); app.buttons["Next"].firstMatch.tap(); sleep(8); shot("next-while-gone"); say("PASS? state \(state())") }
  /// loses the connection partway through a song, and says where
  func breakOff() -> Double {
    playing(); check(until(30) { _ in self.at() > 8 }, "eight seconds in")
    let broke = at(); ask("mode/cut"); ask("fail")
    check(until(20) { $0.contains("ready=false") }, "the app sees the drop"); sleep(4); shot("broke-off"); say("PASS? state \(state()) broke at \(broke)")
    return broke
  }
  func quiet() { var quiet = true; for _ in 0..<45 { if state().contains("playing=true") { quiet = false }; sleep(1) }; check(quiet, "paused stays paused"); shot("still-paused"); say("PASS? state \(state())") }
  func plays(_ words: String) { check(until(30) { $0.contains("playing=true") && $0.contains("ready=true") && $0.contains("error=null") }, words) }
  func from(_ broke: Double) { let now = at(); check(now > broke - 3 && now < broke + 12, "from where it broke off (\(broke), now \(now))") }

  /// asks for the next song, which makes no sound
  func nextIsSilent(_ word: String) {
    playing(); ask("word/\(word)"); sleep(3); app.buttons["Next"].firstMatch.tap()
  }
  func keeps(_ seconds: UInt32, _ words: String) {
    sleep(seconds); let now = at()
    check(state().contains("playing=true") && state().contains("error=null") && now > 5, "\(words) (\(state()))")
  }
  func test90AwakeComesBack() {
    nextIsSilent("mute-waiting"); sleep(5); check(!state().contains("playing=true"), "silent at first")
    check(until(25) { $0.contains("playing=true") }, "it starts by itself"); keeps(20, "and keeps going"); shot("plays")
  }
  func test91PressPlays() {
    nextIsSilent("mute-paused"); check(until(30) { !$0.contains("error=null") }, "it says so"); shot("says-so")
    sleep(3); check(!state().contains("playing=true"), "and waits for a press")
    app.buttons["Play"].firstMatch.tap(); check(until(15) { $0.contains("playing=true") }, "play plays it"); keeps(20, "and it isn't cut off"); shot("plays")
  }
  func test92Asleep() {
    nextIsSilent("mute-waiting"); sleep(3); ask("sleep/30"); sleep(33)
    check(until(10) { !$0.contains("error=null") }, "it says so when it wakes"); sleep(8); check(!state().contains("playing=true"), "nothing starts by itself"); shot("awake")
    app.buttons["Play"].firstMatch.tap(); check(until(15) { $0.contains("playing=true") }, "play plays it"); keeps(20, "and it isn't cut off"); shot("plays")
  }
}
