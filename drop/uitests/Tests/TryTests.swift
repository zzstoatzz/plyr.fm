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

  func test70NextComesBack() { nextWhileGone(); sleep(8); ask("mode/back"); plays("it plays by itself once the connection is back"); shot("plays") }
  func test71NextPaused() {
    nextWhileGone(); let pause = app.buttons["Pause"].firstMatch; say("PASS? pause there: \(pause.exists)"); pause.tap(); sleep(1); shot("paused")
    ask("mode/back"); quiet(); app.buttons["Play"].firstMatch.tap(); plays("play plays it"); shot("plays")
  }
  func test72NextGone() {
    nextWhileGone(); check(until(90) { !$0.contains("error=null") }, "it says so in the end"); sleep(1); shot("gave-up"); say("PASS? state \(state())")
    ask("mode/back"); app.buttons["Play"].firstMatch.tap(); plays("play works after that"); shot("plays")
  }
  func test73NextTwice() {
    nextWhileGone(); ask("mode/back"); app.buttons["Next"].firstMatch.tap(); plays("the song after plays"); sleep(20)
    let now = at(); check(now > 10 && now < 32, "nothing pulls it back (\(now))"); shot("plays")
  }
  func test80PartwayComesBack() { let broke = breakOff(); sleep(6); ask("mode/back"); plays("it goes on by itself"); from(broke); shot("goes-on") }
  func test81PartwayPaused() {
    let broke = breakOff(); app.buttons["Pause"].firstMatch.tap(); sleep(1); shot("paused"); ask("mode/back"); quiet()
    app.buttons["Play"].firstMatch.tap(); plays("play plays it"); from(broke); shot("plays")
  }
  func test82PartwayGone() {
    let broke = breakOff(); check(until(90) { !$0.contains("error=null") }, "it says so in the end"); sleep(1); shot("gave-up"); say("PASS? state \(state())")
    ask("mode/back"); app.buttons["Play"].firstMatch.tap(); plays("play works after that"); from(broke); shot("plays")
  }
  func test83PartwayNext() {
    _ = breakOff(); ask("mode/back"); app.buttons["Next"].firstMatch.tap(); plays("the next song plays"); sleep(20)
    let now = at(); check(now > 10 && now < 32, "from its start, and nothing pulls it back (\(now))"); shot("next")
  }
}
