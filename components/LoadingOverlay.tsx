/** The loading screen. index.html holds the same markup, so keep the two in step. */
export function LoadingOverlay() {
  return (
    <div className="loading-overlay" role="status" aria-live="polite">
      <div className="loading-spinner" aria-hidden="true" />
      <p className="loading-text">Loading NZ Image Slideshow…</p>
    </div>
  );
}
