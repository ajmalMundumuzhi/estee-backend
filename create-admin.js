
require("dotenv").config();

const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const readline = require("readline");
const AdminUser = require("./src/models/AdminUser");

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function ask(question) {
  return new Promise(resolve => rl.question(question, resolve));
}

async function main() {
  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is missing from .env");
  }

  await mongoose.connect(process.env.MONGO_URI);

  const email = (await ask("Admin email: "))
    .trim()
    .toLowerCase();

  const password = await ask("Admin password (minimum 10 characters): ");

  if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
    throw new Error("Please enter a valid email address");
  }

  if (password.length < 10) {
    throw new Error("Password must be at least 10 characters");
  }

  const existing = await AdminUser.findOne({ email });

  if (existing) {
    throw new Error("An admin with this email already exists");
  }

  const hashedPassword = await bcrypt.hash(password, 12);

  await AdminUser.create({
    name: "Estee Admin",
    email,
    password: hashedPassword,
    role: "admin",
    isActive: true
  });

  console.log(`Admin created successfully: ${email}`);
}

main()
  .catch(error => {
    console.error("Admin creation failed:", error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    rl.close();
    await mongoose.disconnect().catch(() => {});
  });
