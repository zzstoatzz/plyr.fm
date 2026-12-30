import XCTest

/// Walks the signed-out app and photographs it. Every step leaves a screenshot and a line starting with "TRY".
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var step = 0

  override func setUp() { continueAfterFailure = true }

  func say(_ words: String) { print("TRY \(name) \(words)") }

  func shot(_ words: String) {
    step += 1
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    let test = name.replacingOccurrences(of: "-[TryTests ", with: "").replacingOccurrences(of: "]", with: "")
    picture.name = "\(test)-\(String(format: "%02d", step))-\(words)"
    picture.lifetime = .keepAlways
    add(picture)
  }

  func check(_ ok: Bool, _ words: String) { say("\(ok ? "PASS" : "FAIL") \(words)"); XCTAssertTrue(ok, words) }
  func button(_ start: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch }
  var mini: XCUIElement { button("Open now playing") }
  var close: XCUIElement { app.buttons["Close"].firstMatch }

  func launch() {
    app.launch()
    _ = app.segmentedControls.firstMatch.waitForExistence(timeout: 40)
    sleep(5)
  }

  func visit(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr.next://\(path)")!)
    let open = springboard.buttons["Open"].firstMatch
    if open.waitForExistence(timeout: 4) { open.tap() }
    sleep(5)
  }

  func look(_ words: String, middle: Bool = true) {
    shot(words)
    if middle { app.swipeUp(); sleep(1); shot("\(words)-down") }
    for _ in 1...5 { app.swipeUp(velocity: .fast) }
    sleep(2); shot("\(words)-end")
  }

  func play() {
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'")).firstMatch
    check(row.waitForExistence(timeout: 30), "there is something to play")
    if !row.isHittable { app.swipeUp(); sleep(1) }
    row.tap()
    check(mini.waitForExistence(timeout: 20), "a tap on play brings up the player")
    sleep(2)
  }

  /// Whole and on the first screen: an element cut by an edge or behind another isn't.
  func fits(_ one: XCUIElement, _ words: String) {
    guard one.waitForExistence(timeout: 5) else { check(false, "\(words): not there"); return }
    let frame = one.frame, screen = app.frame
    check(one.isHittable && screen.insetBy(dx: -1, dy: -1).contains(frame), "\(words) is on the screen \(frame)")
  }

  func testPlayer() {
    launch(); shot("home"); play(); shot("home-playing")
    mini.tap()
    check(close.waitForExistence(timeout: 10), "now playing opens"); sleep(3); shot("hint")
    for word in ["Share", "Queue"] { fits(app.buttons[word].firstMatch, "\(word), with the hint") }
    let got = app.buttons["got it"].firstMatch
    if got.waitForExistence(timeout: 5) { fits(got, "got it"); got.tap(); sleep(2) } else { check(false, "the hint shows") }
    shot("after-hint")
    for word in ["Share", "Queue", "Next", "Pause"] { fits(app.buttons[word].firstMatch, word) }
    let comments = button("Show comments")
    if comments.waitForExistence(timeout: 4) { comments.tap(); sleep(2); shot("comments"); button("Show the cover").tap(); sleep(2) }
    app.swipeUp(); sleep(1); shot("details"); app.swipeUp(); sleep(1); shot("details-end")
    for _ in 1...3 where !button("More for").exists { app.swipeDown(); sleep(1) }
    if !button("More for").exists { shot("no-menu-button"); return }
    button("More for").tap(); sleep(2); shot("more-menu")
  }

  /// Does every letter typed into search arrive? At once, then the way a person types, then after a wait.
  func testTyping() {
    launch(); visit("search")
    let field = app.textFields.firstMatch
    check(field.waitForExistence(timeout: 10), "there is a search field")
    let value = { (field.value as? String) ?? "" }
    field.tap(); sleep(3)
    field.typeText("jazz"); sleep(3); say("at once: \(value())"); shot("at-once")
    app.buttons["Clear search"].firstMatch.tap(); sleep(2)
    for letter in ["j", "a", "z", "z"] { app.keys[letter].firstMatch.tap(); say("key \(letter): \(value())"); sleep(1) }
    shot("keys"); check(value() == "jazz", "tapping the keys types jazz (\(value()))")
    app.buttons["Clear search"].firstMatch.tap(); sleep(2)
    for letter in ["b", "l", "u", "e", "s"] { app.keys[letter].firstMatch.tap() }
    sleep(3); shot("keys-fast"); check(value() == "blues", "tapping fast types blues (\(value()))")
    app.swipeUp(); sleep(1); shot("results")
  }

  func testRadio() { launch(); visit("radio"); look("radio"); visit("u/zzstoatzz.io"); shot("artist") }

  /// Its own line, not squeezed in beside its neighbors.
  func wide(_ words: String) {
    let one = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", words)).firstMatch
    guard one.waitForExistence(timeout: 8) else { check(false, "\(words): not there"); return }
    say("\(words) frame \(one.frame)")
  }
  func testJam() {
    launch()
    visit("?stage=there"); mini.tap(); sleep(4); shot("elsewhere-player"); wide("you’re in a jam"); wide("join the jam here")
    app.swipeUp(); sleep(1); shot("elsewhere-player-down"); close.tap(); sleep(2)
    visit("queue"); shot("elsewhere-queue")
    visit("jam/did%3Aplc%3Ajune~k?stage=in"); shot("jam"); wide("Up next"); app.swipeUp(); sleep(1); shot("jam-end")
    visit("jam/did%3Aplc%3Amara~k?stage=permission"); shot("needs"); app.swipeUp(); sleep(1); shot("needs-end")
  }
  func testPills() {
    launch()
    visit("u/zzstoatzz.io"); shot("artist"); app.swipeUp(); sleep(1); wide("Play "); wide("Shuffle "); shot("artist-down")
    visit("playlist/KeyError: 'data'"); shot("playlist"); app.swipeUp(); sleep(1); shot("playlist-down")
    visit("stats"); app.swipeUp(); sleep(1); shot("stats-down")
  }
  func testPages() {
    launch(); look("home")
    visit("track/trk_xbtmt2zjwlrfegqvch7fboei.3n44wsrakms2z"); look("track")
    visit("u/zzstoatzz.io"); look("artist")
    visit("stats"); look("stats")
    visit("radio"); look("radio", middle: false)
  }

  func testForms() {
    launch()
    visit("search"); shot("search")
    let field = app.textFields.firstMatch
    if field.waitForExistence(timeout: 5) { field.tap(); field.typeText("jazz"); sleep(4); shot("search-typing"); app.swipeUp(); sleep(1); shot("search-results") } else { say("FAIL no search field") }
    visit("library"); look("library", middle: false)
    visit("login"); look("login", middle: false)
    visit("settings"); look("settings")
    visit("queue"); shot("queue")
  }
}
