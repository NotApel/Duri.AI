const nodemailer = require("nodemailer");
class ResetDeliveryError extends Error {}
// SMTP_FROM accepts "duriai@gmail.com" or "Duri.AI <duriai@gmail.com>".
// The display name is passed to nodemailer separately (never as raw header
// text), and line breaks are not allowed in it.
const EMAIL = "[^\\s@<>]+@[^\\s@<>]+\\.[^\\s@<>]+";
function parseSender(value) {
  const text = String(value || "").trim();
  let match = new RegExp(`^${EMAIL}$`).exec(text);
  if (match) return { address: text };
  match = new RegExp(`^([^<>"\\r\\n]{1,64}?)\\s*<(${EMAIL})>$`).exec(text);
  return match ? { name: match[1].trim(), address: match[2] } : null;
}
// Says in the server log which setting disabled password-reset email.
// Only names the setting, never its value.
function disabled(reason) {
  if (process.env.NODE_ENV !== "test")
    console.warn(`[resetMailer] Password reset email is OFF: ${reason}`);
  return null;
}
function createResetMailer(env = process.env) {
  let origin;
  try {
    const url = new URL(env.FRONTEND_URL);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      return disabled(
        "FRONTEND_URL must be just the website address, e.g. https://your-site.workers.dev (https, no path).",
      );
    origin = url.origin;
  } catch {
    return disabled("FRONTEND_URL is missing or not a valid web address.");
  }
  const port = Number(env.SMTP_PORT || 587);
  if (!env.SMTP_HOST) return disabled("SMTP_HOST is empty.");
  if (!parseSender(env.SMTP_FROM))
    return disabled(
      'SMTP_FROM must be an email address, or a name and address like "Duri.AI <name@gmail.com>".',
    );
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return disabled("SMTP_PORT must be a number such as 587.");
  if (![undefined, "", "true", "false"].includes(env.SMTP_SECURE))
    return disabled('SMTP_SECURE must be exactly "true" or "false" (no spaces).');
  if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD))
    return disabled("SMTP_USER and SMTP_PASSWORD must both be set.");
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE === "true" : port === 465;
  const localSmtp = ["localhost", "127.0.0.1", "::1"].includes(env.SMTP_HOST);
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure,
    requireTLS: !secure && !localSmtp,
    auth: env.SMTP_USER
      ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }
      : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  });
  const sendResetEmail = async function (to, token) {
    // A fragment keeps the credential out of frontend HTTP requests/access logs.
    const url = new URL("/reset-password", origin);
    url.hash = new URLSearchParams({ token }).toString();
    try {
      const result = await transport.sendMail({
        from: parseSender(env.SMTP_FROM),
        to,
        subject: "Reset your Duri.AI password",
        text: `A password reset was requested for your Duri.AI account.\n\nOpen this link to choose a new password:\n${url.href}\n\nThe link expires in 15 minutes and can be used once. If you did not request it, ignore this email. Your password has not changed.`,
      });
      if (
        !result.accepted?.some(
          (address) => String(address).toLowerCase() === to.toLowerCase(),
        )
      )
        throw new Error("Recipient not accepted");
    } catch (error) {
      throw new ResetDeliveryError("Password reset email delivery failed.", {
        cause: error,
      });
    }
  };
  sendResetEmail.verify = () => transport.verify();
  return sendResetEmail;
}
module.exports = { createResetMailer, ResetDeliveryError };
