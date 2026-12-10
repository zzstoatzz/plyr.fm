import ExpoModulesCore
import StoreKit

/// Which App Store country this device buys from, as ISO 3166-1 alpha-3 ("USA"), or nil when unknown.
public class StorefrontModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Storefront")

    AsyncFunction("countryCode") { () async -> String? in
      if #available(iOS 15.0, *) {
        return await Storefront.current?.countryCode
      }
      return SKPaymentQueue.default().storefront?.countryCode
    }
  }
}
