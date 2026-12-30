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

  /// plays, loses the connection with 20 s of the song here, waits for the sound to run out and presses pause and play:
  /// the player itself waits, and the app gives up on it after 15 s. Returns where it broke off.
  func breakOff(_ how: String = "cut") -> Double {
    ask("mode/limit"); launch()
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'")).firstMatch
    _ = row.waitForExistence(timeout: 30); row.tap()
    check(mini.waitForExistence(timeout: 20), "a tap on play brings up the player")
    check(until(40) { $0.contains("playing=true") && !$0.contains("at=0.0") }, "it plays")
    mini.tap(); _ = close.waitForExistence(timeout: 10)
    let got = app.buttons["got it"].firstMatch
    if got.waitForExistence(timeout: 3) { got.tap() }
    shot("playing"); ask("mode/\(how)")
    check(until(60) { $0.contains("playing=false") && !$0.contains("at=0.0") }, "the sound runs out"); shot("ran-out")
    let broke = at()
    app.buttons["Pause"].firstMatch.tap(); sleep(1); app.buttons["Play"].firstMatch.tap(); shot("pressed-play")
    check(until(30) { $0.contains("ready=false") || !$0.contains("error=null") }, "the app sees the drop")
    shot("broke-off"); say("PASS? state \(state()) broke at \(broke)")
    return broke
  }

  func test65Before() { _ = breakOff(); sleep(8); shot("after"); say("PASS? state \(state())") }

  /// the next song is asked for while the connection is gone, which comes back 20 s later
  func test66NextWhileGone() {
    ask("mode/back"); launch()
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'")).firstMatch
    _ = row.waitForExistence(timeout: 30); row.tap()
    check(until(40) { $0.contains("playing=true") && !$0.contains("at=0.0") }, "it plays")
    mini.tap(); _ = close.waitForExistence(timeout: 10)
    let got = app.buttons["got it"].firstMatch
    if got.waitForExistence(timeout: 3) { got.tap() }
    ask("mode/cut"); app.buttons["Next"].firstMatch.tap(); sleep(18); shot("next-while-gone"); say("PASS? state \(state())")
    ask("mode/back")
    check(until(25) { $0.contains("playing=true") && $0.contains("ready=true") }, "it plays by itself once the connection is back"); shot("next-plays")
  }

  func test70Back() {
    let broke = breakOff(); sleep(6); shot("still-gone"); say("PASS? state \(state())")
    ask("mode/back")
    check(until(30) { $0.contains("playing=true") && $0.contains("error=null") && $0.contains("ready=true") }, "it plays again by itself")
    let now = at(); check(now > broke - 5 && now < broke + 12, "from where it broke off (\(now))")
    moves("after the drop", from: broke); shot("plays-again")
  }

  func test71PausedMeanwhile() {
    let broke = breakOff()
    let pause = app.buttons["Pause"].firstMatch
    say("PASS? pause there: \(pause.exists)"); pause.tap(); sleep(1); shot("paused")
    ask("mode/back"); var quiet = true
    for _ in 0..<30 { if state().contains("playing=true") { quiet = false }; sleep(1) }
    check(quiet, "paused stays paused"); shot("still-paused"); say("PASS? state \(state())")
    app.buttons["Play"].firstMatch.tap()
    check(until(30) { $0.contains("playing=true") && $0.contains("ready=true") }, "play plays it")
    sleep(2); let now = at(); check(now > broke - 6 && now < broke + 12, "from where it broke off (\(now))"); shot("played")
  }

  func test72Gone() {
    _ = breakOff()
    check(until(120) { !$0.contains("error=null") }, "it says so in the end"); sleep(1); shot("gave-up"); say("PASS? state \(state())")
    ask("mode/back"); app.buttons["Play"].firstMatch.tap()
    check(until(30) { $0.contains("playing=true") }, "play still works after that"); shot("played")
  }

  func test73NextMeanwhile() {
    _ = breakOff(); ask("mode/back"); app.buttons["Next"].firstMatch.tap()
    check(until(30) { $0.contains("playing=true") && $0.contains("ready=true") }, "the next song plays")
    sleep(12); let now = at(); check(now > 4 && now < 20, "from its start, and nothing pulls it back (\(now))"); shot("next")
  }
}
