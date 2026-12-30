// plays one file in a WKWebView, the way the desktop app does, and prints what the element reports
import AppKit
import WebKit
let start = Double(CommandLine.arguments[1])!, seconds = Double(CommandLine.arguments[2])!
class Host: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
    var window: NSWindow!
    func applicationDidFinishLaunching(_ n: Notification) {
        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(self, name: "log")
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 600, height: 300), styleMask: [.titled], backing: .buffered, defer: false)
        let web = WKWebView(frame: window.contentView!.bounds, configuration: config)
        window.contentView!.addSubview(web)
        window.makeKeyAndOrderFront(nil)
        web.loadHTMLString("""
        <script>
        const say = m => webkit.messageHandlers.log.postMessage(m);
        const a = new Audio(); a.preload = 'metadata';
        for (const e of ['play','playing','pause','waiting','stalled','suspend','seeking','seeked','ended','error','ratechange'])
          a.addEventListener(e, () => say(e + ' at ' + a.currentTime.toFixed(2)));
        a.addEventListener('play', () => a.preload = 'auto');
        a.addEventListener('loadedmetadata', () => { say('length ' + a.duration); if (\(start)) a.currentTime = \(start); a.play().catch(e => say('refused ' + e)); }, { once: true });
        a.src = 'https://audio.plyr.fm/audio/589c8ce7032583c7.mp3';
        setInterval(() => say('clock ' + a.currentTime.toFixed(2)), 60000);
        </script>
        """, baseURL: URL(string: "https://plyr.fm/")!)
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { print("done"); exit(0) }
    }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        print(ISO8601DateFormatter().string(from: Date()), m.body); fflush(stdout)
    }
}
let app = NSApplication.shared, host = Host()
app.setActivationPolicy(.regular); app.delegate = host; app.run()
