import { requireOptionalNativeModule } from 'expo';

const native = requireOptionalNativeModule<{ countryCode(): Promise<string | null> }>('Storefront');

/** the App Store country as ISO 3166-1 alpha-3, or null off iOS, in builds without the module, or when StoreKit doesn't know */
export async function storefrontCountry(): Promise<string | null> {
  return native ? native.countryCode().catch(() => null) : null;
}
