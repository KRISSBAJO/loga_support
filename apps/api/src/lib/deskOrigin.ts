// The preview desk and its custom domain serve the same LogaXP deployment.
export function trustedDeskOrigin(origin: string, configured: string): boolean {
  return origin === configured || (
    configured === "https://logarelay-web-quijg.test.hoiststack.com" &&
    origin === "https://logarelay.com"
  );
}
