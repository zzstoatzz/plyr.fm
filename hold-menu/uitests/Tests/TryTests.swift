import XCTest

/// Holds tracks and the you tab on the site, and says whether iOS put its copy menu up over plyr.fm's own.
final class TryTests: XCTestCase {
  let site = "http://127.0.0.1:5174"
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var app = XCUIApplication()
  var step = 0

  override func setUp() { continueAfterFailure = true }

  func shot(_ words: String) {
    step += 1
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    picture.name = "\(name.split(separator: " ").last!.dropLast())-\(String(format: "%02d", step))-\(words)"
    picture.lifetime = .keepAlways
    add(picture)
  }
  func check(_ ok: Bool, _ words: String) { print("TRY \(name) \(ok ? "PASS" : "FAIL") \(words)"); XCTAssertTrue(ok, words) }

  func open(_ way: String, _ path: String) {
    if way == "safari" {
      app = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
      app.activate() // drive.sh opened the page
    } else {
      app = XCUIApplication()
      app.launchArguments = [way, site + path]
      app.launch()
    }
    for word in ["Continue", "Not Now", "Close"] where app.buttons[word].waitForExistence(timeout: 1) && way == "safari" { app.buttons[word].tap() }
  }

  /// iOS's own bar over selected words.
  var selecting: Bool {
    sleep(1)
    let bar = NSPredicate(format: "label == 'Copy' OR label == 'Look Up' OR label == 'Select All'")
    return app.menuItems.matching(bar).firstMatch.exists || app.buttons.matching(bar).firstMatch.exists || app.staticTexts.matching(bar).firstMatch.exists
  }
  var menu: XCUIElement { app.buttons["play next"].firstMatch }
  func point(_ x: CGFloat, _ y: CGFloat) -> XCUICoordinate {
    app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y))
  }

  func hold(_ way: String) {
    open(way, "/u/montoulieu.dev")
    let plays = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'"))
    check(plays.firstMatch.waitForExistence(timeout: 60), "\(way): the tracks are there")
    sleep(3)
    shot("\(way)-page")
    app.swipeUp(velocity: .slow)
    sleep(2)
    let screen = app.frame
    // rows wholly on screen, clear of the bars at the top and bottom
    let frames: [CGRect] = plays.allElementsBoundByIndex.map(\.frame)
    let bottom: CGFloat = screen.height - 200
    let rows: [CGRect] = frames.filter { (one: CGRect) -> Bool in
      if one.minY < 140 || one.maxY > bottom { return false }
      return one.minX < 60 && one.width < 80 && one.height > 20
    }
    check(rows.count >= 2, "\(way): \(rows.count) tracks on screen")
    guard let high = rows.first, let low = rows.last else { return }
    let spots: [(String, CGFloat, CGFloat)] = [
      ("title-high", 120, high.midY - 12), ("title-low", 120, low.midY - 12),
      ("stats", 100, low.midY + 16), ("right-side", screen.width - 130, low.midY), ("middle", screen.width / 2, high.midY),
    ]
    for (spot, x, y) in spots {
      point(x, y).press(forDuration: 1.6)
      let selected = selecting
      shot("\(way)-\(spot)")
      check(menu.exists, "\(way), \(spot): the track's menu opens")
      check(!selected, "\(way), \(spot): no words are selected")
      guard menu.exists else { continue }
      for item in ["share track", "about this track"] {
        let one = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", item)).firstMatch
        guard one.exists, spot == "title-low" else { continue }
        // held off the word's middle, then slid away so the hold presses nothing
        let from = one.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        from.press(forDuration: 1.2, thenDragTo: point(20, 120))
        let picked = selecting
        shot("\(way)-held-\(item.replacingOccurrences(of: " ", with: "-"))")
        check(!picked, "\(way): holding \"\(item)\" in the menu selects nothing")
        if !menu.exists { point(x, y).press(forDuration: 1.6) }
      }
      if spot == "middle" {
        app.buttons["add to queue"].firstMatch.tap()
        sleep(1)
        shot("\(way)-added")
        check(!menu.exists, "\(way): a tap in the menu still works")
      } else {
        point(24, 130).tap()
        sleep(1)
      }
    }
  }

  func test1Safari() { hold("safari") }
  func test2InAppSafari() { hold("in-app-safari") }
  func test3WebView() { hold("web-view") }

  /// Holding the you tab opens the accounts sheet, which can land under the finger.
  func test4YouTab() {
    open("web-view", "/")
    let you = app.links.matching(NSPredicate(format: "label CONTAINS[c] 'you' OR label CONTAINS[c] 'sign in'")).allElementsBoundByIndex.last
    sleep(6)
    shot("home")
    for link in app.links.allElementsBoundByIndex.suffix(6) { print("TRY link \(link.label) \(link.frame)") }
    if let you { print("TRY you \(you.label)") }
    point(app.frame.width - 50, app.frame.height - 60).press(forDuration: 1.6)
    let selected = selecting
    shot("held")
    check(!selected, "you tab: no words are selected")
  }

  /// What an artist wrote can still be copied.
  func test5Description() {
    open("web-view", "/track/trk_ncwcsl2uejt5ci5qgn7spgis.3n5fegjc5wk2k")
    let words = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "maybe menu music")).firstMatch
    check(words.waitForExistence(timeout: 60), "the description is there")
    sleep(3)
    for _ in 0..<4 where words.frame.maxY > app.frame.height - 230 { app.swipeUp(velocity: .slow) }
    sleep(1)
    words.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).press(forDuration: 1.4)
    let selected = selecting
    shot("description")
    check(selected, "a description can still be selected")
  }
}
