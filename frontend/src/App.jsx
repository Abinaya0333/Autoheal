import { useCallback, useEffect, useState } from 'react';
import Header from './components/Header';
import Sidebar, { NAV_ITEMS } from './components/Sidebar';
import ApplicationsPage from './pages/ApplicationsPage';
import DashboardPage from './pages/DashboardPage';
import DeploymentsPage from './pages/DeploymentsPage';
import MonitoringPage from './pages/MonitoringPage';
import SelfHealingPage from './pages/SelfHealingPage';
import SettingsPage from './pages/SettingsPage';
import { fetchHealth } from './services/api';

const PAGE_COMPONENTS = {
  dashboard: DashboardPage,
  applications: ApplicationsPage,
  deployments: DeploymentsPage,
  monitoring: MonitoringPage,
  'self-healing': SelfHealingPage,
  settings: SettingsPage,
};

export default function App() {
  const [activePage, setActivePage] = useState('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [healthState, setHealthState] = useState({
    status: 'checking',
    data: null,
    error: null,
    lastChecked: null,
  });

  const checkHealth = useCallback(async (signal) => {
    setHealthState((prev) => ({
      ...prev,
      status: 'checking',
      error: null,
    }));

    try {
      const data = await fetchHealth(signal);
      setHealthState({
        status: data?.status === 'healthy' ? 'healthy' : 'offline',
        data,
        error: null,
        lastChecked: new Date().toLocaleTimeString(),
      });
    } catch (err) {
      if (err.name === 'AbortError') return;
      setHealthState({
        status: 'offline',
        data: null,
        error: err.message || 'Unable to reach backend API',
        lastChecked: new Date().toLocaleTimeString(),
      });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    checkHealth(controller.signal);
    return () => controller.abort();
  }, [checkHealth]);

  const currentNav = NAV_ITEMS.find((item) => item.id === activePage) || NAV_ITEMS[0];
  const ActivePageComponent = PAGE_COMPONENTS[activePage] || DashboardPage;

  return (
    <div className="flex min-h-screen bg-surface-950 text-slate-100">
      <Sidebar
        activePage={activePage}
        onNavigate={setActivePage}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <Header
          title={currentNav.label}
          onOpenMenu={() => setSidebarOpen(true)}
          healthState={healthState}
          onRefreshHealth={() => checkHealth()}
        />

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">
          <ActivePageComponent healthState={healthState} />
        </main>
      </div>
    </div>
  );
}
