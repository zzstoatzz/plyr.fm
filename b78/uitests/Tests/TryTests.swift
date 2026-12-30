import XCTest

/// Uses the signed-out app the way a person would. Every step leaves a screenshot and a line starting with "TRY".
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var step = 0
  let began = Date()

  override func setUp() {
    continueAfterFailure = true
    executionTimeAllowance = 2400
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

  // the first time only: the hint, and the room it leaves behind
  func test01Hint() {
    launch(); shot("home"); play(); sleep(2); openPlayer()
    let got = app.buttons["got it"].firstMatch
    check(got.waitForExistence(timeout: 10), "the hint shows the first time")
    let queue = app.buttons["Queue"].firstMatch, share = app.buttons["Share"].firstMatch
    shot("hint")
    let before = queue.frame
    got.tap(); shot("just-after"); sleep(2); shot("after")
    say("queue button \(before) -> \(queue.frame), share \(share.frame), screen \(app.frame)")
    check(!got.exists, "the hint is gone")
    check(queue.frame.midY > before.midY + 10, "the buttons take back the hint's room")
    close.tap(); sleep(2); shot("closed")
    check(!close.exists, "the arrow closes now playing")
    openPlayer(); shot("opened-again")
    check(!got.exists, "the hint stays away")
    app.swipeDown(velocity: .fast); sleep(2); shot("pulled-down")
    check(!close.exists, "a pull down closes now playing")
    tabsAnswer("after closing twice")
  }

  // the freeze: the page changes while the share sheet is over now playing
  func test02Freeze() {
    launch(); play(); sleep(1); openPlayer()
    app.buttons["Share"].firstMatch.tap()
    check(shareSheetUp(), "the share sheet is up"); shot("share-sheet")
    visit("search"); shot("page-changed")
    closeShareSheet(); shot("share-sheet-closed")
    if close.exists && close.isHittable { say("now playing is still open"); close.tap(); sleep(2) }
    tabsAnswer("page change under the share sheet")
  }

  func test03FreezeFromMenu() {
    launch(); play()
    button("More options for").tap()
    sleep(1); shot("track-menu")
    let share = app.buttons["share"].firstMatch
    guard share.waitForExistence(timeout: 5) else { say("SKIP no track menu here"); say(app.debugDescription); return }
    share.tap()
    check(shareSheetUp(), "the share sheet opens from a track's menu"); shot("share-sheet")
    visit("library"); shot("page-changed")
    closeShareSheet(); shot("share-sheet-closed")
    tabsAnswer("page change under a menu's share sheet")
  }

  func test04NextWhileOpen() {
    launch(); play(); openPlayer(); shot("first")
    for turn in 1...2 { app.buttons["Next"].firstMatch.tap(); sleep(4); shot("next-\(turn)") }
    check(close.exists, "now playing stays open as the track changes")
    close.tap(); sleep(2); shot("closed")
    say("player says: \(mini.label)")
    tabsAnswer("after changing tracks")
  }

  func test05Tuck() {
    launch(); play()
    let wide = mini.frame
    app.swipeUp(); sleep(2); shot("scrolled")
    let small = mini.frame
    say("player \(wide) -> \(small)")
    check(small.width < 100, "scrolling down tucks the player in")
    mini.tap(); check(close.waitForExistence(timeout: 8), "the tucked player opens now playing"); sleep(2); shot("open-from-tucked")
    close.tap(); sleep(2); shot("closed-to-tucked")
    app.swipeDown(); app.swipeDown(); sleep(2); shot("back-up")
    check(mini.frame.width > 100, "scrolling back brings the player out")
    tabsAnswer("after tucking")
  }

  func test06Radio() {
    launch(); visit("radio"); sleep(4); shot("stations")
    let station = button("Listen to")
    guard station.waitForExistence(timeout: 15) else { say("SKIP no station"); say(app.debugDescription); return }
    station.tap(); sleep(8); shot("tuned")
    let stop = app.buttons["Stop radio"].firstMatch
    if mini.exists { openPlayer(); shot("now-playing-live"); if close.exists { close.tap(); sleep(2) } }
    check(stop.waitForExistence(timeout: 8), "the player can stop the radio")
    stop.tap(); sleep(3); shot("stopped")
    tabsAnswer("after the radio")
  }

  func test07Slide() {
    launch()
    let home = tab("home").frame, library = tab("library").frame, last = app.segmentedControls.buttons.allElementsBoundByIndex.last!.frame
    let origin = app.coordinate(withNormalizedOffset: .zero)
    let at = { (frame: CGRect) in origin.withOffset(CGVector(dx: frame.midX, dy: frame.midY)) }
    at(home).press(forDuration: 0.1, thenDragTo: at(library), withVelocity: 200, thenHoldForDuration: 0.3); sleep(1); shot("slid-to-library")
    check(tab("library").isSelected, "a slide ends on library")
    at(library).press(forDuration: 0.1, thenDragTo: at(last), withVelocity: 500, thenHoldForDuration: 0.1); sleep(1); shot("slid-to-last")
    at(last).press(forDuration: 0.1, thenDragTo: at(home), withVelocity: 900, thenHoldForDuration: 0.1); sleep(1); shot("slid-home")
    check(tab("home").isSelected, "a fast slide ends on home")
    tabsAnswer("after sliding")
  }

  func test08SleepTimerAndLikers() {
    launch(); play(); openPlayer()
    button("More for").tap(); sleep(1); shot("more")
    let sleepRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'sleep'")).firstMatch
    if sleepRow.waitForExistence(timeout: 5) { sleepRow.tap(); sleep(1); shot("sleep-timer") } else { say("SKIP no sleep row") }
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap(); sleep(2); shot("sheet-closed")
    if close.exists { close.tap(); sleep(2) }
    tabsAnswer("after sheets over now playing")
  }

  func test09QueueEmptied() {
    launch(); play(); visit("queue"); sleep(2); shot("queue")
    let clear = app.buttons["Clear upcoming"].firstMatch
    if clear.waitForExistence(timeout: 5), clear.isEnabled { clear.tap(); sleep(1); shot("ask"); app.buttons.matching(NSPredicate(format: "label == 'Clear upcoming'")).allElementsBoundByIndex.last?.tap(); sleep(2) } else { say("nothing to clear") }
    shot("cleared")
    tabsAnswer("after emptying the queue")
  }

  func link(_ words: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr:///track/1667")!)
    let open = springboard.buttons["Open"].firstMatch
    if open.waitForExistence(timeout: 5) { open.tap() }
    sleep(4); shot(words)
  }

  // a link arrives while something is open over the page
  func test30Link() {
    launch(); play(); openPlayer(); link("link-over-now-playing")
    check(!close.exists, "now playing makes way for the link")
    tabsAnswer("after a link over now playing")
  }

  func test31LinkOverMenu() {
    launch(); play(); openPlayer()
    button("More for").tap(); sleep(1); shot("menu"); link("link-over-menu")
    check(!close.exists, "the menu and now playing make way for the link")
    tabsAnswer("after a link over a menu")
  }

  func test32LinkOverShare() {
    launch(); play(); openPlayer()
    app.buttons["Share"].firstMatch.tap(); check(shareSheetUp(), "the share sheet is up"); link("link-over-share")
    closeShareSheet(); sleep(2); shot("share-closed")
    check(!close.exists, "now playing goes once the share sheet has")
    tabsAnswer("after a link over the share sheet")
  }

  /// Down a page, away and back: the page has to be where it was, with no loader and nothing blank in between.
  func leaveAndReturn(_ path: String, _ words: String) {
    visit(path); sleep(5); app.swipeUp(velocity: .slow); sleep(1); app.swipeUp(velocity: .slow); sleep(2); shot("\(words)-before")
    let origin = app.coordinate(withNormalizedOffset: .zero)
    let at = { (word: String) -> XCUICoordinate in let f = self.tab(word).frame; return origin.withOffset(CGVector(dx: f.midX, dy: f.midY)) }
    let here = app.segmentedControls.buttons.allElementsBoundByIndex.first { $0.isSelected }?.label ?? "home"
    let away = here == "library" ? "home" : "library"
    let rows = { self.app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play '")).allElementsBoundByIndex.filter { $0.isHittable }.prefix(3).map { "\($0.label)@\(Int($0.frame.midY))" } }
    let before = rows()
    at(away).tap(); sleep(3); at(here).tap(); shot("\(words)-back-at-once"); sleep(2); shot("\(words)-back")
    let tapped = rows()
    at(here).press(forDuration: 0.1, thenDragTo: at(away), withVelocity: 300, thenHoldForDuration: 0.3); sleep(2)
    at(away).press(forDuration: 0.1, thenDragTo: at(here), withVelocity: 300, thenHoldForDuration: 0.3); shot("\(words)-slid-back")
    sleep(1); let slid = rows()
    say("\(words) rows \(before) | \(tapped) | \(slid)")
    check(!before.isEmpty && Array(before) == Array(tapped) && Array(before) == Array(slid), "\(words): same rows, same place after a tap and a slide")
  }
  func test40Artist() { launch(); leaveAndReturn("u/zzstoatzz.io", "artist") }
  func test41Atlas() { launch(); leaveAndReturn("", "home") }

  // a real link, the way Messages opens one: only works once Apple's copy of the link file has reached this simulator
  func test34RealLink() {
    launch(); app.terminate()
    XCUIDevice.shared.system.open(URL(string: "https://plyr.fm/track/1667")!)
    sleep(8); shot("real-link")
    check(app.state == .runningForeground, "a plyr.fm link opens the app, not Safari")
    say("in front: app \(app.state.rawValue)")
  }

  func test33LinkCold() { app.terminate(); link("link-cold"); launchedTabs() }
  func launchedTabs() { sleep(4); shot("cold-page"); tabsAnswer("after a link opened the app") }

  /// a made-up jam: the player on home, tucked away, the queue, and someone asleep
  func test20Jam() {
    launch()
    check(mini.waitForExistence(timeout: 20), "the player is there")
    say("player: \(mini.label)")
    shot("home")
    app.swipeUp(); sleep(2); shot("tucked")
    app.swipeDown(); app.swipeDown(); sleep(2)
    visit("queue"); sleep(2)
    check(button("Open your jam").exists, "the queue starts with the jam")
    shot("queue")
    app.swipeUp(); sleep(1); shot("queue-below")
    visit("?stage=away"); visit("queue"); sleep(2); shot("queue-away")
  }

  /// the jam's own page, then a song tapped on home while in the jam
  func test22JamPage() {
    launch(); check(mini.waitForExistence(timeout: 20), "the player is there")
    visit("jam/did%3Aplc%3Ajune~k?stage=in"); sleep(3); shot("jam-page"); say(app.buttons.allElementsBoundByIndex.map { $0.label }.joined(separator: " | "))
    app.swipeUp(); sleep(1); shot("jam-page-end")
    visit(""); sleep(3); shot("home-in-a-jam")
    say("rows " + app.buttons.allElementsBoundByIndex.prefix(40).map { $0.label }.joined(separator: " | "))
    let open = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'to the jam'")).firstMatch
    if open.exists { open.tap(); sleep(1); shot("tapped") } else { say("SKIP no row offers to add to the jam") }
  }

  /// the jam is on another device, or was on here before the app closed
  func test21Elsewhere() {
    launch()
    visit("?stage=there"); sleep(2)
    say("player: \(mini.label)")
    shot("home-there")
    openPlayer(); shot("now-playing-there")
    check(app.buttons["join the jam here"].firstMatch.exists, "now playing offers to join")
    close.tap(); sleep(2)
    visit("queue"); sleep(2); shot("queue-there")
    check(app.buttons["hide this"].firstMatch.exists, "it can be put away")
    visit("?stage=closed"); visit("queue"); sleep(2)
    let leave = app.buttons["leave the jam"].firstMatch
    check(leave.exists, "a jam left open can be left from here")
    leave.tap(); sleep(1)
    check(!app.buttons["join the jam here"].firstMatch.exists, "then it's gone")
    shot("queue-left")
  }

  // a light phone with plyr.fm set to dark, or the other way round: the clock and battery on every kind of screen
  func test50Clock() {
    launch(); shot("home"); play(); openPlayer()
    let hint = app.buttons["got it"].firstMatch
    if hint.waitForExistence(timeout: 3) { hint.tap(); sleep(1) }
    shot("now-playing")
    let more = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More' OR label BEGINSWITH 'Track options'")).allElementsBoundByIndex.last { $0.isHittable }
    more?.tap(); sleep(2); shot("menu")
    app.buttons.matching(NSPredicate(format: "label == 'Close'")).allElementsBoundByIndex.last?.tap(); sleep(1)
    button("Share").tap(); sleep(3); shot("share")
    closeShareSheet(); close.tap(); sleep(2); shot("home-again")
    visit("search"); shot("search")
    let field = app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue CONTAINS 'tracks'")).firstMatch
    if field.exists { field.tap(); sleep(2); shot("keyboard") }
  }

  // the first tap after opening: does it do anything
  func test51FirstTap() {
    var missed = 0
    for turn in 0..<16 {
      app.launch()
      let menu = turn % 2 == 0
      let one = app.buttons.matching(NSPredicate(format: menu ? "label BEGINSWITH 'More options for'" : "label BEGINSWITH 'Play ' AND label != 'Play'")).element(boundBy: 1)
      _ = one.waitForExistence(timeout: 40)
      if turn % 4 > 1 { sleep(4) }
      let label = one.label, at = one.frame
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: menu ? at.midX : at.minX + 40, dy: at.midY)).tap()
      let ok = menu ? app.buttons["add to queue"].firstMatch.waitForExistence(timeout: 8) : button("Pause " + String(label.dropFirst(5))).waitForExistence(timeout: 10)
      say("turn \(turn) \(label) \(turn % 4 > 1 ? "after 4s" : "at once") \(ok ? "answered" : "MISSED")")
      if !ok { missed += 1; shot("missed-\(turn)") }
    }
    check(missed == 0, "\(missed) of 16 first taps missed")
  }

  // a song that runs out, outside a jam: the next one plays (the newest songs are about a minute long)
  func test52RunsOut() {
    launch(); play(); sleep(2); let first = mini.label; shot("first")
    sleep(95); shot("after"); say("was \(first), now \(mini.label)")
    check(mini.label != first, "the next song plays"); check(button("Pause").exists, "and it's playing")
  }

  func test53ColdLinks() {
    var missed = 0
    for turn in 1...30 {
      app.terminate(); link("cold-\(turn)"); sleep(UInt32(turn % 3))
      let one = tab("library"); _ = one.waitForExistence(timeout: 20)
      let at = one.frame
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.midX, dy: at.midY)).tap(); sleep(2)
      say("turn \(turn) \(one.isSelected ? "answered" : "MISSED") at \(at)")
      if !one.isSelected { missed += 1; shot("missed-\(turn)"); sleep(3); say("later: \(one.isSelected)") }
    }
    check(missed == 0, "\(missed) of 30 missed")
  }
}
