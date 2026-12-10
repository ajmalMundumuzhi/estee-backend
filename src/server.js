require("dotenv").config();
require("./models");

const app = require("./app");
const connectDB = require("./config/db");

const {
  startOrderExpiryCleanup
} = require("./modules/orders/orders.expiry.service");

const PORT = process.env.PORT || 5000;

async function startServer() {
  if (
    !process.env.JWT_SECRET ||
    process.env.JWT_SECRET.length < 32
  ) {
    throw new Error(
      "JWT_SECRET must be at least 32 characters"
    );
  }

  await connectDB();

  startOrderExpiryCleanup();

  app.listen(PORT, () => {
    console.log(`ESTEE server running on port ${PORT}`);
  });
}

startServer().catch(error => {
  console.error(
    "Server startup failed:",
    error.message
  );

  process.exit(1);
});