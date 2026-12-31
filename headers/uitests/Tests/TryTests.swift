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

  func visit(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr.next://\(path)")!)
    let open = springboard.buttons["Open"].firstMatch
    if open.waitForExistence(timeout: 4) { open.tap() }
    sleep(3)
  }

  /// the words are in the middle of the screen, near its top
  func middle(_ words: String) {
    let all = app.staticTexts.matching(NSPredicate(format: "label == %@", words)).allElementsBoundByIndex.map(\.frame).filter { $0.minY < 130 && $0.width > 0 }
    let screen = app.frame.midX
    check(all.contains { abs($0.midX - screen) < 1.5 }, "\(words) is in the middle: \(all) screen \(screen)")
  }

  func test1Tabs() {
    launch(); sleep(4); shot("home")
    for word in ["search", "library", "sign in"] { let one = tab(word); _ = one.waitForExistence(timeout: 5); one.tap(); sleep(2); shot("tab-\(word.replacingOccurrences(of: " ", with: "-"))") }
  }

  func test2Pages() {
    launch(); sleep(2)
    for (path, words) in [("settings", "settings"), ("stats", "stats"), ("radio", "radio"), ("queue", "queue"), ("playlists", "playlists"), ("icon-packs", "icon packs"), ("liked", "liked tracks"), ("upload", "upload"),
      ("track/trk_xbtmt2zjwlrfegqvch7fboei.3m5a4whfkt52p", "track"), ("album/alb_t44345nyd7jmxfs5hxs4doch.3n4vzksn3a32v", "album"), ("playlist/pls_t44345nyd7jmxfs5hxs4doch.3n52j4dyhj22c", "playlist"), ("u/did:plc:vs3hnzq2daqbszxlysywzy54", "artist"), ("atlas", "atlas")] {
      visit(path); if words == "atlas" { sleep(6) }
      shot(words.replacingOccurrences(of: " ", with: "-")); middle(words)
    }
    app.buttons["Back"].firstMatch.tap(); sleep(2); shot("went-back")
  }

  func test3NowPlaying() {
    launch()
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'")).firstMatch
    _ = row.waitForExistence(timeout: 30); row.tap()
    check(mini.waitForExistence(timeout: 20), "a tap on play brings up the player")
    mini.tap(); _ = close.waitForExistence(timeout: 10); sleep(2)
    let got = app.buttons["got it"].firstMatch
    if got.exists { got.tap(); sleep(1) }
    shot("now-playing"); middle("now playing")
    button("More for").tap(); sleep(1); app.buttons["sleep timer"].firstMatch.tap(); sleep(1); shot("timer-sheet")
    let end = app.buttons.matching(NSPredicate(format: "label CONTAINS 'end of'")).firstMatch
    if end.exists { end.tap(); sleep(2); shot("timer-on"); middle("now playing") } else { say("no end-of-track choice") }
  }

  /// pages opened by tapping, with a picture just after each tap and one at rest
  func test4Taps() {
    launch(); sleep(4)
    for round in 1...2 {
      for (link, page) in [("Stats", "find an artist"), ("Radio", "always on"), ("Atlas", "regions")] {
        app.links[link].firstMatch.tap(); shot("\(round)-\(link)-tapped")
        let there = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", page)).firstMatch
        check(there.waitForExistence(timeout: 12), "\(link) opens, round \(round)"); shot("\(round)-\(link)")
        app.buttons["Back"].firstMatch.tap(); shot("\(round)-\(link)-back"); sleep(2)
      }
    }
    visit("icon-packs"); sleep(3); shot("icon-packs")
  }

  func test5Station() {
    launch(); sleep(2); app.links["Radio"].firstMatch.tap(); sleep(4)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.27, dy: 0.28)).tap(); sleep(8); shot("station")
    let live = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'live'")).allElementsBoundByIndex.map(\.frame).filter { $0.minY < 130 }
    say("PASS? station title \(live) screen \(app.frame.midX)")
  }
}
