import { PAYMENT_DETAIL_SELECT, presentPayment } from "./payment.presenter.js";

export const INVOICE_ITEM_DETAIL_SELECT = Object.freeze({
  id: true,
  type: true,
  description: true,
  quantity: true,
  unitPrice: true,
  totalPrice: true,
  taxExempt: true,
  serviceId: true,
  promotionId: true,
  createdAt: true,
  updatedAt: true,
});

export const INVOICE_PROMOTION_DETAIL_SELECT = Object.freeze({
  id: true,
  promotionId: true,
  promotionCode: true,
  promotionName: true,
  discountType: true,
  discountValue: true,
  discountAmount: true,
  createdAt: true,
  updatedAt: true,
});

export const INVOICE_DETAIL_SELECT = Object.freeze({
  id: true,
  invoiceCode: true,
  bookingId: true,
  status: true,
  subtotal: true,
  discountAmount: true,
  remainingAmount: true,
  issuedAt: true,
  paidAt: true,
  tax: true,
  serviceCharge: true,
  taxRates: true,
  paidAmount: true,
  createdAt: true,
  updatedAt: true,
  items: { select: INVOICE_ITEM_DETAIL_SELECT },
  invoicePromotions: { select: INVOICE_PROMOTION_DETAIL_SELECT },
  payments: { select: PAYMENT_DETAIL_SELECT },
});

const presentInvoiceItem = (item) => ({
  id: item.id,
  type: item.type,
  description: item.description,
  quantity: item.quantity,
  unitPrice: Number(item.unitPrice),
  totalPrice: Number(item.totalPrice),
  taxExempt: Boolean(item.taxExempt),
  serviceId: item.serviceId,
  promotionId: item.promotionId,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

const presentInvoicePromotion = (promotion) => ({
  id: promotion.id,
  promotionId: promotion.promotionId,
  promotionCode: promotion.promotionCode,
  promotionName: promotion.promotionName,
  discountType: promotion.discountType,
  discountValue: Number(promotion.discountValue),
  discountAmount: Number(promotion.discountAmount),
  createdAt: promotion.createdAt,
  updatedAt: promotion.updatedAt,
});

export function presentInvoice(invoice) {
  const subtotal = Number(invoice.subtotal ?? 0);
  const discountAmount = Number(invoice.discountAmount ?? 0);
  const taxAmount = Number(invoice.tax ?? 0);
  const serviceChargeAmount = Number(invoice.serviceCharge ?? 0);
  const paidAmount = Number(invoice.paidAmount ?? 0);
  const remainingAmount = Number(invoice.remainingAmount ?? 0);

  return {
    id: invoice.id,
    invoiceCode: invoice.invoiceCode,
    bookingId: invoice.bookingId,
    status: invoice.status,
    subtotal,
    discountAmount,
    taxAmount,
    serviceChargeAmount,
    taxRates: invoice.taxRates ?? null,
    paidAmount,
    remainingAmount,
    issuedAt: invoice.issuedAt,
    paidAt: invoice.paidAt,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
    items: (invoice.items ?? []).map(presentInvoiceItem),
    promotions: (invoice.invoicePromotions ?? []).map(presentInvoicePromotion),
    payments: (invoice.payments ?? []).map(presentPayment),
    invoiceId: invoice.id,
    discount: discountAmount,
    tax: taxAmount,
    total: Math.max(0, subtotal - discountAmount) + serviceChargeAmount + taxAmount,
  };
}
