import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  Globe,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  X,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LandingPage } from './components/LandingPage.tsx';

const AuthView = lazy(() => import('./components/AuthView.tsx').then((module) => ({ default: module.AuthView })));
const IncidentsView = lazy(() => import('./components/IncidentsView.tsx').then((module) => ({ default: module.IncidentsView })));
const MonitorsView = lazy(() => import('./components/MonitorsView.tsx').then((module) => ({ default: module.MonitorsView })));
const OverviewView = lazy(() => import('./components/OverviewView.tsx').then((module) => ({ default: module.OverviewView })));
const PublicStatusPageView = lazy(() => import('./components/PublicStatusPageView.tsx').then((module) => ({ default: module.PublicStatusPageView })));
const SettingsView = lazy(() => import('./components/SettingsView.tsx').then((module) => ({ default: module.SettingsView })));
const StatusPagesView = lazy(() => import('./components/StatusPagesView.tsx').then((module) => ({ default: module.StatusPagesView })));
import {
  addIncidentEvent,
  confirmSubscriberToken,
  createAlertChannel,
  createMonitor,
  deleteAlertChannel,
  deleteMonitor,
  deleteStatusPage,
  fetchMyProfile,
  listAlertChannels,
  listAuditLogs,
  listIncidents,
  listMonitors,
  listNotificationDeliveries,
  listStatusPages,
  resolveIncident,
  runDueMonitorChecks,
  runMonitorCheck,
  runRetentionCleanup,
  saveStatusPage,
  setMonitorPaused,
  testAlertChannel,
  toggleAlertChannel,
  unsubscribeSubscriberToken,
  updateMonitor,
  updateMyDisplayName,
} from './lib/apiClient.ts';
import type {
  AlertChannel,
  AuditLogEntry,
  Incident,
  Monitor,
  NotificationDelivery,
  PlanLimits,
  ServerCapabilities,
  StatusPageConfig,
  UserProfile,
} from './types/pulsemonitor.ts';

type WorkspaceTab = 'overview' | 'monitors' | 'incidents' | 'status-pages' | 'settings';

const DEFAULT_LIMITS: PlanLimits = {
  freePlanMaxMonitors: 10,
  defaultIntervalSeconds: 300,
  retentionDays: 7,
  monitorConcurrency: 5,
  monitorTimeoutMs: 10000,
};

const DEFAULT_CAPABILITIES: ServerCapabilities = {
  databaseConfigured: false,
  databaseConnected: false,
  resendConfigured: false,
  schedulerSecretConfigured: false,
  webhookSigningConfigured: false,
};

function getInitialPublicSlug(): string | null {
  const params = new URLSearchParams(window.location.search);
  const querySlug = params.get('status');
  if (querySlug && /^[a-z0-9-]{2,64}$/.test(querySlug.toLowerCase())) {
    return querySlug.toLowerCase();
  }
  const match = window.location.pathname.match(/^\/status\/([a-z0-9-]{2,64})$/i);
  return match ? match[1].toLowerCase() : null;
}

function getInitialSubscriberTokens(): { confirmToken: string | null; unsubscribeToken: string | null } {
  const params = new URLSearchParams(window.location.search);
  const confirmToken = params.get('confirm');
  const unsubscribeToken = params.get('unsubscribe');
  return {
    confirmToken: confirmToken && /^[a-z0-9_-]{8,128}$/i.test(confirmToken) ? confirmToken : null,
    unsubscribeToken: unsubscribeToken && /^[a-z0-9_-]{8,128}$/i.test(unsubscribeToken) ? unsubscribeToken : null,
  };
}

