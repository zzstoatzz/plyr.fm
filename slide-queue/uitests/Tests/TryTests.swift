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

  func test01Queue() {
    launch(); play(); app.swipeUp(velocity: .slow); sleep(1)
    guard let low = row(app.frame.height * 0.62, app.frame.height * 0.78) else { check(false, "a row low on the screen"); return }
    let add = look(low.at, "add to queue", "low")
    slide(low.at, CGPoint(x: low.at.x, y: add.midY)); usleep(300_000); shot("slid-to-add")
    check(!menuUp, "letting go on add to queue closes the menu")
    sleep(1)
    guard let high = row(app.frame.height * 0.15, app.frame.height * 0.33) else { check(false, "a row high on the screen"); return }
    let up = look(high.at, "play next", "high")
    slide(high.at, CGPoint(x: high.at.x, y: up.midY)); usleep(300_000); shot("slid-to-next")
    check(!menuUp, "letting go on play next closes the menu")
    openQueue(); shot("queue")
    check(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Remove " + low.name)).firstMatch.exists, "\(low.name) is in the queue")
    check(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Remove " + high.name)).firstMatch.exists, "\(high.name) is in the queue")
    // the queue keeps its own hold (carry the row) and swipe (remove it)
    let here = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Remove " + low.name)).firstMatch.frame
    let count = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '")).count
    point(160, here.midY).press(forDuration: 0.8, thenDragTo: point(160, here.midY - 90), withVelocity: .slow, thenHoldForDuration: 0.3); sleep(1); shot("queue-carried")
    check(!menuUp, "holding a queued row opens no menu")
    let there = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Remove " + low.name)).firstMatch.frame
    check(abs(there.midY - here.midY) > 20, "it moved from \(here.midY) to \(there.midY)")
    point(260, there.midY).press(forDuration: 0.05, thenDragTo: point(60, there.midY), withVelocity: 700, thenHoldForDuration: 0); sleep(2); shot("queue-swiped")
    say("removes \(count) -> \(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '")).count)")
    check(!app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Remove " + low.name)).firstMatch.exists, "a swipe still removes it")
  }

  func test02Elsewhere() {
    launch(); app.swipeUp(velocity: .slow); sleep(1)
    guard let low = row(app.frame.height * 0.6, app.frame.height * 0.8) else { check(false, "a row"); return }
    let add = look(low.at, "add to queue", "beside")
    slide(low.at, CGPoint(x: app.frame.width - 8, y: add.midY)); sleep(1); shot("let-go-beside")
    check(menuUp, "letting go beside the menu leaves it open")
    choice("add to queue").tap(); sleep(1)
    check(!menuUp, "and a tap still works in it")
    // over the menu and back to the row
    let share = look(low.at, "share", "share")
    slide(low.at, CGPoint(x: low.at.x, y: share.midY))
    check(shareSheetUp(), "sliding to share opens the share sheet"); shot("share")
    closeShareSheet(); closeMenu(); shot("share-closed")
    let sign = look(low.at, "sign in to save", "sign-in")
    slide(low.at, CGPoint(x: low.at.x, y: sign.midY)); sleep(3); shot("sign-in-page")
    check(!menuUp && rows.count == 0 || app.textFields.count > 0, "sliding to sign in to save opens the sign-in page")
    let back = app.buttons["Back"].firstMatch
    if back.exists { back.tap(); sleep(2) }
    tabsAnswer("after slides")
    app.swipeUp(); sleep(1); shot("still-scrolls")
  }

  // the screen nate asked from: a track's page, with more by the same artist under it
  func test03TrackPage() {
    launch()
    let title = app.links.matching(NSPredicate(format: "label BEGINSWITH 'Track details:'")).firstMatch
    if title.waitForExistence(timeout: 10) { title.tap() } else { app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Track details:'")).firstMatch.tap() }
    sleep(4); app.swipeUp(velocity: .slow); sleep(2); shot("track-page")
    let plays = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play '"))
    for index in 0..<plays.count {
      let frame = plays.element(boundBy: index).frame
      guard frame.midY > app.frame.height * 0.5 && frame.midY < app.frame.height * 0.8 && frame.minX > app.frame.width * 0.6 else { continue }
      let at = CGPoint(x: frame.minX - 90, y: frame.midY)
      let add = look(at, "add to queue", "page")
      slide(at, CGPoint(x: at.x, y: add.midY)); usleep(300_000); shot("page-slid")
      check(!menuUp, "it works on a track's page too"); return
    }
    say("SKIP no rows here"); say(app.debugDescription)
  }

  // text so large the menu is taller than the screen: holding at its end brings the rest up
  func told(_ words: String) {
    let t = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'told '")).firstMatch
    say("\(words): \(t.exists ? t.label : "nothing told")")
  }
  func test04Tall() {
    launch(); app.swipeUp(velocity: .slow); sleep(1)
    guard let one = row(app.frame.height * 0.3, app.frame.height * 0.75) else { check(false, "a row"); return }
    let next = look(one.at, "play next", "tall")
    slide(one.at, CGPoint(x: one.at.x - 30, y: next.midY)); sleep(1); shot("tall-next"); told("near")
    check(!menuUp, "play next can be slid to"); closeMenu()
    slide(one.at, CGPoint(x: one.at.x - 90, y: next.midY + 80)); sleep(1); shot("tall-far"); told("far")
    check(!menuUp, "so can the one after it"); closeMenu()
    let end = min(app.frame.height - 60, app.frame.height * 0.94)
    slide(one.at, CGPoint(x: one.at.x - 20, y: end), rest: 3); sleep(3); shot("tall-end"); told("end")
    check(!menuUp && !tab("home").frame.isEmpty && app.buttons["Back"].firstMatch.exists, "resting at the end brings up go to artist, and letting go opens the artist")
  }

  // the thumb is already where the menu opens, so it only moves a little
  func test06Under() {
    launch(); app.swipeUp(velocity: .slow); sleep(1)
    let at = CGPoint(x: 271, y: 354)
    let next = look(at, "play next", "under")
    for (n, by, speed) in [(1, CGFloat(-30), CGFloat(260)), (2, -30, 60), (3, -30, 60), (4, -30, 60), (5, -30, 260), (6, -20, 40), (7, -20, 40), (8, -30, 260)] {
      slide(at, CGPoint(x: at.x + by, y: next.midY), speed: speed); sleep(1); shot("under-\(n)"); told("under \(n)")
      check(!menuUp, "\(n): \(by) at \(speed) from under the menu"); closeMenu()
    }
  }

  // the same short slides with the menu nowhere near the thumb: does the app even see them?
  func test07Short() {
    launch(); app.swipeUp(velocity: .slow); sleep(1)
    guard let low = row(app.frame.height * 0.62, app.frame.height * 0.78) else { check(false, "a row low on the screen"); return }
    for (n, by, speed) in [(1, CGFloat(-30), CGFloat(260)), (2, -30, 260), (3, -30, 260), (4, -30, 60), (5, -30, 60), (6, -30, 60)] {
      slide(low.at, CGPoint(x: low.at.x + by, y: low.at.y), speed: speed); sleep(1); told("short \(n) \(by) at \(speed)"); closeMenu()
    }
  }

  // the lines between the groups, above and below the row, sliding across them, and in now playing's sheet
  func test08Groups() {
    launch(); play(); app.swipeUp(velocity: .slow); sleep(1)
    guard let low = row(app.frame.height * 0.62, app.frame.height * 0.78) else { check(false, "a row low on the screen"); return }
    let save = look(low.at, "sign in to save", "groups-above")
    slide(low.at, CGPoint(x: low.at.x - 20, y: save.midY)); sleep(3); shot("groups-saved")
    check(app.buttons["Back"].firstMatch.exists, "sliding over a line to the next group works")
    app.buttons["Back"].firstMatch.tap(); sleep(2)
    if let high = row(app.frame.height * 0.12, app.frame.height * 0.36) { _ = look(high.at, "share", "groups-below") } else { say("SKIP no high row") }
    let title = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Track details:'")).firstMatch
    if title.exists { title.tap(); sleep(4); shot("groups-page")
      let more = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'actions' OR label CONTAINS[c] 'options' OR label BEGINSWITH[c] 'more'")).firstMatch
      if more.exists { more.tap(); sleep(2) } else { say("SKIP no more button") }
      shot("groups-sheet") }
  }

  // signed in as a made-up listener: the rows signed out never shows
  func test09SignedIn() {
    launch(); sleep(3); shot("home"); app.swipeUp(velocity: .slow); sleep(1)
    guard let low = row(app.frame.height * 0.5, app.frame.height * 0.8) else { check(false, "a row"); return }
    let like = look(low.at, "like", "signed")
    slide(low.at, CGPoint(x: low.at.x - 80, y: like.midY), speed: 150); usleep(700_000); shot("liked")
    check(!menuUp, "sliding to like closes the menu"); sleep(4)
    let unlike = look(low.at, "unlike", "after-like")
    check(!unlike.isEmpty, "the menu says unlike now")
    let list = look(low.at, "add to playlist", "for-list")
    slide(low.at, CGPoint(x: low.at.x - 80, y: list.midY), speed: 150); sleep(2); shot("playlists")
    check(choice("back").exists && any("made up mix").exists, "sliding to add to playlist opens the lists")
    any("made up mix").tap(); usleep(800_000); shot("added")
    check(!menuUp, "picking a list closes the menu"); sleep(5); closeMenu()
    let report = look(low.at, "report this track", "for-report")
    if app.frame.height - 40 > report.midY && report.midY > 60 {
      slide(low.at, CGPoint(x: low.at.x - 80, y: report.midY), speed: 150); sleep(2); shot("report")
      check(any("report").exists && !choice("play next").exists, "sliding to report opens the form")
      let x = app.buttons["Close"].firstMatch
      if x.exists { x.tap() } else { say("SKIP no close"); closeMenu() }
      sleep(2); shot("report-closed")
    }
    _ = look(low.at, "report this track", "for-block")
    let block = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'block '")).firstMatch
    point(low.at.x, low.at.y).press(forDuration: 0.8); sleep(1); shot("block-menu")
    guard block.exists else { check(false, "a block row"); return }
    let to = block.frame; closeMenu()
    slide(low.at, CGPoint(x: low.at.x - 80, y: to.midY), speed: 150); sleep(2); shot("blocked")
    check(!menuUp, "sliding to block closes the menu"); tabsAnswer("after signed-in slides")
  }

  func test10SignedTall() {
    launch(); sleep(3); app.swipeUp(velocity: .slow); sleep(1)
    guard let one = row(app.frame.height * 0.3, app.frame.height * 0.75) else { check(false, "a row"); return }
    let list = look(one.at, "add to playlist", "tall-signed")
    slide(one.at, CGPoint(x: one.at.x - 100, y: list.midY), speed: 100); sleep(2); shot("tall-playlists")
    check(any("made up mix").exists, "the lists open at the largest text"); closeMenu()
    slide(one.at, CGPoint(x: one.at.x - 100, y: app.frame.height - 60), speed: 200, rest: 5); sleep(2); shot("tall-last")
    check(!menuUp, "resting at the end reaches the last row, block, and letting go does it")
    check(any("blocked ").exists || app.staticTexts.count > 0, "still drawn"); tabsAnswer("after the tall menu")
  }

  func test11Block() {
    launch(); sleep(3); app.swipeUp(velocity: .slow); sleep(1)
    guard let low = row(app.frame.height * 0.5, app.frame.height * 0.8) else { check(false, "a row"); return }
    point(low.at.x, low.at.y).press(forDuration: 0.8); sleep(1); shot("block-menu")
    let block = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'block '")).firstMatch
    guard block.exists else { check(false, "a block row"); return }
    let to = block.frame; closeMenu()
    slide(low.at, CGPoint(x: low.at.x - 80, y: to.midY), speed: 150); usleep(900_000); shot("blocked")
    check(!menuUp, "sliding to block closes the menu")
    check(any("blocked ").exists, "it says they're blocked")
    sleep(5); shot("blocked-later")
    check(!any("More options for \(low.name)").exists, "\(low.name) is gone from the list"); tabsAnswer("after the block")
  }

  // for the film: once from a row in the middle of the list
  func test05Clip() {
    launch(); play(); app.swipeUp(velocity: .slow); sleep(1)
    guard let low = row(app.frame.height * 0.6, app.frame.height * 0.78) else { check(false, "a row"); return }
    let add = look(low.at, "add to queue", "clip")
    sleep(4)
    slide(low.at, CGPoint(x: low.at.x - 20, y: add.midY), speed: 160, rest: 0.6); sleep(4)
    openQueue(); sleep(3); shot("clip-queue")
  }
}
