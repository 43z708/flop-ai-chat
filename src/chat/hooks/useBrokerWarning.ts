// The early warning from FLOP's public record (lib/flop/broker.ts). Read when a place that shows it appears; unreadable means nothing.
// While BROKER_WARNING_ENABLED is false, nothing is requested and nothing is shown.
import { useEffect, useState } from 'react';
import { brokerWarning, loadBrokerRecord, type BrokerRecord, type BrokerWarning } from '../../lib/flop/broker';

/**
 * The warning to show, or undefined. `answeredAt` is the last answer that came back in this browser (an answer after the
 * recorded opening means the gateway is working, so nothing is shown).
 */
export function useBrokerWarning(answeredAt: number | null): BrokerWarning | undefined {
  const [record, setRecord] = useState<BrokerRecord | undefined>();
  useEffect(() => {
    let alive = true;
    void loadBrokerRecord().then((r) => alive && setRecord(r));
    return () => {
      alive = false;
    };
  }, []);
  // The age is fixed when the record is read (by the explorer's clock), so rendering never depends on the time
  return brokerWarning(record, answeredAt);
}
