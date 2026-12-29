import ExpoModulesCore
import UIKit

public class TabEdgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TabEdge")

    View(TabEdgeView.self) {
      Events("onScrolledAway")

      /// Changes with the page, so the view looks for the page's list again.
      Prop("page") { (view: TabEdgeView, page: String) in view.setPage(page) }
      /// How much of the page the bar covers, above the home indicator.
      Prop("covers") { (view: TabEdgeView, covers: Double) in view.setCovers(CGFloat(covers)) }

      AsyncFunction("scrollToTop") { (view: TabEdgeView) in view.scrollToTop() }.runOnQueue(.main)
    }

    View(TabPickView.self) {
      ViewName("TabPick")
      Events("onPick", "onHoldTab")
      Prop("items") { (view: TabPickView, items: [TabPickItem]) in view.items = items }
      Prop("open") { (view: TabPickView, open: Int) in view.open = open }
      Prop("accent") { (view: TabPickView, accent: UIColor) in view.accent = accent }
      Prop("ink") { (view: TabPickView, ink: UIColor) in view.ink = ink }
      Prop("dark") { (view: TabPickView, dark: Bool) in view.overrideUserInterfaceStyle = dark ? .dark : .light }
      OnViewDidUpdateProps { (view: TabPickView) in view.update() }
    }

    View(TabFadeView.self) {
      ViewName("TabFade")
      Prop("ground") { (view: TabFadeView, ground: UIColor) in view.ground = ground }
      Prop("dark") { (view: TabFadeView, dark: Bool) in view.overrideUserInterfaceStyle = dark ? .dark : .light }
      /// How far up from the bottom the tabs reach; the fade is close to solid that far.
      Prop("tabs") { (view: TabFadeView, tabs: Double) in view.tabs = CGFloat(tabs) }
    }
  }
}

/// Holds our own tab bar over a hidden UITabBar: the page keeps the room Apple's bar would have given it, and the bar
/// hears which way the page's list is going.
final class TabEdgeView: ExpoView {
  let onScrolledAway = EventDispatcher()

  private var page: String?
  private var covers: CGFloat = 0
  private weak var list: UIScrollView?
  private var watching: NSKeyValueObservation?
  private var looking: Timer?
  private var away = false
  /// A finger is on the tabs. Sliding to another page would untuck the player and move the tabs under it, so that waits.
  var pressed = false { didSet { if oldValue, !pressed, wanted != away { setAway(wanted) } } }
  private var wanted = false
  private var turnedAt: CGFloat = 0
  private var lastY: CGFloat = 0

  func setPage(_ next: String) {
    guard next != page else { return }
    page = next
    look()
  }

  func setCovers(_ next: CGFloat) {
    guard next != covers else { return }
    covers = next
    makeRoom()
  }

