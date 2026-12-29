import ExpoModulesCore
import UIKit

struct TabPickItem: Record {
  /// The route the tab opens
  @Field var name = ""
  @Field var label = ""
  /// Apple's symbol, and the one to show while the tab is open
  @Field var symbol = ""
  @Field var openSymbol = ""
  /// A picture to show instead of the symbol
  @Field var picture: String?
  /// The picture takes the tab's color, like a symbol
  @Field var tinted = false
  @Field var round = false
  /// Holding the tab does something
  @Field var holds = false
}

/// Apple's segmented control, lifting its glass wherever the finger lands as a tab bar does. On its own it only lifts from
/// the segment that's already selected, and only says where it was let go.
final class TabPickControl: UISegmentedControl {
  /// Another tab is wanted: the finger slid onto it, or tapped it.
  var onOpen: (Int) -> Void = { _ in }
  /// The open tab was tapped again.
  var onAgain: (Int) -> Void = { _ in }
  var onPress: (Bool) -> Void = { _ in }
  /// The tab whose page is up
  private(set) var open = 0
  /// The finger has left the tab it came down on
  private(set) var sliding = false
  private var under: Int?

  override init(frame: CGRect) {
    super.init(frame: frame)
    // VoiceOver picks without a touch
    addAction(UIAction { [weak self] _ in
      guard let self, self.under == nil, self.selectedSegmentIndex != self.open else { return }
      self.onOpen(self.selectedSegmentIndex)
    }, for: .valueChanged)
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  /// Marks the open tab. During a press the glass belongs to the finger.
  func show(_ index: Int) {
    open = index
    if under == nil, selectedSegmentIndex != index { selectedSegmentIndex = index }
  }

  func segment(at point: CGPoint) -> Int? {
    guard numberOfSegments > 0, bounds.width > 0 else { return nil }
    return max(0, min(numberOfSegments - 1, Int(point.x / bounds.width * CGFloat(numberOfSegments))))
  }

  /// At accessibility sizes a press shows the system's large label instead of moving the glass.
  private var showsLabel: Bool { traitCollection.preferredContentSizeCategory.isAccessibilityCategory }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    sliding = false
    under = touches.first.flatMap { segment(at: $0.location(in: self)) }
    if !showsLabel, let under { selectedSegmentIndex = under }
    onPress(true)
    super.touchesBegan(touches, with: event)
  }

  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    super.touchesMoved(touches, with: event)
    guard !showsLabel, under != nil, let next = touches.first.flatMap({ segment(at: $0.location(in: self)) }), next != under else { return }
    under = next
    sliding = true
    if next != open { onOpen(next) }
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    super.touchesEnded(touches, with: event)
    // let go far above the tabs, the control goes back to where the finger came down; the page it slid to is already up
    if sliding, let under { selectedSegmentIndex = under }
    under = nil
    if selectedSegmentIndex != open { onOpen(selectedSegmentIndex) } else if !sliding { onAgain(open) }
    sliding = false
    onPress(false)
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    super.touchesCancelled(touches, with: event)
    under = nil
    sliding = false
    if selectedSegmentIndex != open { selectedSegmentIndex = open }
    onPress(false)
  }
}

/// What react-native-screens' tab bar controller offers other native code (RNSTabBarController.h, "Public API").
@objc private protocol ScreensTabs {
  @objc(submitSelectionOfTabsScreenWithKey:) optional func submitSelection(_ name: String)
  @objc optional func flushPendingUpdates()
  @objc(addNavigationStateObserver:) optional func addObserver(_ observer: NSObject) -> Bool
  @objc(removeNavigationStateObserver:) optional func removeObserver(_ observer: NSObject) -> Bool
  @objc optional var tabsHostComponentView: NSObject? { get }
}

/// The library's own listener, which passes a tab change on to JavaScript.
@objc private protocol ScreensListener {
  @objc(tabsContainer:didUpdateStateTo:withContext:) optional func updated(_ tabs: NSObject, state: NSObject, context: NSObject)
}

/// Hears each tab change, whoever made it. The controller keeps its observers alive, so this only points at the view.
private final class TabsObserver: NSObject {
  weak var view: TabPickView?
  init(_ view: TabPickView) { self.view = view }

  @objc(tabsContainer:didUpdateStateTo:withContext:) func updated(_: NSObject, state: NSObject, context: NSObject) { view?.tabsChanged(to: state, context: context) }
  @objc(tabsContainer:rejectedStateUpdate:currentState:withReason:) func rejected(_: NSObject, update _: NSObject, state _: NSObject, reason _: Int) {}
  @objc(tabsContainer:preventedSelectionOf:currentState:) func prevented(_: NSObject, name _: NSString, state _: NSObject) {}
}

