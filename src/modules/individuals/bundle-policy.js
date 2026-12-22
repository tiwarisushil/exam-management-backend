// Temporary promotion. Stored prices and purchase entitlements stay unchanged.
export function freeIndividualBundles() {
  return process.env.FREE_INDIVIDUAL_BUNDLES !== 'false';
}
