/**
 * Runs once when the Next.js server starts (Hostinger `next start`).
 * Loads env fallback before any route handles requests, then checks mail credentials.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { loadHostingerEnv } = await import("./lib/hostinger-env");
    loadHostingerEnv();

    // Fire-and-forget so a slow/unreachable mail server never delays startup.
    void (async () => {
      try {
        const { isSmtpConfigured, isResendConfigured, verifySmtpConnection } = await import("./lib/mail");
        if (isSmtpConfigured()) {
          const result = await verifySmtpConnection();
          if (result.ok) {
            console.log(`[Email] SMTP verify OK (host=${process.env.SMTP_HOST}, port=${result.port}, secure=${result.secure})`);
          } else {
            console.error(`[Email] SMTP verify FAILED: ${result.error}`);
          }
        } else if (isResendConfigured()) {
          console.log("[Email] SMTP not configured; Resend API key present (not verified at startup)");
        } else {
          console.error("[Email] verify FAILED: no SMTP_HOST/SMTP_USER/SMTP_PASS or RESEND_API_KEY configured");
        }
      } catch (err) {
        console.error("[Email] verify FAILED:", err instanceof Error ? err.message : err);
      }
    })();
  }
}
