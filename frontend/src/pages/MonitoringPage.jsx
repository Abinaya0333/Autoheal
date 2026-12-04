import { Activity } from 'lucide-react';
import EmptyState from '../components/EmptyState';

export default function MonitoringPage() {
  return (
    <EmptyState
      icon={Activity}
      stageLabel="Later Stage"
      title="Live Telemetry & Auto-Healing Not Yet Active"
      description="Real-time container health checks, WebSocket log streaming, and GPT-4o-mini incident diagnostics will be added in later stages."
    />
  );
}
