import { COLLECTION_PAYMENT_TYPES } from "../../constants/payment.constants.js";
import { dispatchBookingConfirmationEmailIfNeeded } from "../../integrations/mail/booking-confirmation-email.js";
import { bookingReadInclude } from "../../presenters/booking.presenter.js";
import { parseBookingId } from "../../validators/booking.validator.js";

export const CONFIRMATION_PAYMENT_TYPES = COLLECTION_PAYMENT_TYPES;

export class BookingConfirmationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BookingConfirmationError";
    this.code = code;
  }
}

export async function confirmBookingInTransaction(
  tx,
  bookingId,
  confirmationSignal = null,
) {
  const id = parseBookingId(bookingId);
  if (!tx?.$queryRaw || !tx?.booking?.findFirst || !tx?.booking?.update)
    throw new BookingConfirmationError(
      "INVALID_TRANSACTION_CLIENT",
      "Transaction client cannot confirm Booking",
    );

  await tx.$queryRaw`SELECT id FROM Booking WHERE id = ${id} FOR UPDATE`;
  const booking = await tx.booking.findFirst({
    where: { id, status: { not: "NO_SHOW" } },
    include: bookingReadInclude,
  });
  if (!booking)
    throw new BookingConfirmationError("BOOKING_NOT_FOUND", "Booking not found");
  if (booking.status === "CONFIRMED") return booking;
  if (booking.status !== "PENDING")
    throw new BookingConfirmationError(
      "INVALID_BOOKING_STATUS",
      "Invalid booking status",
    );

  const hasSuccessPayment = (booking.invoice?.payments || []).some(
    (payment) =>
      payment.status === "SUCCESS"
      && CONFIRMATION_PAYMENT_TYPES.includes(payment.type),
  );
  if (!hasSuccessPayment)
    throw new BookingConfirmationError(
      "PAYMENT_REQUIRED_TO_CONFIRM_BOOKING",
      "Payment required to confirm booking",
    );

  await tx.invoice.update({
    where: { id: booking.invoice.id },
    data: { status: "ACTIVE" },
  });
  const confirmedBooking = await tx.booking.update({
    where: { id },
    data: { status: "CONFIRMED" },
    include: bookingReadInclude,
  });
  if (confirmationSignal) {
    confirmationSignal.newlyConfirmed = true;
    confirmationSignal.confirmedBookingId = id;
  }
  return confirmedBooking;
}

export async function confirmBooking(
  client,
  bookingId,
  { sendConfirmationEmail } = {},
) {
  if (!client?.$transaction)
    throw new BookingConfirmationError(
      "INVALID_PRISMA_CLIENT",
      "Prisma client cannot open a Booking confirmation transaction",
    );
  const confirmationSignal = { newlyConfirmed: false, confirmedBookingId: null };
  const booking = await client.$transaction((tx) =>
    confirmBookingInTransaction(tx, bookingId, confirmationSignal));
  await dispatchBookingConfirmationEmailIfNeeded(confirmationSignal, {
    ...(sendConfirmationEmail ? { send: sendConfirmationEmail } : {}),
  });
  return booking;
}

export function mapBookingConfirmationError(error) {
  const mapped = {
    INVALID_ID: 400,
    BOOKING_NOT_FOUND: 404,
    INVALID_BOOKING_STATUS: 400,
    PAYMENT_REQUIRED_TO_CONFIRM_BOOKING: 400,
  };
  return {
    status: mapped[error?.code] || 500,
    message: mapped[error?.code] ? error.message : "Internal server error",
  };
}