  func scrollToTop() {
    guard let list else { return }
    list.setContentOffset(CGPoint(x: list.contentOffset.x, y: -list.adjustedContentInset.top), animated: true)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      looking?.invalidate()
      looking = nil
      watching = nil
      list = nil
    } else {
      look()
      // a page can swap its list at any time, such as when a slow feed arrives, and says nothing when it does
      looking?.invalidate()
      let timer = Timer(timeInterval: 0.5, repeats: true) { [weak self] _ in self?.look() }
      timer.tolerance = 0.2
      RunLoop.main.add(timer, forMode: .common)
      looking = timer
    }
  }

  private func look() {
    guard window != nil else { return }
    makeRoom()
    follow(pageList())
  }

  private func makeRoom() {
    guard let tabs = tabController() else { return }
    if tabs.additionalSafeAreaInsets.bottom != covers { tabs.additionalSafeAreaInsets.bottom = covers }
  }

  private func follow(_ next: UIScrollView?) {
    guard let next else {
      list = nil
      watching = nil
      setAway(false)
      return
    }
    guard next !== list else { return }
    list = next
    setAway(false)
    lastY = next.contentOffset.y
    turnedAt = lastY
    watching = next.observe(\.contentOffset) { [weak self] list, _ in self?.scrolled(list) }
  }

  private func scrolled(_ list: UIScrollView) {
    let y = list.contentOffset.y
    defer { lastY = y }
    let fromTop = y + list.adjustedContentInset.top
    if fromTop < 24 { turnedAt = y; setAway(false); return }
    // the bounce past the end isn't the person scrolling back up
    let end = list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height
    guard list.isTracking || list.isDecelerating, y < end else { turnedAt = y; return }
    if (y > lastY) != (lastY > turnedAt) { turnedAt = lastY }
    if y - turnedAt > 16 { setAway(true) } else if turnedAt - y > 16 { setAway(false) }
  }

  private func setAway(_ next: Bool) {
    wanted = next
    guard next != away, !pressed else { return }
    away = next
    onScrolledAway(["away": next])
  }

  /// The open page's list: the biggest scroll view on screen that goes up and down. A list's own rows aren't searched.
  private func pageList() -> UIScrollView? {
    guard let root = tabController()?.selectedViewController?.view, let window else { return nil }
    var best: UIScrollView?
    var bestArea: CGFloat = 0
    var queue: [UIView] = [root]
    while !queue.isEmpty {
      let view = queue.removeFirst()
      guard !view.isHidden, view.alpha > 0.01, view.window != nil else { continue }
      if let scroll = view as? UIScrollView, scroll.bounds.width > window.bounds.width * 0.6, scroll.bounds.height > window.bounds.height * 0.4 {
        let area = scroll.bounds.width * scroll.bounds.height
        if scroll.alwaysBounceVertical || scroll.contentSize.height > scroll.bounds.height {
          if area > bestArea { best = scroll; bestArea = area }
          continue
        }
      }
      queue.append(contentsOf: view.subviews)
    }
    return best
  }

  private func tabController() -> UITabBarController? { window.flatMap { TabEdge.tabController(in: $0) } }
}

/// The tabs on screen. When the router builds its tabs again it leaves the old controller attached, without its view.
func tabController(in window: UIWindow) -> UITabBarController? {
  func find(_ controller: UIViewController?) -> UITabBarController? {
    guard let controller else { return nil }
    if let tabs = controller as? UITabBarController, tabs.viewIfLoaded?.window != nil { return tabs }
    for child in controller.children { if let found = find(child) { return found } }
    return nil
  }
  return find(window.rootViewController)
}

/// Blurs the page and fades it into its own background color, more the further down. It doesn't use the system's scroll edge
/// effect, which draws nothing unless it is told about the right list and so can't be what keeps the tabs readable.
final class TabFadeView: ExpoView {
  var ground = UIColor.clear { didSet { setNeedsLayout() } }
  var tabs: CGFloat = 0 { didSet { setNeedsLayout() } }

  private let blur = UIVisualEffectView(effect: UIBlurEffect(style: .regular))
  private let blurShape = CAGradientLayer()
  private let blurMask = UIView()
  private let tint = CAGradientLayer()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    blurMask.layer.addSublayer(blurShape)
    blur.mask = blurMask
    addSubview(blur)
    layer.addSublayer(tint)
    NotificationCenter.default.addObserver(self, selector: #selector(transparencyChanged), name: UIAccessibility.reduceTransparencyStatusDidChangeNotification, object: nil)
  }

  @objc private func transparencyChanged() { setNeedsLayout() }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.height > 0 else { return }
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    let row = NSNumber(value: Double(max(0, min(1, 1 - tabs / bounds.height))))
    let half = NSNumber(value: row.doubleValue / 2)
    // Reduce Transparency turns the blur into flat gray, so then the page's own color does it all
    let solid = UIAccessibility.isReduceTransparencyEnabled
    blur.isHidden = solid
    blur.frame = bounds
    blurMask.frame = bounds
    blurShape.frame = bounds
    blurShape.colors = [0, 0.8, 1, 1].map { UIColor.black.withAlphaComponent($0).cgColor }
    blurShape.locations = [0, half, row, 1]
    tint.frame = bounds
    tint.colors = (solid ? [0, 0.5, 1, 1] : [0, 0.45, 0.95, 0.98]).map { ground.withAlphaComponent($0).cgColor }
    tint.locations = [0, half, row, 1]
    CATransaction.commit()
  }
}
