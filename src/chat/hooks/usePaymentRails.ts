// Call the hooks of all payment methods together. The list and enabled/disabled state are in rails.ts.
import type { Session } from '../../lib/flop/session';
import type { PaymentRail, PaymentSource } from '../payment';
import { PAYMENT_METHODS } from '../rails';
import { useAllowanceRail } from './useAllowanceRail';
import { useWalletRail } from './useWalletRail';

/**
 * Call the hooks of all payment methods in the same order every time (to keep the hooks call order).
 * An unusable method is called with enabled: false and does no network or signing. The wallet connects only while selected.
 */
export function usePaymentRails(
  session: Session,
  locale = 'en',
  selected: PaymentSource = 'allowance',
): Record<PaymentSource, PaymentRail> {
  const on = (s: PaymentSource) => PAYMENT_METHODS.some((m) => m.source === s && m.available);
  const allowance = useAllowanceRail(session, on('allowance'), locale);
  const wallet = useWalletRail(session, on('wallet'), selected === 'wallet', locale);
  return { allowance, wallet };
}
