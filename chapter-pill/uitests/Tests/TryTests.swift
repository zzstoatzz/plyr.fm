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

  func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate { app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)) }
  var rows: XCUIElementQuery { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More options for'")) }
  func choice(_ word: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", word)).firstMatch }
  var menuUp: Bool { app.buttons["Close menu"].firstMatch.exists }
  func closeMenu() { if menuUp { point(app.frame.width - 12, 80).tap(); sleep(1) } }

  /// A row of the list whose middle is between two heights.
  func row(_ top: CGFloat, _ bottom: CGFloat) -> (name: String, at: CGPoint)? {
    for turn in 0..<4 {
      for index in 0..<rows.count {
        let one = rows.element(boundBy: index), frame = one.frame
        if frame.midY > top && frame.midY < bottom && frame.midX < app.frame.width && frame.midX > 0 {
          return (one.label.replacingOccurrences(of: "More options for ", with: ""), CGPoint(x: frame.minX - 60, y: frame.midY))
        }
      }
      say("no row between \(top) and \(bottom), turn \(turn)")
      app.swipeUp(velocity: .slow); sleep(1)
    }
    return nil
  }

  /// Holds, lets go, and says where the menu put a choice.
  func look(_ at: CGPoint, _ word: String, _ words: String) -> CGRect {
    point(at.x, at.y).press(forDuration: 0.8); sleep(1)
    check(menuUp, "\(words): a hold let go in place leaves the menu open"); shot("\(words)-menu")
    let frame = choice(word).frame
    say("\(words): held \(at), \(word) at \(frame)")
    closeMenu()
    check(!menuUp, "\(words): a tap beside it closes it")
    return frame
  }
  func slide(_ at: CGPoint, _ to: CGPoint, speed: CGFloat = 260, rest: TimeInterval = 0.4) {
    point(at.x, at.y).press(forDuration: 0.8, thenDragTo: point(to.x, to.y), withVelocity: XCUIGestureVelocity(speed), thenHoldForDuration: rest)
  }
  func openQueue() {
    visit("queue")
    let hint = app.buttons["got it"].firstMatch
    if hint.waitForExistence(timeout: 4) { hint.tap() }
    sleep(2)
  }

  var line: XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'now: '")).firstMatch }
  /// The mix with seventeen chapters, playing, on now playing.
  func mix() {
    launch(); visit("track/trk_so3ysj7gypel6w7mixdfjhkh.3myaz63gfp722"); sleep(4)
    let play = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play'")).firstMatch
    if play.waitForExistence(timeout: 20) { play.tap() } else { shot("no-play"); say(app.debugDescription) }
    check(mini.waitForExistence(timeout: 20), "the mix plays"); openPlayer()
    let hint = app.buttons["got it"].firstMatch
    if hint.waitForExistence(timeout: 3) { hint.tap(); sleep(1) }
    check(line.waitForExistence(timeout: 20), "the chapter line is there"); shot("now-playing")
  }
  func drag(_ dx: CGFloat, _ dy: CGFloat, speed: CGFloat, rest: TimeInterval) {
    let at = line.frame
    point(at.midX, at.midY).press(forDuration: 0.6, thenDragTo: point(at.midX + dx, at.midY + dy), withVelocity: XCUIGestureVelocity(speed), thenHoldForDuration: rest)
  }
  func test01Hold() {
    mix(); let first = line.label
    say("at drag one \(Date().timeIntervalSince(began))")
    drag(0, -100, speed: 50, rest: 1.2); sleep(2); shot("slow-up")
    let second = line.label; check(second != first, "a slow drag up jumps ahead: \(first) -> \(second)")
    drag(0, -200, speed: 700, rest: 1); sleep(2); shot("quick-up")
    let third = line.label; check(third != second, "a quick one goes further: \(third)")
    drag(0, 90, speed: 60, rest: 1); sleep(2); shot("down")
    check(line.label != third, "dragging down goes back: \(line.label)")
  }
  func test02Browse() {
    mix(); let first = line.label
    line.tap(); sleep(1); shot("open")
    let up = line.frame.midY - 80
    point(200, up).press(forDuration: 0.02, thenDragTo: point(200, up - 60), withVelocity: 900, thenHoldForDuration: 0); sleep(2); shot("flicked")
    check(line.label == first, "rolling alone changes nothing")
    point(200, up).tap(); sleep(2); shot("picked")
    check(line.label != first, "a tap jumps there: \(line.label)")
    let now = line.label; line.tap(); sleep(1); point(60, 160).tap(); sleep(1); shot("closed")
    check(line.label == now, "a tap outside only closes it"); check(close.exists, "now playing is still open")
  }
  func test03Keep() {
    mix(); let first = line.label
    drag(130, -90, speed: 120, rest: 1); sleep(2); shot("sideways"); check(line.label == first, "sliding off to the side changes nothing")
    point(line.frame.midX, line.frame.midY).press(forDuration: 1); sleep(1); shot("held-still"); point(60, 160).tap(); sleep(1)
    check(line.label == first, "a still hold changes nothing"); check(close.exists, "now playing is still open")
    let art = app.frame.height * 0.3
    point(200, art).press(forDuration: 0.05, thenDragTo: point(200, art + 450), withVelocity: 1200, thenHoldForDuration: 0); sleep(2); shot("pulled")
    check(!close.exists, "pulling the page down still closes it")
  }
}
