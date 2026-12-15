const Razorpay = require("razorpay");
const crypto = require("crypto");

function isRazorpayEnabled() {
  return process.env.RAZORPAY_ENABLED === "true";
}

function getRazorpayConfig() {
  const mode = String(
    process.env.RAZORPAY_MODE || "test"
  ).trim().toLowerCase();

  const keyId = String(
    process.env.RAZORPAY_KEY_ID || ""
  ).trim();

  const keySecret = String(
    process.env.RAZORPAY_KEY_SECRET || ""
  ).trim();

  if (!["test", "live"].includes(mode)) {
    throw new Error(
      "RAZORPAY_MODE must be test or live"
    );
  }

  if (!keyId || !keySecret) {
    throw new Error(
      "Razorpay API credentials are missing"
    );
  }

  const expectedPrefix =
    mode === "live"
      ? "rzp_live_"
      : "rzp_test_";

  if (!keyId.startsWith(expectedPrefix)) {
    throw new Error(
      `Invalid Razorpay ${mode} key ID`
    );
  }

  return {
    mode,
    keyId,
    keySecret
  };
}

function getRazorpayClient({
  allowDisabled = false
} = {}) {
  if (!allowDisabled && !isRazorpayEnabled()) {
    const error = new Error(
      "Razorpay payments are currently unavailable"
    );

    error.statusCode = 503;

    throw error;
  }

  const config = getRazorpayConfig();

  return new Razorpay({
    key_id: config.keyId,
    key_secret: config.keySecret
  });
}

function getRazorpayWebhookSecret() {
  const secret = String(
    process.env.RAZORPAY_WEBHOOK_SECRET || ""
  ).trim();

  if (!secret) {
    throw new Error(
      "RAZORPAY_WEBHOOK_SECRET is missing"
    );
  }

  return secret;
}

function isRazorpayAvailable(
  countryCode,
  currency
) {
  if (!isRazorpayEnabled()) {
    return false;
  }

  const country = String(
    countryCode || ""
  ).trim().toUpperCase();

  const selectedCurrency = String(
    currency || ""
  ).trim().toUpperCase();

  if (
    country !== "IN" ||
    selectedCurrency !== "INR"
  ) {
    return false;
  }

  try {
    getRazorpayConfig();
    getRazorpayWebhookSecret();

    return true;
  } catch {
    return false;
  }
}

function assertRazorpayAvailable(
  countryCode,
  currency
) {
  if (
    String(countryCode || "").toUpperCase() !== "IN" ||
    String(currency || "").toUpperCase() !== "INR"
  ) {
    const error = new Error(
      "Razorpay is available only for Indian orders in INR"
    );

    error.statusCode = 400;

    throw error;
  }

  if (!isRazorpayAvailable(countryCode, currency)) {
    const error = new Error(
      "Razorpay payments are currently unavailable"
    );

    error.statusCode = 503;

    throw error;
  }
}

function compareSignatures(
  expectedSignature,
  receivedSignature
) {
  if (
    typeof receivedSignature !== "string" ||
    !/^[a-fA-F0-9]{64}$/.test(receivedSignature)
  ) {
    return false;
  }

  const expected = Buffer.from(
    expectedSignature,
    "hex"
  );

  const received = Buffer.from(
    receivedSignature,
    "hex"
  );

  if (expected.length !== received.length) {
    return false;
  }

  return crypto.timingSafeEqual(
    expected,
    received
  );
}

function verifyPaymentSignature({
  razorpayOrderId,
  razorpayPaymentId,
  signature
}) {
  if (
    typeof razorpayOrderId !== "string" ||
    typeof razorpayPaymentId !== "string" ||
    !razorpayOrderId ||
    !razorpayPaymentId
  ) {
    return false;
  }

  const { keySecret } = getRazorpayConfig();

  const expectedSignature = crypto
    .createHmac("sha256", keySecret)
    .update(
      `${razorpayOrderId}|${razorpayPaymentId}`
    )
    .digest("hex");

  return compareSignatures(
    expectedSignature,
    signature
  );
}

function verifyWebhookSignature(
  rawBody,
  signature
) {
  if (!Buffer.isBuffer(rawBody)) {
    return false;
  }

  const secret = getRazorpayWebhookSecret();

  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");

  return compareSignatures(
    expectedSignature,
    signature
  );
}

module.exports = {
  isRazorpayEnabled,
  getRazorpayConfig,
  getRazorpayClient,
  getRazorpayWebhookSecret,
  isRazorpayAvailable,
  assertRazorpayAvailable,
  verifyPaymentSignature,
  verifyWebhookSignature
};