import ExpoModulesCore

/// The JS end of Siri's play requests (see SiriRequests).
public class PlyrSiriModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PlyrSiri")
    Events("request")

    // Siri plays in the background only while JS is up; the main queue keeps create and destroy in order.
    OnCreate {
      DispatchQueue.main.async {
        MainActor.assumeIsolated { SiriRequests.shared.attach(self) { [weak self] json in self?.sendEvent("request", ["request": json]) } }
      }
    }
    OnDestroy {
      DispatchQueue.main.async { MainActor.assumeIsolated { SiriRequests.shared.detach(self) } }
    }

    AsyncFunction("pending") { () async -> String? in
      await MainActor.run { SiriRequests.shared.pending?.json }
    }

    AsyncFunction("finish") { (id: String, failure: String?) async in
      await MainActor.run { SiriRequests.shared.finish(id, failure: failure) }
    }

    Function("configure") { (apiUrl: String, blocked: [String]) in
      UserDefaults.standard.set(apiUrl, forKey: "fm.plyr.siri.api")
      UserDefaults.standard.set(blocked, forKey: "fm.plyr.siri.blocked")
    }
  }
}
