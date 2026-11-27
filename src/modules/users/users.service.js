
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const repository = require("./users.repository");
const { sendEmail } = require("../../config/email");

function makeError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

function createToken(user) {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw makeError("Authentication configuration error", 500);
  }

  return jwt.sign(
    { id: user._id.toString(), role: "customer" },
    process.env.JWT_SECRET,
    { expiresIn: "30d" }
  );
}

function safeUser(user) {
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    phone: user.phone || "",
    emailVerifiedAt: user.emailVerifiedAt,
    createdAt: user.createdAt
  };
}

async function register(data) {
  const existing = await repository.findByEmail(data.email);

  if (existing) {
    throw makeError("Email already registered", 409);
  }

  const password = await bcrypt.hash(data.password, 12);

  const user = await repository.create({
    name: data.name,
    email: data.email,
    phone: data.phone || "",
    password
  });

  return {
    token: createToken(user),
    user: safeUser(user)
  };
}

async function login(email, password) {
  const user = await repository.findByEmail(email);

  if (!user || !user.isActive) {
    throw makeError("Invalid email or password", 401);
  }

  const validPassword = await bcrypt.compare(password, user.password);

  if (!validPassword) {
    throw makeError("Invalid email or password", 401);
  }

  return {
    token: createToken(user),
    user: safeUser(user)
  };
}

async function requestPasswordReset(email) {
  const genericMessage =
    "If an account exists with this email, a password reset link has been sent.";

  const user = await repository.findByEmail(email);

  if (!user || !user.isActive) {
    return { message: genericMessage };
  }

  const resetToken = crypto.randomBytes(32).toString("hex");

  const resetTokenHash = crypto
    .createHash("sha256")
    .update(resetToken)
    .digest("hex");

  const resetExpires = new Date(Date.now() + 15 * 60 * 1000);

  await repository.update(user._id, {
    passwordResetTokenHash: resetTokenHash,
    passwordResetExpires: resetExpires
  });

  const frontendUrl = (
    process.env.FRONTEND_URL ||
    process.env.CLIENT_URL ||
    "http://localhost:5173"
  ).replace(/\/+$/, "");

  const resetUrl =
    `${frontendUrl}/reset-password?token=${resetToken}`;

  const subject = "Reset your ADYA password";

  const text = `
Hello ${user.name || "there"},

We received a request to reset your ADYA account password.

Use the link below to reset your password:

${resetUrl}

This link will expire in 15 minutes.

If you did not request a password reset, you can safely ignore this email.

ADYA
  `.trim();

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 32px 24px; color: #333333; background-color: #ffffff;">
      <h1 style="font-size: 26px; letter-spacing: 2px; color: #641f32; text-align: center;">
        ADYA
      </h1>

      <h2 style="font-size: 22px; margin-top: 32px;">
        Reset your password
      </h2>

      <p style="font-size: 15px; line-height: 1.7;">
        Hello ${user.name || "there"},
      </p>

      <p style="font-size: 15px; line-height: 1.7;">
        We received a request to reset the password for your ADYA account.
        Click the button below to choose a new password.
      </p>

      <div style="text-align: center; margin: 32px 0;">
        <a
          href="${resetUrl}"
          style="display: inline-block; padding: 14px 28px; background-color: #641f32; color: #ffffff; text-decoration: none; font-size: 14px; letter-spacing: 1px;"
        >
          RESET PASSWORD
        </a>
      </div>

      <p style="font-size: 14px; line-height: 1.7;">
        This link will expire in 15 minutes.
      </p>

      <p style="font-size: 14px; line-height: 1.7;">
        If you did not request a password reset, you can safely ignore this email.
        Your password will remain unchanged.
      </p>

      <p style="font-size: 13px; line-height: 1.7; color: #777777; margin-top: 32px;">
        If the button does not work, copy and paste this link into your browser:
        <br />
        <a href="${resetUrl}" style="color: #641f32; word-break: break-all;">
          ${resetUrl}
        </a>
      </p>

      <hr style="border: none; border-top: 1px solid #eeeeee; margin: 32px 0;" />

      <p style="font-size: 12px; color: #999999; text-align: center;">
        ADYA — An expression of elegance
      </p>
    </div>
  `;

  try {
    await sendEmail({
      to: user.email,
      subject,
      text,
      html
    });
  } catch (error) {
    await repository.update(user._id, {
      passwordResetTokenHash: undefined,
      passwordResetExpires: undefined
    });

    console.error("ADYA PASSWORD RESET EMAIL ERROR:", error);

    throw makeError("Unable to send password reset email. Please try again later.", 503);
  }

  return { message: genericMessage };
}

async function resetPassword(token, newPassword) {
  if (!token || typeof token !== "string") {
    throw makeError("Invalid or expired password reset link", 400);
  }

  const tokenHash = crypto
    .createHash("sha256")
    .update(token)
    .digest("hex");

  const user = await repository.findByPasswordResetTokenHash(tokenHash);

  if (
    !user ||
    !user.isActive ||
    !user.passwordResetExpires ||
    user.passwordResetExpires.getTime() <= Date.now()
  ) {
    throw makeError("Invalid or expired password reset link", 400);
  }

  const password = await bcrypt.hash(newPassword, 12);

  const updated = await repository.update(user._id, {
    password,
    passwordResetTokenHash: undefined,
    passwordResetExpires: undefined
  });

  if (!updated) {
    throw makeError("Unable to reset password. Please try again.", 500);
  }

  return {
    message: "Your password has been reset successfully. You can now log in."
  };
}

async function listUsers() {
  return repository.findAll();
}

async function getUser(id) {
  if (!mongoose.isValidObjectId(id)) {
    throw makeError("Invalid user ID", 400);
  }

  const user = await repository.findById(id);

  if (!user) {
    throw makeError("User not found", 404);
  }

  return user;
}

async function updateProfile(id, data) {
  const user = await getUser(id);

  if (data.email && data.email !== user.email) {
    const existing = await repository.findByEmail(data.email);

    if (existing) {
      throw makeError("Email already registered", 409);
    }
  }

  const updated = await repository.update(id, data);

  if (!updated) {
    throw makeError("User not found", 404);
  }

  return updated;
}

async function updateStatus(id, isActive) {
  await getUser(id);

  const updated = await repository.update(id, { isActive });

  if (!updated) {
    throw makeError("User not found", 404);
  }

  return updated;
}

module.exports = {
  register,
  login,
  requestPasswordReset,
  resetPassword,
  listUsers,
  getUser,
  updateProfile,
  updateStatus
};
