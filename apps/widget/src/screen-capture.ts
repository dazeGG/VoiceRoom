interface PolicyDocument extends Document {
  featurePolicy?: { allowsFeature(feature: string): boolean };
}

/** Phones cannot share a screen, and the site around the frame may not let it. Not every browser can tell. */
export function canCaptureScreen(page: PolicyDocument = document): boolean {
  if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') return false;
  return page.featurePolicy?.allowsFeature('display-capture') !== false;
}
