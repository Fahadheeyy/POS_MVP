"use client";
import React, { useState } from 'react';
import { X } from 'lucide-react';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { isValidGstin, normalizeGstin } from '@/lib/tax/gstin';
import { useAppStore } from '../../store';

interface BusinessInvoiceDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * Collects a GST-registered buyer's GSTIN, registered name and address so the tax invoice is
 * issued to them (a B2B invoice they can claim input tax credit on). pos_checkout checks the
 * same fields again.
 */
export const BusinessInvoiceDialog: React.FC<BusinessInvoiceDialogProps> = ({ isOpen, onClose }) => {
  const dialog = useDialogFocus(isOpen, onClose);
  if (!isOpen) return null;
  return (
    <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="business-invoice-title" tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/40 backdrop-blur-sm animate-fadeIn p-4">
      <BusinessInvoiceForm onClose={onClose} />
    </div>
  );
};

const BusinessInvoiceForm: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { customerName, businessCustomer, setBusinessCustomer } = useAppStore();
  const [gstin, setGstin] = useState(businessCustomer?.gstin ?? '');
  const [name, setName] = useState(businessCustomer ? customerName : '');
  const [address, setAddress] = useState(businessCustomer?.address ?? '');
  const [error, setError] = useState('');

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const value = normalizeGstin(gstin);
    if (!isValidGstin(value)) {
      setError('This GSTIN is not valid. Check all 15 characters against the customer’s registration.');
      return;
    }
    if (!name.trim() || name.trim().toLowerCase() === 'guest' || !address.trim()) {
      setError('Enter the registered business name and address as they appear on the GST registration.');
      return;
    }
    setBusinessCustomer({ gstin: value, name: name.trim(), address: address.trim() });
    onClose();
  };

  const remove = () => {
    setBusinessCustomer(null);
    onClose();
  };

  const field = 'w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:border-gray-500';
  return (
    <div className="bg-white border border-gray-200 rounded-3xl w-full max-w-sm p-6 shadow-modal relative">
      <button type="button" aria-label="Close dialog" onClick={onClose}
        className="absolute top-4 right-4 text-gray-400 hover:text-gray-600 p-1 rounded-lg">
        <X size={18} />
      </button>
      <h3 id="business-invoice-title" className="font-bold text-gray-900 text-lg">Business invoice</h3>
      <p className="text-xs text-gray-500 mt-1 mb-4">
        For a GST-registered customer. Their GSTIN, name and address are printed on the tax invoice.
      </p>
      <form onSubmit={save} className="space-y-3" noValidate>
        <div>
          <label htmlFor="business-gstin" className="block text-xs font-semibold text-gray-700 mb-1">Customer GSTIN</label>
          <input id="business-gstin" value={gstin} maxLength={20} autoComplete="off" spellCheck={false}
            onChange={(event) => { setGstin(event.target.value.toUpperCase()); setError(''); }}
            placeholder="15 characters, e.g. 27AAPFU0939F1ZV" className={`${field} font-mono uppercase`} />
        </div>
        <div>
          <label htmlFor="business-name" className="block text-xs font-semibold text-gray-700 mb-1">Registered business name</label>
          <input id="business-name" value={name} maxLength={200}
            onChange={(event) => { setName(event.target.value); setError(''); }} className={field} />
        </div>
        <div>
          <label htmlFor="business-address" className="block text-xs font-semibold text-gray-700 mb-1">Registered address</label>
          <textarea id="business-address" value={address} maxLength={300} rows={3}
            onChange={(event) => { setAddress(event.target.value); setError(''); }} className={`${field} resize-none`} />
        </div>
        {error && <p role="alert" className="text-xs font-semibold text-red-600">{error}</p>}
        <div className="flex gap-2 pt-1">
          {businessCustomer && (
            <button type="button" onClick={remove}
              className="py-2.5 px-4 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-50">
              Remove
            </button>
          )}
          <button type="submit"
            className="flex-1 py-2.5 px-4 rounded-xl bg-brand-orange hover:bg-slate-700 text-white text-xs font-black">
            Bill to this business
          </button>
        </div>
      </form>
    </div>
  );
};
