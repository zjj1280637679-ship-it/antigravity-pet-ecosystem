(() => {
  // Explicit asset URL resolver shared by all pet renderers (eliminates fake LiveCanvasHost shims).
  let extResolver = null;
  let bundleResolver = null;

  const api = {
    configure({ resolveExtAsset, resolveBundleAsset } = {}) {
      if (typeof resolveExtAsset === 'function') extResolver = resolveExtAsset;
      if (typeof resolveBundleAsset === 'function') bundleResolver = resolveBundleAsset;
    },
    extAsset(relFile, extId = 'pet-stage-fx') {
      if (extResolver) return extResolver(relFile, extId);
      if (typeof window !== 'undefined' && window.LiveCanvasHost?.getAssetUrl) {
        return window.LiveCanvasHost.getAssetUrl(extId, relFile);
      }
      return `/api/ext-asset?id=${encodeURIComponent(extId)}&file=${encodeURIComponent(relFile)}`;
    },
    bundleAsset(slug, relFile) {
      if (bundleResolver) return bundleResolver(slug, relFile);
      if (typeof window !== 'undefined' && window.LiveCanvasHost?.getCustomBundleAssetUrl) {
        return window.LiveCanvasHost.getCustomBundleAssetUrl(slug, relFile);
      }
      return `/api/custom-bundle-asset?slug=${encodeURIComponent(slug)}&file=${encodeURIComponent(relFile)}`;
    },
  };

  if (typeof window !== 'undefined') {
    window.LiveCanvasPetAssets = api;
  }
})();