function StandaloneSubscriberTokenView({
  confirmToken,
  unsubscribeToken,
  onOpenStatusSlug,
  onExit,
}: {
  confirmToken: string | null;
  unsubscribeToken: string | null;
  onOpenStatusSlug: (slug: string) => void;
  onExit: () => void;
}) {
  const [state, setState] = useState<{
    status: 'loading' | 'success' | 'error';
    message: string;
    slug?: string;
    title?: string;
  }>({
    status: 'loading',
    message: confirmToken ? 'Confirming your subscription...' : 'Processing unsubscribe request...',
  });

  useEffect(() => {
    let active = true;
    const run = async () => {
      try {
        if (confirmToken) {
          const res = await confirmSubscriberToken(confirmToken);
          if (!active) return;
          setState({ status: 'success', message: res.message, slug: res.statusPageSlug, title: res.statusPageTitle });
        } else if (unsubscribeToken) {
          const res = await unsubscribeSubscriberToken(unsubscribeToken);
          if (!active) return;
          setState({ status: 'success', message: res.message, slug: res.statusPageSlug, title: res.statusPageTitle });
        }
      } catch (err) {
        if (!active) return;
        setState({
          status: 'error',
          message: err instanceof Error ? err.message : 'Unable to process subscriber token.',
        });
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [confirmToken, unsubscribeToken]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
        <h1 className="font-display text-lg font-bold text-slate-900">
          {state.title || 'PulseMonitor Subscription'}
        </h1>
        <p
          className={`text-sm ${
            state.status === 'error'
              ? 'text-red-700'
              : state.status === 'success'
                ? 'text-emerald-700'
                : 'text-slate-600'
          }`}
        >
          {state.message}
        </p>
        <div className="flex items-center justify-center gap-3 pt-2">
          {state.slug && (
            <button
              type="button"
              onClick={() => onOpenStatusSlug(state.slug!)}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 cursor-pointer"
            >
              View Status Page
            </button>
          )}
          <button
            type="button"
            onClick={onExit}
            className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
          >
            Back to Home
          </button>
        </div>
      </div>
    </div>
  );
}

function PulseMonitorApp() {
  const [publicSlug, setPublicSlug] = useState<string | null>(() => getInitialPublicSlug());
  const [subscriberTokens, setSubscriberTokens] = useState<{
    confirmToken: string | null;
    unsubscribeToken: string | null;
  }>(() => getInitialSubscriberTokens());
  const [authReady, setAuthReady] = useState(true);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authScreenMode, setAuthScreenMode] = useState<'none' | 'signin' | 'signup'>('none');

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedMonitor, setSelectedMonitor] = useState<Monitor | null>(null);

  const [limits, setLimits] = useState<PlanLimits>(DEFAULT_LIMITS);
  const [capabilities, setCapabilities] = useState<ServerCapabilities>(DEFAULT_CAPABILITIES);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [channels, setChannels] = useState<AlertChannel[]>([]);
  const [deliveries, setDeliveries] = useState<NotificationDelivery[]>([]);
  const [statusPages, setStatusPages] = useState<StatusPageConfig[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const [loadingData, setLoadingData] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [checkingMonitorId, setCheckingMonitorId] = useState<string | null>(null);
  const [runningAllChecks, setRunningAllChecks] = useState(false);

  // Load server limits & capabilities on startup
  useEffect(() => {
    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data?.limits) setLimits(data.limits);
        if (data?.capabilities) setCapabilities(data.capabilities);
      })
      .catch(() => undefined);
  }, []);

  // Load Firebase Auth after the public landing page can render.
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    const authInitTimer = window.setTimeout(() => {
      void Promise.all([import('firebase/auth'), import('./lib/firebase.ts')])
        .then(([firebaseAuth, firebase]) => {
          if (!active) return;
          unsubscribe = firebaseAuth.onAuthStateChanged(firebase.auth, (user) => {
            if (firebase.isGoogleAuthFlowPending()) return;
            setFirebaseUser(user);
            setAuthReady(true);
            if (user) setAuthScreenMode('none');
          });
        })
        .catch(() => {
          if (active) setAuthReady(true);
        });
    }, 1500);

    return () => {
      active = false;
      window.clearTimeout(authInitTimer);
      unsubscribe?.();
    };
  }, []);

  // Keep the rendered view in sync with browser Back / Forward navigation.
  useEffect(() => {
    const syncRouteFromLocation = () => {
      setPublicSlug(getInitialPublicSlug());
      setSubscriberTokens(getInitialSubscriberTokens());
    };

    window.addEventListener('popstate', syncRouteFromLocation);
    return () => window.removeEventListener('popstate', syncRouteFromLocation);
  }, []);

  const refreshWorkspace = useCallback(async () => {
    const [userProfile, mons, incs, chns, dels, pages, logs] = await Promise.all([
      fetchMyProfile(),
      listMonitors(),
      listIncidents(),
      listAlertChannels(),
      listNotificationDeliveries(),
      listStatusPages(),
      listAuditLogs(),
    ]);

    setProfile(userProfile);
    setMonitors(mons);
    setIncidents(incs);
    setChannels(chns);
    setDeliveries(dels);
    setStatusPages(pages);
    setAuditLogs(logs);
    setSelectedMonitor((prev) => (prev ? mons.find((m) => m.id === prev.id) || null : null));
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    setLoadingData(true);
    setBannerError(null);
    try {
      await refreshWorkspace();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to load workspace data.');
    } finally {
      setLoadingData(false);
    }
  }, [refreshWorkspace]);

  useEffect(() => {
    if (authReady && firebaseUser && !publicSlug) {
      void loadWorkspaceData();
    }
  }, [authReady, firebaseUser, publicSlug, loadWorkspaceData]);

  const runCheckForMonitor = async (mon: Monitor) => {
    if (!firebaseUser) return;
    setCheckingMonitorId(mon.id);
    setBannerError(null);
    try {
      await runMonitorCheck(mon.id);
      const [freshMonitors, freshIncidents, freshDeliveries] = await Promise.all([
        listMonitors(),
        listIncidents(),
        listNotificationDeliveries(),
      ]);
      setMonitors(freshMonitors);
      setIncidents(freshIncidents);
      setDeliveries(freshDeliveries);
      setSelectedMonitor((prev) => (prev ? freshMonitors.find((m) => m.id === prev.id) || null : null));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to run check.');
    } finally {
      setCheckingMonitorId(null);
    }
  };

  const runAllActiveChecks = async () => {
    if (!firebaseUser) return;
    setRunningAllChecks(true);
    setBannerError(null);
    try {
      const freshMonitors = await runDueMonitorChecks();
      const [freshIncidents, freshDeliveries] = await Promise.all([
        listIncidents(),
        listNotificationDeliveries(),
      ]);
      setMonitors(freshMonitors);
      setIncidents(freshIncidents);
      setDeliveries(freshDeliveries);
      setSelectedMonitor((prev) => (prev ? freshMonitors.find((m) => m.id === prev.id) || null : null));
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Failed to run due checks.');
    } finally {
      setRunningAllChecks(false);
    }
  };

  const openPublicSlug = (slug: string) => {
    window.history.pushState({}, '', `/?status=${encodeURIComponent(slug)}`);
    setSubscriberTokens({ confirmToken: null, unsubscribeToken: null });
    setPublicSlug(slug);
  };

  const exitPublicPage = () => {
    window.history.pushState({}, '', '/');
    setSubscriberTokens({ confirmToken: null, unsubscribeToken: null });
    setPublicSlug(null);
  };

  const clearSubscriberActionFromUrl = () => {
    if (publicSlug) {
      window.history.replaceState({}, '', `/?status=${encodeURIComponent(publicSlug)}`);
    } else {
      window.history.replaceState({}, '', '/');
    }
    setSubscriberTokens({ confirmToken: null, unsubscribeToken: null });
  };

  // Render standalone public status page when ?status=slug or /status/slug
  if (publicSlug) {
    return (
      <PublicStatusPageView
        slug={publicSlug}
        confirmToken={subscriberTokens.confirmToken}
        unsubscribeToken={subscriberTokens.unsubscribeToken}
        onClearSubscriberAction={clearSubscriberActionFromUrl}
        onExitPublic={exitPublicPage}
      />
    );
  }

  // Render standalone subscriber confirm/unsubscribe view when ?confirm= or ?unsubscribe= is visited without ?status=
  if (subscriberTokens.confirmToken || subscriberTokens.unsubscribeToken) {
    return (
      <StandaloneSubscriberTokenView
        confirmToken={subscriberTokens.confirmToken}
        unsubscribeToken={subscriberTokens.unsubscribeToken}
        onOpenStatusSlug={openPublicSlug}
        onExit={exitPublicPage}
      />
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">
        Initializing PulseMonitor...
      </div>
    );
  }

  if (!firebaseUser) {
    if (authScreenMode !== 'none') {
      return (
        <AuthView
          initialMode={authScreenMode}
          onBack={() => setAuthScreenMode('none')}
          onAuthenticated={setFirebaseUser}
        />
      );
    }
    return <LandingPage limits={limits} onOpenAuth={(mode) => setAuthScreenMode(mode)} />;
  }

  const navItems: Array<{ id: WorkspaceTab; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'monitors', label: 'Monitors', icon: Activity },
    { id: 'incidents', label: 'Incidents', icon: AlertTriangle },
    { id: 'status-pages', label: 'Status Pages', icon: Globe },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Mobile Header */}
      <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-3 flex items-center justify-between">
        <span className="font-display text-lg font-bold text-slate-900">PulseMonitor</span>
        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          className="p-2 text-slate-600 hover:text-slate-900 rounded-lg cursor-pointer"
        >
          {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      {/* Sidebar */}
      <aside
        className={`${
          mobileMenuOpen ? 'block' : 'hidden'
        } lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200`}
      >
        <div className="hidden lg:flex items-center px-6 py-5 border-b border-slate-200">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900">
            PulseMonitor
          </span>
        </div>

        <nav className="flex-1 p-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  if (item.id !== 'monitors') setSelectedMonitor(null);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="px-2">
            <div className="text-xs font-semibold text-slate-900 truncate">
              {profile?.displayName || firebaseUser.displayName || 'Account'}
            </div>
            <div className="text-xs text-slate-500 truncate">{firebaseUser.email}</div>
          </div>
          <button
            type="button"
            onClick={() => { void import('./lib/firebase.ts').then(({ logOut }) => logOut()).catch(() => setBannerError('Unable to sign out. Please try again.')); }}
            className="w-full flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0">
        <div className="max-w-6xl mx-auto px-6 py-8">
          {bannerError && (
            <div role="alert" className="mb-6 p-4 rounded-xl border border-red-200 bg-red-50 flex items-center justify-between gap-4 text-xs text-red-800">
              <span>{bannerError}</span>
              <button
                type="button"
                onClick={() => setBannerError(null)}
                className="font-semibold underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {activeTab === 'overview' && (
            <OverviewView
              monitors={monitors}
              incidents={incidents}
              loading={loadingData}
              onNavigateMonitors={() => setActiveTab('monitors')}
              onNavigateIncidents={() => setActiveTab('incidents')}
              onSelectMonitor={(mon) => {
                setSelectedMonitor(mon);
                setActiveTab('monitors');
              }}
              onRunAllChecks={runAllActiveChecks}
              runningChecks={runningAllChecks}
            />
          )}

          {activeTab === 'monitors' && (
            <MonitorsView
              uid={firebaseUser.uid}
              monitors={monitors}
              selectedMonitor={selectedMonitor}
              onSelectMonitor={setSelectedMonitor}
              onCreateMonitor={async (input) => {
                const created = await createMonitor(input);
                await runMonitorCheck(created.id).catch(() => undefined);
                const fresh = await listMonitors();
                setMonitors(fresh);
                setIncidents(await listIncidents());
                setAuditLogs(await listAuditLogs());
              }}
              onUpdateMonitor={async (mon, input) => {
                await updateMonitor(mon.id, input);
                const fresh = await listMonitors();
                setMonitors(fresh);
                setSelectedMonitor((prev) => (prev?.id === mon.id ? fresh.find((m) => m.id === mon.id) || null : prev));
                setAuditLogs(await listAuditLogs());
              }}
              onTogglePause={async (mon) => {
                await setMonitorPaused(mon.id, mon.status !== 'paused');
                const fresh = await listMonitors();
                setMonitors(fresh);
                setSelectedMonitor((prev) => (prev?.id === mon.id ? fresh.find((m) => m.id === mon.id) || null : prev));
                setAuditLogs(await listAuditLogs());
              }}
              onDeleteMonitor={async (mon) => {
                await deleteMonitor(mon.id);
                const fresh = await listMonitors();
                setMonitors(fresh);
                setIncidents(await listIncidents());
                if (selectedMonitor?.id === mon.id) setSelectedMonitor(null);
                setAuditLogs(await listAuditLogs());
              }}
              onRunSingleCheck={runCheckForMonitor}
              checkingMonitorId={checkingMonitorId}
              monitorLimit={profile?.monitorLimit ?? limits.freePlanMaxMonitors}
              limits={limits}
            />
          )}

          {activeTab === 'incidents' && (
            <IncidentsView
              incidents={incidents}
              onAddNote={async (inc, msg) => {
                await addIncidentEvent(inc.id, msg);
                setIncidents(await listIncidents());
              }}
              onResolveIncident={async (inc) => {
                await resolveIncident(inc.id);
                setIncidents(await listIncidents());
                setAuditLogs(await listAuditLogs());
              }}
            />
          )}

          {activeTab === 'status-pages' && (
            <StatusPagesView
              pages={statusPages}
              monitors={monitors}
              onSavePage={async (input) => {
                await saveStatusPage({
                  existingId: input.existingId,
                  slug: input.slug,
                  title: input.title,
                  description: input.description,
                  monitorIds: input.monitorIds,
                  isPublished: input.isPublished,
                });
                setStatusPages(await listStatusPages());
                setAuditLogs(await listAuditLogs());
              }}
              onDeletePage={async (page) => {
                await deleteStatusPage(page.id);
                setStatusPages(await listStatusPages());
                setAuditLogs(await listAuditLogs());
              }}
              onOpenPublicSlug={openPublicSlug}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              profile={profile}
              monitors={monitors}
              channels={channels}
              deliveries={deliveries}
              auditLogs={auditLogs}
              limits={limits}
              capabilities={capabilities}
              onUpdateProfileName={async (name) => {
                const updated = await updateMyDisplayName(name);
                setProfile(updated);
                setAuditLogs(await listAuditLogs());
              }}
              onCreateChannel={async (input) => {
                await createAlertChannel(input);
                setChannels(await listAlertChannels());
                setAuditLogs(await listAuditLogs());
              }}
              onToggleChannel={async (ch) => {
                await toggleAlertChannel(ch.id, !ch.enabled);
                setChannels(await listAlertChannels());
              }}
              onDeleteChannel={async (ch) => {
                await deleteAlertChannel(ch.id);
                setChannels(await listAlertChannels());
                setAuditLogs(await listAuditLogs());
              }}
              onTestChannel={async (ch) => {
                await testAlertChannel(ch.id);
                setDeliveries(await listNotificationDeliveries());
              }}
              onRunRetentionCleanup={async () => {
                const removed = await runRetentionCleanup();
                setAuditLogs(await listAuditLogs());
                return removed;
              }}
            />
          )}
        </div>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-600">Loading PulseMonitor...</div>}>
        <PulseMonitorApp />
      </Suspense>
    </ErrorBoundary>
  );
}
