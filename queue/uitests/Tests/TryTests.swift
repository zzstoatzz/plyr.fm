import XCTest

/// Uses the signed-out app the way a person would. Every step leaves a screenshot and a line starting with "TRY".
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var step = 0
  let began = Date()

  override func setUp() {
    continueAfterFailure = true
    executionTimeAllowance = 300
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
    sleep(3)
  }

  func play() {
    if mini.waitForExistence(timeout: 3) { return }
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'")).firstMatch
    if !row.waitForExistence(timeout: 30) { shot("nothing-to-play"); say(app.debugDescription) }
    row.tap()
    check(mini.waitForExistence(timeout: 20), "a tap on play brings up the player")
  }

  func openPlayer() {
    mini.tap()
    check(close.waitForExistence(timeout: 10), "now playing opens")
    sleep(2)
  }

  /// Taps where the tabs are, and says whether the open tab changed.
  func tabsAnswer(_ words: String) {
    var answers: [String] = []
    for word in ["library", "home"] {
      let one = tab(word)
      guard one.waitForExistence(timeout: 5) else { answers.append("\(word): no such tab"); continue }
      let frame = one.frame
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
      sleep(2)
      answers.append("\(word): \(tab(word).isSelected)")
      shot("tab-\(word)")
    }
    check(answers == ["library: true", "home: true"], "\(words): tabs answer (\(answers.joined(separator: ", ")))")
  }

  func visit(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr.next://\(path)")!)
    let open = springboard.buttons["Open"].firstMatch
    if open.waitForExistence(timeout: 5) { open.tap() }
    sleep(2)
  }

  func shareSheetUp() -> Bool { app.otherElements["ActivityListView"].waitForExistence(timeout: 8) || app.navigationBars["UIActivityContentView"].waitForExistence(timeout: 2) }

  func closeShareSheet() {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
    sleep(2)
    if app.otherElements["ActivityListView"].exists {
      let x = app.otherElements["ActivityListView"].buttons["Close"].firstMatch
      if x.exists { x.tap() } else { app.swipeDown(velocity: .fast) }
      sleep(2)
    }
  }

  /// How far down a word sits, or nothing when it isn't there.
  func header(_ start: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch }
  func any(_ part: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch }
  var undo: XCUIElement { app.buttons.matching(NSPredicate(format: "label ENDSWITH 'undo'")).firstMatch }

  /// A list started from home, an album added to it, and two songs of your own.
  func fill() {
    launch(); play()
    for turn in 1...2 {
      let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More options for'")).element(boundBy: turn)
      if more.waitForExistence(timeout: 10) { more.tap() }
      let add = app.buttons["add to queue"].firstMatch
      check(add.waitForExistence(timeout: 8), "a track's menu can queue it"); add.tap(); sleep(2)
    }
    visit("album/alb_xbtmt2zjwlrfegqvch7fboei.3mkfq2n6pek2n")
    let album = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Add fort knox'")).firstMatch
    check(album.waitForExistence(timeout: 20), "the album can be queued"); album.tap(); sleep(2)
    visit("queue")
    let hint = app.buttons["got it"].firstMatch
    if hint.waitForExistence(timeout: 4) { hint.tap() }
    sleep(2)
  }

  func test01Clear() {
    fill(); shot("full")
    for name in ["your songs", "from fort knox", "from latest tracks"] {
      let clear = button("Clear \(name)")
      check(clear.waitForExistence(timeout: 8), "\(name) has a clear")
      if !clear.isHittable { app.swipeUp(velocity: .slow); sleep(1) }
      let count = header(name).label
      clear.tap(); usleep(150_000); shot("clearing"); sleep(1); shot("cleared")
      check(!button("Clear \(name)").exists, "\(name) is gone")
      check(undo.waitForExistence(timeout: 3), "undo is offered"); undo.tap(); sleep(2); shot("undone")
      check(header(name).label == count, "undo brings back \(count)")
    }
  }

  func test02Button() {
    fill(); shot("full")
    let keep = app.buttons["Keep playing"].firstMatch
    check(keep.waitForExistence(timeout: 8), "keep playing has a button")
    check(keep.isSelected, "it is lit to begin with")
    keep.tap(); usleep(700_000); shot("off"); sleep(1)
    check(!keep.isSelected, "a tap turns it off")
    keep.tap(); usleep(700_000); shot("on"); sleep(5)
    check(keep.isSelected, "another turns it on")
    for name in ["your songs", "from fort knox", "from latest tracks"] {
      let clear = button("Clear \(name)")
      if !clear.waitForExistence(timeout: 5) { say("no clear for \(name)"); continue }
      if !clear.isHittable { app.swipeUp(velocity: .slow); sleep(1) }
      clear.tap(); sleep(8)
    }
    app.swipeDown(); sleep(4); shot("only-keep-playing")
    check(header("keep playing").exists, "its tracks have a heading")
    keep.tap(); sleep(5); shot("nothing-next")
    check(keep.exists && !keep.isSelected, "with nothing next the button is still there")
    keep.tap(); sleep(6); shot("filled-again")
  }

  // hold a song of the album and carry it above the first of your songs
  func test03Drag() {
    fill()
    let rows = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '"))
    let album = header("from fort knox").frame, yours = header("your songs").frame
    let from = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 160, dy: album.maxY + 40))
    let to = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 160, dy: yours.maxY + 20))
    say("rows \(rows.count), \(header("your songs").label), \(header("from fort knox").label)")
    shot("before")
    from.press(forDuration: 0.8, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.5); usleep(100_000); shot("dropped"); sleep(1); shot("settled")
    say("now \(header("your songs").label), \(header("from fort knox").label)")
    check(header("your songs").label.contains("3 tracks"), "a song dragged up is one of yours")
    check(header("from fort knox").label.contains("2 tracks"), "the album has one fewer")
  }

  func test04Look() {
    fill(); shot("top"); app.swipeUp(velocity: .slow); sleep(1); shot("down"); app.swipeUp(velocity: .slow); sleep(1); shot("further")
  }
}
