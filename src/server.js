const path = require("path");

require("dotenv").config({
  path: path.resolve(__dirname, "../.env")
});

require("./models");

const app = require("./app");
const connectDB = require("./config/db");

const {
  startOrderExpiryCleanup
} = require("./modules/orders/orders.expiry.service");

const {
  getRazorpayConfig,
  isRazorpayEnabled,
  isRazorpayAvailable
} = require("./modules/payment-transaction/razorpay.client");

const PORT = process.env.PORT || 5000;

function checkRazorpayConfiguration() {
  console.log("Razorpay configuration:", {
    enabled: isRazorpayEnabled(),
    mode: process.env.RAZORPAY_MODE,
    liveKey: String(
      process.env.RAZORPAY_KEY_ID || ""
    ).startsWith("rzp_live_"),
    keySecretConfigured: !!process.env.RAZORPAY_KEY_SECRET,
    webhookSecretConfigured: !!process.env.RAZORPAY_WEBHOOK_SECRET
  });

  try {
    const config = getRazorpayConfig();

    console.log("Razorpay mode:", config.mode);
    console.log(
      "Razorpay India availability:",
      isRazorpayAvailable("IN", "INR")
    );
  } catch (error) {
    console.error(
      "Razorpay configuration error:",
      error.message
    );
  }
}

async function startServer() {
  if (
    !process.env.JWT_SECRET ||
    process.env.JWT_SECRET.length < 32
  ) {
    throw new Error(
      "JWT_SECRET must be at least 32 characters"
    );
  }

  checkRazorpayConfiguration();

  await connectDB();

  startOrderExpiryCleanup();

  const server = app.listen(PORT, () => {
    console.log(`ESTEE server running on port ${PORT}`);
    console.log(`Server process ID: ${process.pid}`);
  });

  server.on("error", error => {
    console.error("Server listening error:", error.message);
    process.exit(1);
  });
}

startServer().catch(error => {
  console.error(
    "Server startup failed:",
    error.message
  );

  process.exit(1);
});