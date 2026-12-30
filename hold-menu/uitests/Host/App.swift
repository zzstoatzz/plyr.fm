import SafariServices
import SwiftUI
import WebKit

/// Opens a page the two ways other apps do: Apple's in-app Safari, or a plain web view of the app's own.
@main struct HostApp: App {
  var body: some Scene { WindowGroup { Browser().ignoresSafeArea() } }
}

struct Browser: UIViewControllerRepresentable {
  func makeUIViewController(context: Context) -> UIViewController {
    let words = ProcessInfo.processInfo.arguments
    guard words.count > 2, let url = URL(string: words[2]) else { return UIViewController() }
    if words[1] == "in-app-safari" { return SFSafariViewController(url: url) }
    let screen = UIViewController(), web = WKWebView()
    screen.view = web
    web.load(URLRequest(url: url))
    return screen
  }
  func updateUIViewController(_ screen: UIViewController, context: Context) {}
}
