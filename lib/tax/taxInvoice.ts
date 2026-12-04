import type { Order, SystemSettings } from '@/types';

const SERVICE_MODES: Record<string, string> = {
  'dine-in': 'Dine-in', dine_in: 'Dine-in', takeaway: 'Takeaway', delivery: 'Delivery',
};

/** "2.5%" for a 5% rate split into CGST and SGST. */
export const halfRate = (rate: number) => `${Number((rate / 2).toFixed(2))}%`;

/** Receipt lines a GST tax invoice must carry (Rule 46 of the CGST Rules). */
export function taxInvoiceDetails(order: Order, settings: Partial<SystemSettings>) {
  const stateCode = order.posStateCode ?? settings.stateCode ?? '';
  const codes = Array.from(new Set(order.items.map((item) => item.product.hsnCode || '996331')));
  return {
    supplierName: settings.legalName || settings.tradeName || settings.storeName || 'Outlet',
    gstin: settings.gstin || '',
    placeOfSupply: settings.stateName ? `${settings.stateName} (${stateCode})` : stateCode,
    serviceMode: SERVICE_MODES[order.type] ?? 'Counter',
    sacCodes: codes.join(', '),
    gstRate: order.gstRate ?? settings.gstRate ?? 0,
    taxableValue: Number((order.subtotal - order.discount).toFixed(2)),
    supplyType: order.customerGstin ? 'B2B' : 'B2C',
  };
}
