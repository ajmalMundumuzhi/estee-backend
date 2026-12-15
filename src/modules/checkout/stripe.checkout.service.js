const {
  buildCheckoutForStripe
} = require("./checkout.service");

const {
  createOrder
} = require("../orders/orders.service");

const {
  createCheckoutSession
} = require(
  "../payment-transaction/payment.transactions.service"
);

async function createStripeCheckout(userId, data) {
  if (
    data.paymentMethod &&
    data.paymentMethod !== "stripe"
  ) {
    throw Object.assign(
      new Error(
        "This checkout endpoint only supports Stripe"
      ),
      { statusCode: 400 }
    );
  }

  const checkout = await buildCheckoutForStripe(
    userId,
    data
  );

  const order = await createOrder({
    customerId: userId,

    paymentMethod: "stripe",

    addressId:
      checkout.address._id.toString(),

    countryCode:
      checkout.countryCode,

    currency:
      checkout.currency,

    couponCode:
      data.couponCode || undefined,

    items: checkout.items.map(item => ({
      productId:
        item.productId.toString(),

      variantId:
        item.variantId.toString(),

      sizeOptionId:
        item.sizeOptionId.toString(),

      quantity:
        item.quantity
    }))
  });

  const payment = await createCheckoutSession(
    order._id,
    userId
  );

  return {
    ...payment,

    orderId: order._id,

    paymentMethod: "stripe",

    checkoutSessionId:
      payment.checkoutSessionId ||
      payment.sessionId,

    countryCode:
      order.countryCode,

    currency:
      order.currency,

    amount:
      order.totalAmount
  };
}

module.exports = {
  createStripeCheckout
};