export const androidClient = import.meta.env.MODE === "android";

export function serverReady() {
  return (
    !androidClient ||
    (window.imsitServerReady ??
      document.querySelector<HTMLMetaElement>('meta[name="imsit-server"]')
        ?.content !== "pending")
  );
}

export function networkAvailable() {
  return serverReady() && (!androidClient || window.imsitForeground !== false);
}
