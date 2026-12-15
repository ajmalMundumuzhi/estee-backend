const PaymentTransaction = require("../../models/PaymentTransaction");

async function createTransaction(data) {
  return PaymentTransaction.create(data);
}

async function findTransactions(filter, skip, limit) {
  return PaymentTransaction.find(filter)
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    .lean();
}

async function countTransactions(filter) {
  return PaymentTransaction.countDocuments(filter);
}

async function findTransactionById(id, session = null) {
  const query = PaymentTransaction.findById(id);

  if (session) {
    query.session(session);
  }

  return query;
}

async function findByStripeSessionId(sessionId) {
  return PaymentTransaction.findOne({
    stripeCheckoutSessionId: sessionId,
    paymentMethod: "stripe",
    transactionType: "payment"
  });
}

async function findByRazorpayOrderId(orderId) {
  return PaymentTransaction.findOne({
    razorpayOrderId: orderId,
    paymentMethod: "razorpay",
    transactionType: "payment"
  });
}

async function findByRazorpayPaymentId(paymentId) {
  return PaymentTransaction.findOne({
    razorpayPaymentId: paymentId,
    paymentMethod: "razorpay",
    transactionType: "payment"
  });
}

async function findByOrderId(
  orderId,
  paymentMethod = null
) {
  const filter = {
    orderId,
    transactionType: "payment",
    status: {
      $in: ["initiated", "pending", "succeeded"]
    }
  };

  if (paymentMethod) {
    filter.paymentMethod = paymentMethod;
  }

  return PaymentTransaction.findOne(filter)
    .sort({ createdAt: -1 });
}

async function updateTransaction(
  id,
  data,
  options = {}
) {
  return PaymentTransaction.findByIdAndUpdate(
    id,
    { $set: data },
    {
      returnDocument: "after",
      runValidators: true,
      ...options
    }
  );
}

module.exports = {
  createTransaction,
  findTransactions,
  countTransactions,
  findTransactionById,
  findByStripeSessionId,
  findByRazorpayOrderId,
  findByRazorpayPaymentId,
  findByOrderId,
  updateTransaction
};