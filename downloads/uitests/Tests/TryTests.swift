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

  func says(_ words: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }

  let chip = "4 versions"
  func row(_ word: String, _ n: Int) -> XCUIElement { app.buttons["\(word) version \(n)"].firstMatch }
  func gone(_ thing: XCUIElement, _ seconds: Double = 8) -> Bool { thing.waitForNonExistence(timeout: seconds) }
  var title: XCUIElement { app.textFields["Title"].firstMatch }

  func openEditor() {
    launch(); visit("edit-track/trk_YXQ6Ly9kaWQ6cGxjOnByZXRlbmRwcmV0ZW5kcHJldGVuZDIyL2ZtLnBseXIudHJhY2svM212ZXJzaW9uczIyMg")
    let there = app.buttons[chip].firstMatch.waitForExistence(timeout: 40)
    check(there, "the edit form lists 4 versions"); shot("editor")
    if !there { say(app.debugDescription) }
  }
  func openVersions(_ words: String) {
    app.buttons[chip].firstMatch.tap()
    check(row("Play", 2).waitForExistence(timeout: 8), "\(words): the sheet opens"); sleep(1)
  }
  func type(_ words: String) {
    title.tap(); title.typeText(words); sleep(1)
    check((title.value as? String ?? "").contains(words), "the title takes typing: \(title.value ?? "")")
    if app.keyboards.firstMatch.exists { title.typeText("\n"); sleep(1) }
  }
  /// Leaves the form, and says whether what's under it still answers.
  func leave(_ words: String) {
    let cancel = app.buttons["Cancel"].firstMatch
    if cancel.exists { cancel.tap(); sleep(2) }
    for word in ["Discard", "discard", "Discard changes", "Leave"] where app.alerts.buttons[word].exists { app.alerts.buttons[word].tap(); sleep(2); break }
    shot("left"); check(gone(app.buttons[chip].firstMatch), "\(words): the form closes")
    tabsAnswer(words)
  }

  var downloads: XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'downloads: '")).firstMatch }

  func edit(_ words: String) {
    visit("edit-track/trk_YXQ6Ly9kaWQ6cGxjOnByZXRlbmRwcmV0ZW5kcHJldGVuZDIyL2ZtLnBseXIudHJhY2svM212ZXJzaW9uczIyMg")
    check(title.waitForExistence(timeout: 40), "\(words): the edit form opens"); sleep(2)
    for _ in 0..<10 where !(downloads.exists && downloads.isHittable && downloads.frame.maxY < tab("home").frame.minY - 20) { app.swipeUp(velocity: .slow) }
    sleep(1); say("\(words): \(downloads.label), enabled \(downloads.isEnabled)"); shot(words)
  }

  func test01Downloads() {
    launch(); edit("off")
    check(downloads.label == "downloads: no downloads", "it shows the track's own setting")
    check(downloads.isEnabled, "and it can be changed")
    downloads.tap(); sleep(2); shot("choices")
    let pick = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'supporters only'")).firstMatch
    check(pick.waitForExistence(timeout: 5), "the choices open"); pick.tap(); sleep(2)
    check(downloads.label == "downloads: supporters only", "the form shows the new choice: \(downloads.label)"); shot("picked")
    app.buttons["Save"].firstMatch.tap(); sleep(5); shot("saved")
    check(gone(title), "the form saves and closes")
    edit("again"); check(downloads.label == "downloads: supporters only", "it opens with the saved choice")
  }

  // the same jam, as the link was written before and as it is now: both name its host
  func test02JamLinks() {
    launch()
    for (words, path) in [("old link", "jam/did%3Aplc%3Axbtmt2zjwlrfegqvch7fboei~aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"), ("new link", "jam/did:plc:xbtmt2zjwlrfegqvch7fboei~aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee")] {
      visit(path); sleep(5); shot(words)
      check(!says("this jam link doesn").exists, "\(words): it reads as a jam link")
      check(says("nate").waitForExistence(timeout: 10), "\(words): it names the host")
      visit(""); sleep(2)
    }
  }

  func test03CopyJam() {
    launch(); play(); openPlayer()
    let start = button("Start a jam"); check(start.waitForExistence(timeout: 10), "now playing offers a jam"); start.tap(); sleep(2); shot("jam-sheet")
    let go = button("start a public jam"); check(go.waitForExistence(timeout: 10), "a public jam can start"); go.tap(); sleep(3); shot("jam-copied")
    // simctl pbpaste reads nothing here, so paste it where a handle goes
    sleep(4); let f = app.textFields.firstMatch; check(f.waitForExistence(timeout: 5), "there is a field to paste in"); f.tap(); sleep(1); f.press(forDuration: 1.2)
    let paste = app.menuItems["Paste"].firstMatch; if paste.waitForExistence(timeout: 5) { paste.tap() } else { app.buttons["Paste"].firstMatch.tap() }
    sleep(2); let got = f.value as? String ?? ""; print("TRY pasted \(got)"); shot("jam-pasted")
    check(got.hasPrefix("https://plyr.fm/jam/did:plc:"), "the copied link keeps its colons")
  }
}
