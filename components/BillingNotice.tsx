"use client";
import React, { useEffect, useState } from 'react';
import { AlertTriangle, Ban } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { billingNotice, type BillingState } from '@/lib/billing/notice';
import { useAppStore } from '../store';

const REFRESH_MS = 15 * 60_000;

/** Subscription warnings for the signed-in outlet (trial ending, payment overdue, sales paused). */
export const BillingNotice: React.FC = () => {
  const outletId = useAppStore((state) => state.connectedOutlet?.outletId);
  const isOwner = useAppStore((state) => state.connectedOutlet?.role === 'owner');
  const [billing, setBilling] = useState<BillingState | null>(null);

  useEffect(() => {
    if (!outletId) return;
    let current = true;
    const load = async () => {
      const { data, error } = await supabase.rpc('get_pos_billing', { p_outlet: outletId });
      // A failed lookup shows nothing: pos_checkout still enforces the subscription.
      if (current) setBilling(error ? null : (data as BillingState | null));
    };
    void load();
    const timer = window.setInterval(load, REFRESH_MS);
    return () => { current = false; window.clearInterval(timer); setBilling(null); };
  }, [outletId]);

  const notice = billingNotice(billing);
  if (!notice) return null;
  const blocked = notice.tone === 'blocked';
  return (
    <div role={blocked ? 'alert' : 'status'}
      className={`border-b px-6 py-3 flex items-start gap-3 ${blocked ? 'bg-red-50 border-red-200 text-red-900' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
      {blocked ? <Ban size={18} className="mt-0.5 shrink-0" aria-hidden="true" /> : <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />}
      <div>
        <p className="font-bold text-sm leading-tight">{notice.title}</p>
        <p className="text-xs mt-0.5">{notice.detail}</p>
      </div>
      {isOwner && (
        <a href="/owner/billing" className="ml-auto shrink-0 self-center rounded-lg border border-current px-3 py-1.5 text-xs font-bold">
          Renew now
        </a>
      )}
    </div>
  );
};
