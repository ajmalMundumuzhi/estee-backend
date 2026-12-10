const Coupon = require("../../models/Coupon");
const CouponRedemption = require("../../models/CouponRedemption");

function withSession(query, session) {
  return session ? query.session(session) : query;
}

function findAll(filter = {}, session = null) {
  return withSession(
    Coupon.find({
      ...filter,
      isDeleted: { $ne: true }
    }).sort({ createdAt: -1 }),
    session
  );
}

function findById(id, session = null) {
  return withSession(
    Coupon.findOne({
      _id: id,
      isDeleted: { $ne: true }
    }),
    session
  );
}

function findByCode(code, session = null) {
  return withSession(
    Coupon.findOne({
      code: String(code).trim().toUpperCase(),
      isDeleted: { $ne: true }
    }),
    session
  );
}

function findByCodeIncludingDeleted(
  code,
  session = null
) {
  return withSession(
    Coupon.findOne({
      code: String(code).trim().toUpperCase()
    }),
    session
  );
}

async function create(data, session = null) {
  const coupon = new Coupon(data);

  return coupon.save(
    session ? { session } : {}
  );
}

async function update(id, data, session = null) {
  const coupon = await findById(id, session);

  if (!coupon) {
    return null;
  }

  coupon.set(data);

  return coupon.save(
    session ? { session } : {}
  );
}

function remove(id, session = null) {
  return Coupon.findOneAndUpdate(
    {
      _id: id,
      isDeleted: { $ne: true }
    },
    {
      $set: {
        isDeleted: true,
        isActive: false
      }
    },
    {
      returnDocument: "after",
      runValidators: true,
      ...(session ? { session } : {})
    }
  );
}

function findRedemptionByOrderId(
  orderId,
  session = null
) {
  return withSession(
    CouponRedemption.findOne({ orderId }),
    session
  );
}

function countCouponRedemptions(
  couponId,
  session = null
) {
  return withSession(
    CouponRedemption.countDocuments({
      couponId,
      status: "redeemed"
    }),
    session
  );
}

function countCouponReservations(
  couponId,
  session = null
) {
  return withSession(
    CouponRedemption.countDocuments({
      couponId,
      status: "reserved"
    }),
    session
  );
}

function countCustomerCouponUsage(
  couponId,
  customerId,
  session = null
) {
  return withSession(
    CouponRedemption.countDocuments({
      couponId,
      customerId,
      status: {
        $in: ["reserved", "redeemed"]
      }
    }),
    session
  );
}

async function createRedemption(
  data,
  session = null
) {
  const redemption = new CouponRedemption(data);

  return redemption.save(
    session ? { session } : {}
  );
}

function findExpiredReservations(
  now = new Date(),
  limit = 100,
  session = null
) {
  return withSession(
    CouponRedemption.find({
      status: "reserved",
      reservationExpiresAt: {
        $ne: null,
        $lte: now
      }
    })
      .sort({ reservationExpiresAt: 1 })
      .limit(limit),
    session
  );
}

module.exports = {
  findAll,
  findById,
  findByCode,
  findByCodeIncludingDeleted,
  create,
  update,
  remove,
  findRedemptionByOrderId,
  countCouponRedemptions,
  countCouponReservations,
  countCustomerCouponUsage,
  createRedemption,
  findExpiredReservations
};