/// The tabs, as Apple's segmented control without its track. Its selection is the system's own liquid glass: it lifts under
/// the finger and bends the icons as it's dragged across them. The page under it changes right here, in the frame the
/// glass reaches a tab, and JavaScript hears about it after: a busy app can't make a slide wait. It hears only where the finger
/// stops, because the router draws a good part of the app again for each tab it's told about.
final class TabPickView: ExpoView, UIGestureRecognizerDelegate {
  let onPick = EventDispatcher()
  let onHoldTab = EventDispatcher()

  var items: [TabPickItem] = []
  /// Which tab JavaScript thinks is open. Only used until the tabs themselves are found.
  var open = 0
  var accent = UIColor.tintColor
  var ink = UIColor.label

  private let control = TabPickControl(frame: .zero)
  private var pictures: [String: UIImage] = [:]
  private var loading: Set<String> = []
  private var drawn: [String: UIImage] = [:]
  private var drawnLook: [[String]] = []
  private weak var tabs: UITabBarController?
  private lazy var observer = TabsObserver(self)
  /// The library's listener while it's set aside during a slide, and the last change it missed
  private weak var listener: NSObject?
  private var missed: (state: NSObject, context: NSObject)?
  private var resting: Timer?
  private let unpacked = NSHashTable<UIImage>.weakObjects()
  /// Ticks as each page comes up.
  private let tick = UISelectionFeedbackGenerator()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    control.accessibilityTraits.insert(.tabBar)
    control.onOpen = { [weak self] index in self?.select(index) }
    control.onAgain = { [weak self] index in self?.onPick(["index": index]) }
    control.onPress = { [weak self] pressed in
      self?.edge?.pressed = pressed
      if pressed { self?.tick.prepare(); self?.unpackPictures() } else { self?.tellJavaScript() }
    }
    addSubview(control)
    let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
    hold.delegate = self
    control.addGestureRecognizer(hold)
  }

  func update() {
    if control.numberOfSegments != items.count {
      control.removeAllSegments()
      for index in items.indices { control.insertSegment(with: nil, at: index, animated: false) }
      setNeedsLayout()
    }
    // JavaScript sends the same tabs again on every page change; redrawing them would cost frames in the middle of a slide
    let look = items.map { [$0.label, $0.symbol, $0.openSymbol, $0.picture ?? "", "\($0.tinted) \($0.round)"] } + [["\(accent) \(ink)"]]
    if look != drawnLook { drawnLook = look; drawn = [:] }
    if tabs == nil, items.indices.contains(open) { control.show(open) }
    draw()
    // the tabs are rebuilt when one is added, which this update can be ahead of
    DispatchQueue.main.async { [weak self] in self?.findTabs() }
    control.selectedSegmentTintColor = ink.withAlphaComponent(0.14)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { forgetTabs() } else { findTabs() }
  }

  private var edge: TabEdgeView? {
    var view = superview
    while let next = view, !(next is TabEdgeView) { view = next.superview }
    return view as? TabEdgeView
  }

  private func findTabs() {
    let found = window.flatMap { tabController(in: $0) }
    if found !== tabs {
      forgetTabs()
      if let found, unsafeBitCast(found, to: ScreensTabs.self).addObserver?(observer) == true { tabs = found }
    }
    followTabs()
  }

  private func forgetTabs() {
    tellJavaScript()
    if let tabs { _ = unsafeBitCast(tabs, to: ScreensTabs.self).removeObserver?(observer) }
    tabs = nil
  }

  fileprivate func tabsChanged(to state: NSObject, context: NSObject) {
    if listener != nil { missed = (state, context) }
    followTabs()
  }

  /// React Native leaves a picture packed until it's first drawn, on the main thread, so a page full of covers would freeze the
  /// slide that opens it. A finger coming down has the other tabs' pictures unpacked on another thread, below the fold too: the first
  /// time a page is up iOS unpacks all of them.
  private func unpackPictures() {
    guard let tabs, #available(iOS 18.0, *) else { return }
    for tab in tabs.tabs {
      guard let root = tab.viewController?.viewIfLoaded, root.window == nil else { continue }
      var queue: [UIView] = [root]
      while let view = queue.popLast() {
        guard !view.isHidden else { continue }
        queue.append(contentsOf: view.subviews)
        if let page = waitingPage(of: view) { queue.append(page) }
        guard let holder = view as? UIImageView, let picture = holder.image, !unpacked.contains(picture),
          // moving pictures and ones that take a color or stretch are drawn differently
          picture.images == nil, !picture.responds(to: Selector(("animatedImageFrameAtIndex:"))), picture.renderingMode == .automatic, picture.capInsets == .zero else { continue }
        unpacked.add(picture)
        picture.prepareForDisplay { [weak self, weak holder] ready in
          DispatchQueue.main.async {
            guard let self, let holder, let ready, holder.image === picture else { return }
            self.unpacked.add(ready)
            holder.image = ready
          }
        }
      }
    }
  }

  /// The page a stack in a hidden tab would show. react-native-screens keeps it out of the stack's views until the tab is up.
  private func waitingPage(of stack: UIView) -> UIView? {
    let pages = Selector(("reactSubviews"))
    guard NSStringFromClass(type(of: stack)) == "RNSScreenStackView", stack.responds(to: pages),
      let page = (stack.perform(pages)?.takeUnretainedValue() as? [UIView])?.last, page.superview == nil else { return nil }
    return page
  }

  /// Keeps a slide from JavaScript until the finger rests on a tab or lifts.
  private func holdNews(from tabs: UITabBarController) {
    let screens = unsafeBitCast(tabs, to: ScreensTabs.self)
    if listener == nil, let host = screens.tabsHostComponentView ?? nil, screens.removeObserver?(host) == true { listener = host }
    resting?.invalidate()
    let timer = Timer(timeInterval: 0.15, repeats: false) { [weak self] _ in self?.tellJavaScript() }
    RunLoop.main.add(timer, forMode: .common)
    resting = timer
  }

  private func tellJavaScript() {
    resting?.invalidate()
    resting = nil
    guard let host = listener, let tabs else { return }
    let news = missed
    listener = nil
    missed = nil
    _ = unsafeBitCast(tabs, to: ScreensTabs.self).addObserver?(host)
    if let news { unsafeBitCast(host, to: ScreensListener.self).updated?(tabs, state: news.state, context: news.context) }
  }

  private func followTabs() {
    guard let tabs, let name = tabs.value(forKeyPath: "navigationState.selectedScreenKey") as? String,
      let index = items.firstIndex(where: { $0.name == name }),
      // adding a tab rebuilds the control, which forgets its selection
      index != control.open || control.selectedSegmentIndex == UISegmentedControl.noSegment else { return }
    control.show(index)
    draw()
  }

  private func select(_ index: Int) {
    guard items.indices.contains(index) else { return }
    tick.selectionChanged()
    tick.prepare()
    if tabs?.viewIfLoaded?.window == nil { findTabs() }
    guard let tabs else { onPick(["index": index]); return }
    let screens = unsafeBitCast(tabs, to: ScreensTabs.self)
    if control.sliding { holdNews(from: tabs) }
    // the system fades one page into the next; on a fast slide each fade starts over from a blank page
    UIView.performWithoutAnimation {
      screens.submitSelection?(items[index].name)
      screens.flushPendingUpdates?()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    control.frame = bounds
    control.layoutIfNeeded()
    hideTrack()
  }

  /// The track is drawn by the image views that sit right in the control; the icons are deeper. Clearing it with a
  /// background image would also swap the glass selection for the old flat one.
  private func hideTrack() {
    for view in control.subviews where view is UIImageView { view.alpha = 0 }
  }

  private func draw() {
    for (index, item) in items.enumerated() {
      let open = index == control.open
      let key = "\(index) \(open)"
      let picture = drawn[key] ?? image(for: item, open: open)
      drawn[key] = picture
      guard control.imageForSegment(at: index) !== picture else { continue }
      picture?.accessibilityLabel = item.label
      control.setImage(picture, forSegmentAt: index)
    }
    hideTrack()
  }

  private func image(for item: TabPickItem, open: Bool) -> UIImage? {
    let color = open ? accent : ink
    if let address = item.picture {
      if let picture = pictures[address] {
        return UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { _ in
          let frame = CGRect(x: 3, y: 3, width: 26, height: 26)
          if item.round {
            if open {
              color.setStroke()
              let ring = UIBezierPath(ovalIn: CGRect(x: 1, y: 1, width: 30, height: 30))
              ring.lineWidth = 2
              ring.stroke()
            }
            UIBezierPath(ovalIn: frame).addClip()
          }
          (item.tinted ? picture.withTintColor(color, renderingMode: .alwaysOriginal) : picture).draw(in: frame)
        }.withRenderingMode(.alwaysOriginal)
      }
      load(address)
    }
    let shape = UIImage.SymbolConfiguration(pointSize: 21, weight: .regular)
    return UIImage(systemName: open ? item.openSymbol : item.symbol, withConfiguration: shape)?.withTintColor(color, renderingMode: .alwaysOriginal)
  }

  private func load(_ address: String) {
    guard !loading.contains(address), let url = URL(string: address) else { return }
    loading.insert(address)
    Task { @MainActor [weak self] in
      let data = try? await URLSession.shared.data(from: url).0
      guard let self else { return }
      self.loading.remove(address)
      guard let picture = data.flatMap(UIImage.init(data:)) else { return }
      self.pictures[address] = picture
      self.drawn = [:]
      self.draw()
    }
  }

  @objc private func held(_ hold: UILongPressGestureRecognizer) {
    guard hold.state == .began else { return }
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    onHoldTab()
  }

  func gestureRecognizer(_: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    control.segment(at: touch.location(in: control)).map { items[$0].holds } ?? false
  }

  override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool { !control.sliding }

  func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool { true }
}
