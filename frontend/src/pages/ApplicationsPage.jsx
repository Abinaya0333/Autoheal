import { Boxes } from 'lucide-react';
import EmptyState from '../components/EmptyState';

export default function ApplicationsPage() {
  return (
    <EmptyState
      icon={Boxes}
      stageLabel="Stage 1+"
      title="Applications Registry Not Yet Active"
      description="Repository registration, isolated build workspaces, and application profiles will be implemented in Stage 1 after the Stage 0 foundation is approved."
    />
  );
}
