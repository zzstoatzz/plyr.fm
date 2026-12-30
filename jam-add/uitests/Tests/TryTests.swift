import XCTest

/// Uses the signed-out app the way a person would. Every step leaves a screenshot and a line starting with "TRY".
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var step = 0
  let began = Date()

  override func setUp() {
    continueAfterFailure = true
    executionTimeAllowance = 400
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

  func adds(_ at: Int = 0) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Add ' AND label ENDSWITH ' to the jam'")).element(boundBy: at) }
  func hittable(_ find: () -> XCUIElement) -> XCUIElement { for _ in 0..<6 { if find().exists && find().isHittable { break }; app.swipeUp(velocity: .slow); sleep(1) }; return find() }
  func go(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr:///\(path)")!)
    let ask = springboard.buttons["Open"]; if ask.waitForExistence(timeout: 5) { ask.tap() }
    sleep(5)
  }
  var playNow: XCUIElement { app.buttons.matching(NSPredicate(format: "label ENDSWITH 'play now'")).firstMatch }
  func has(_ words: String) -> Bool { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.exists }

  /// a guest in a jam taps songs, skips to one, and reads the queue
  func test70Add() {
    launch()
    sleep(16); shot("home-in-a-jam")
    check(adds().waitForExistence(timeout: 20), "songs show +")
    let first = hittable { adds() }; let title = String(first.label.dropFirst(4).dropLast(11))
    let before = mini.label
    first.tap(); sleep(1); shot("added")
    check(playNow.exists, "the message offers play now")
    check(app.buttons["\(title) is up next in the jam"].firstMatch.waitForExistence(timeout: 5), "its + turned into a check")
    check(mini.label == before, "the song that was on is still on: \(mini.label)")
    sleep(6)
    let second = hittable { adds() }; let title2 = String(second.label.dropFirst(4).dropLast(11))
    second.tap(); sleep(1); shot("added-another")
    if playNow.exists { playNow.tap(); sleep(4); shot("play-now") }
    check(mini.label.contains(title2), "play now skipped to \(title2): \(mini.label)")
    go("queue"); shot("jam-queue")
    check(has("jam queue"), "it is titled jam queue")
    check(has(title), "the first song is still in line")
    let low = app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.7)), high = app.coordinate(withNormalizedOffset: CGVector(dx: 0.7, dy: 0.25))
    low.press(forDuration: 0.02, thenDragTo: high); sleep(2); shot("jam-queue-down"); low.press(forDuration: 0.02, thenDragTo: high); sleep(2); shot("jam-queue-further"); app.swipeDown(); app.swipeDown(); sleep(1)
    let songs = app.buttons["Add songs to the jam"].firstMatch
    check(songs.exists, "add songs is there")
    if songs.exists { songs.tap(); sleep(4); shot("search") }
    tab("library").tap(); sleep(3); shot("library")
  }

  /// the jam's own page, an artist's page and the radio
  func test71Pages() {
    launch(); sleep(14)
    go("jam/did:plc:madeuphostmadeuphostmade~k"); shot("jam-page")
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Open the jam'")).firstMatch
    check(row.exists, "up next opens the queue"); if row.exists { row.tap(); sleep(3); shot("queue-from-the-jam") }
    go("u/plyr.fm"); shot("artist")
    let whole = app.descendants(matching: .any)["hero-play"].firstMatch
    check(whole.waitForExistence(timeout: 10), "an artist has a big button"); say("PASS it says \(whole.label)")
    app.swipeUp(velocity: .slow); sleep(2); shot("artist-down"); if whole.isHittable { whole.tap(); sleep(1); shot("artist-added") }
    go("radio"); shot("radio")
    let station = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Listen to '")).firstMatch
    if station.exists { say("PASS station: \(station.label)"); station.tap(); sleep(1); shot("radio-asks") }
    check(has("leave jam"), "the radio asks to leave the jam first")
  }
}
