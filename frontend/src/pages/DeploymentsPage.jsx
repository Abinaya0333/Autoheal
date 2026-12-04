import { Rocket } from 'lucide-react';
import EmptyState from '../components/EmptyState';

export default function DeploymentsPage() {
  return (
    <EmptyState
      icon={Rocket}
      stageLabel="Stage 1+"
      title="Deployment Pipeline Not Yet Active"
      description="Container builds, isolated runtime orchestration, and automated rollback pipelines are intentionally disabled in Stage 0."
    />
  );
}
