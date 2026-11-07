import { useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import ActivityPanel from './ActivityPanel';
import { analyticsApi, catalogApi, identityApi, inventoryApi, ordersApi, type DemandForecast, type Order, type Product, type Session, type User } from './api';

const sessionStorageKey = 'uch-fyd.session.v1';

function formatLineTotal(unitPrice: string, quantity: number): string {
  const [whole, fraction = ''] = unitPrice.split('.');
  const cents = (Number(whole) * 100 + Number(fraction.padEnd(2, '0'))) * quantity;
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
}

function readSession(): Session | null {
  try {
    const value = sessionStorage.getItem(sessionStorageKey);
    return value ? (JSON.parse(value) as Session) : null;
  } catch {
    sessionStorage.removeItem(sessionStorageKey);
    return null;
  }
}

export default function App() {
  const [session, setSession] = useState<Session | null>(readSession);
  const [notice, setNotice] = useState('');

  function signIn(nextSession: Session) {
    sessionStorage.setItem(sessionStorageKey, JSON.stringify(nextSession));
    setSession(nextSession);
    setNotice('');
  }

  async function signOut() {
    if (session) {
      await identityApi.logout(session.refreshToken).catch(() => undefined);
    }
    sessionStorage.removeItem(sessionStorageKey);
    setSession(null);
    setNotice('Cerraste la sesión.');
  }

  if (!session) {
    return <AuthScreen onSignIn={signIn} notice={notice} />;
  }

  return (
    <div className="app-shell">
      <TopBar user={session.user} onSignOut={signOut} />
      {session.user.role === 'ADMIN' ? (
        <AdminArea session={session} />
      ) : (
        <CustomerDashboard session={session} />
      )}
    </div>
  );
}

type TabItem<T extends string> = { key: T; label: string };

// Lee la pestaña guardada para el rol; si no existe o no es válida, usa la primera
function readTab<T extends string>(role: string, tabs: TabItem<T>[]): T {
  try {
    const saved = sessionStorage.getItem(`uch-fyd.tab.v1.${role}`);
    const match = tabs.find((tab) => tab.key === saved);
    if (match) return match.key;
  } catch {
    // Sin acceso a sessionStorage: se usa la primera pestaña
  }
  return tabs[0].key;
}

function saveTab(role: string, key: string) {
  try {
    sessionStorage.setItem(`uch-fyd.tab.v1.${role}`, key);
  } catch {
    // Si no se puede guardar, no pasa nada
  }
}

// Hook que mantiene la pestaña activa y la recuerda por rol
function useTab<T extends string>(role: string, tabs: TabItem<T>[]) {
  const [tab, setTabState] = useState<T>(() => readTab(role, tabs));
  function setTab(key: T) {
    setTabState(key);
    saveTab(role, key);
  }
  return [tab, setTab] as const;
}

// Barra de pestañas accesible: flechas, Home y End para moverse con teclado
function TabNav<T extends string>({ tabs, value, onChange, label, idPrefix }: { tabs: TabItem<T>[]; value: T; onChange: (key: T) => void; label: string; idPrefix: string }) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = tabs.findIndex((tab) => tab.key === value);
    let next = current;
    if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    onChange(tabs[next].key);
    document.getElementById(`${idPrefix}-tab-${tabs[next].key}`)?.focus();
  }
  return (
    <div className="admin-nav" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.key}
          id={`${idPrefix}-tab-${tab.key}`}
          type="button"
          role="tab"
          className={value === tab.key ? 'auth-tab active' : 'auth-tab'}
          aria-selected={value === tab.key}
          aria-current={value === tab.key ? 'page' : undefined}
          aria-controls={`${idPrefix}-panel-${tab.key}`}
          tabIndex={value === tab.key ? 0 : -1}
          onClick={() => onChange(tab.key)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

const adminTabs: TabItem<'manage' | 'users' | 'forecast' | 'activity'>[] = [
  { key: 'manage', label: 'Gestión' },
  { key: 'users', label: 'Usuarios' },
  { key: 'forecast', label: 'Pronóstico IA' },
  { key: 'activity', label: 'Actividad' },
];

function AdminArea({ session }: { session: Session }) {
  const [view, setView] = useTab('ADMIN', adminTabs);
  return (
    <>
      <TabNav tabs={adminTabs} value={view} onChange={setView} label="Secciones de administración" idPrefix="admin" />
      {/* Gestión queda montada (oculta) para no perder el formulario a medio completar; el resto se carga al entrar */}
      <div role="tabpanel" id="admin-panel-manage" aria-labelledby="admin-tab-manage" hidden={view !== 'manage'}>
        <ManagePanel session={session} />
      </div>
      {view === 'users' && <div role="tabpanel" id="admin-panel-users" aria-labelledby="admin-tab-users"><UsersPanel session={session} /></div>}
      {view === 'forecast' && <div role="tabpanel" id="admin-panel-forecast" aria-labelledby="admin-tab-forecast"><ForecastPanel session={session} /></div>}
      {view === 'activity' && <div role="tabpanel" id="admin-panel-activity" aria-labelledby="admin-tab-activity"><ActivityPanel session={session} /></div>}
    </>
  );
}

// Pestaña Gestión: artículos, stock y pedidos
function ManagePanel({ session }: { session: Session }) {
  return (
    <>
      <main className="dashboard">
        <div className="page-heading">
          <div>
            <p className="eyebrow">Panel de administración</p>
            <h1>Gestión</h1>
            <p className="page-subtitle">Cargá artículos, ajustá el stock y revisá los pedidos.</p>
          </div>
        </div>
        <CatalogAdmin session={session} />
      </main>
      <AdminOrders session={session} />
    </>
  );
}

// Pestaña Pronóstico IA
function ForecastPanel({ session }: { session: Session }) {
  return (
    <main className="dashboard">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Panel de administración</p>
          <h1>Pronóstico IA</h1>
          <p className="page-subtitle">Demanda estimada y sugerencia de reposición por artículo.</p>
        </div>
      </div>
      <DemandForecastAdmin session={session} />
    </main>
  );
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`brand ${compact ? 'brand-compact' : ''}`}>
      <span className="brand-mark">U</span>
      <span className="brand-copy">
        <strong>UCH-FyD</strong>
        {!compact && <small>Gestión comercial</small>}
      </span>
    </div>
  );
}

function TopBar({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  return (
    <header className="topbar">
      <Brand compact />
      <div className="topbar-user">
        <span className="role-pill">{user.role === 'ADMIN' ? 'Administración' : 'Cliente'}</span>
        <span className="user-name">{user.displayName}</span>
        <button className="button button-quiet button-small" onClick={onSignOut}>
          Cerrar sesión
        </button>
      </div>
    </header>
  );
}

function AuthScreen({ onSignIn, notice }: { onSignIn: (session: Session) => void; notice: string }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState(notice);
  const [messageType, setMessageType] = useState<'success' | 'error'>('success');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (notice) setMessage(notice);
  }, [notice]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      if (mode === 'register') {
        await identityApi.register({ displayName, email, password });
        setMode('login');
        setPassword('');
        setMessage('La cuenta quedó creada y está pendiente de activación.');
        setMessageType('success');
      } else {
        const nextSession = await identityApi.login({ email, password });
        onSignIn(nextSession);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo completar la solicitud.');
      setMessageType('error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-layout">
      <section className="auth-story">
        <div className="story-orbit orbit-one" />
        <div className="story-orbit orbit-two" />
        <Brand />
        <div className="story-copy">
          <p className="eyebrow">UCH · Mendoza</p>
          <h1>Todo el movimiento de tu negocio, en un solo lugar.</h1>
          <p className="story-description">
            Catálogo, stock y pedidos conectados para que cada operación tenga seguimiento.
          </p>
        </div>
        <div className="story-footer">
          <span className="status-dot" /> Plataforma de gestión · Acceso seguro
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-card">
          <div className="mobile-brand"><Brand compact /></div>
          <p className="eyebrow">{mode === 'login' ? 'Qué bueno verte' : 'Empezá por acá'}</p>
          <h2>{mode === 'login' ? 'Ingresar a tu cuenta' : 'Crear cuenta'}</h2>
          <p className="auth-subtitle">
            {mode === 'login'
              ? 'Usá tu correo y contraseña para continuar.'
              : 'Completá tus datos. Un administrador debe habilitar tu cuenta.'}
          </p>

          <div className="auth-tabs" role="tablist" aria-label="Acceso">
            <button
              className={mode === 'login' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => { setMode('login'); setMessage(''); }}
              role="tab"
              aria-selected={mode === 'login'}
              type="button"
            >
              Ingresar
            </button>
            <button
              className={mode === 'register' ? 'auth-tab active' : 'auth-tab'}
              onClick={() => { setMode('register'); setMessage(''); }}
              role="tab"
              aria-selected={mode === 'register'}
              type="button"
            >
              Registrarme
            </button>
          </div>

          <form className="auth-form" onSubmit={submit}>
            {mode === 'register' && (
              <label className="field">
                <span>Nombre y apellido</span>
                <input
                  autoComplete="name"
                  maxLength={100}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="Cómo te llamás"
                  required
                  value={displayName}
                />
              </label>
            )}
            <label className="field">
              <span>Correo electrónico</span>
              <input
                autoComplete="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="nombre@correo.com"
                required
                type="email"
                value={email}
              />
            </label>
            <label className="field">
              <span>Contraseña</span>
              <input
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                minLength={mode === 'register' ? 12 : undefined}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={mode === 'register' ? 'Mínimo 12 caracteres' : 'Tu contraseña'}
                required
                type="password"
                value={password}
              />
            </label>
            {message && <div className={`form-message ${messageType}`} role="status">{message}</div>}
            <button className="button button-primary submit-button" disabled={busy} type="submit">
              {busy ? 'Un momento…' : mode === 'login' ? 'Ingresar' : 'Crear mi cuenta'}
              {!busy && <span aria-hidden="true">↗</span>}
            </button>
          </form>
          <p className="privacy-note">Tus datos se usan únicamente para gestionar tu cuenta.</p>
        </div>
      </section>
    </main>
  );
}

// Pestaña Usuarios: activación de cuentas pendientes
function UsersPanel({ session }: { session: Session }) {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activating, setActivating] = useState<string | null>(null);
  const [success, setSuccess] = useState('');

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await identityApi.pendingUsers(session.accessToken);
      setUsers(result.users);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'No se pudieron cargar las cuentas.');
    } finally {
      setLoading(false);
    }
  }, [session.accessToken]);

  useEffect(() => { void loadUsers(); }, [loadUsers]);

  async function activate(user: User) {
    setActivating(user.id);
    setError('');
    setSuccess('');
    try {
      await identityApi.activate(user.id, session.accessToken);
      setSuccess(`La cuenta de ${user.displayName} ya está activa.`);
      await loadUsers();
    } catch (activationError) {
      setError(activationError instanceof Error ? activationError.message : 'No se pudo activar la cuenta.');
    } finally {
      setActivating(null);
    }
  }

  return (
    <main className="dashboard">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Panel de administración</p>
          <h1>Usuarios</h1>
          <p className="page-subtitle">Revisá y habilitá las cuentas que se registraron.</p>
        </div>
        <button className="button button-secondary" onClick={() => void loadUsers()} disabled={loading}>
          <span aria-hidden="true">⟳</span> Actualizar
        </button>
      </div>

      <section className="content-card">
        <div className="section-heading">
          <div>
            <h2>Cuentas pendientes</h2>
            <p>Solo las cuentas habilitadas pueden ingresar y realizar pedidos.</p>
          </div>
          <span className="count-badge">{loading ? '—' : users.length}</span>
        </div>
        {error && <div className="form-message error" role="alert">{error}</div>}
        {success && <div className="form-message success" role="status">{success}</div>}
        {loading ? (
          <div className="empty-state"><span className="loader" /> Cargando cuentas…</div>
        ) : users.length === 0 ? (
          <div className="empty-state">
            <span className="empty-icon">✓</span>
            <strong>Todo al día</strong>
            <span>No hay cuentas pendientes de activación.</span>
          </div>
        ) : (
          <div className="user-list">
            {users.map((user) => (
              <article className="user-row" key={user.id}>
                <div className="avatar">{user.displayName.trim().charAt(0).toUpperCase()}</div>
                <div className="user-details">
                  <strong>{user.displayName}</strong>
                  <span>{user.email}</span>
                </div>
                <span className="pending-pill">Pendiente</span>
                <button
                  className="button button-primary button-small"
                  disabled={activating === user.id}
                  onClick={() => void activate(user)}
                >
                  {activating === user.id ? 'Activando…' : 'Activar cuenta'}
                </button>
              </article>
            ))}
          </div>
        )}
      </section>
      <p className="dashboard-footnote">Los cambios de acceso quedan registrados por el servicio de Identidad.</p>
    </main>
  );
}

function DemandForecastAdmin({ session }: { session: Session }) {
  const [products, setProducts] = useState<DemandForecast[]>([]);
  const [generatedAt, setGeneratedAt] = useState('');
  const [syntheticDemoEnabled, setSyntheticDemoEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await analyticsApi.forecasts(session.accessToken);
      setProducts(result.products);
      setGeneratedAt(result.generatedAt);
      setSyntheticDemoEnabled(result.syntheticDemoEnabled);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'No se pudo generar el pronóstico.');
    } finally {
      setLoading(false);
    }
  }, [session.accessToken]);

  useEffect(() => { void load(); }, [load]);

  return (
    <section className="content-card forecast-card">
      <div className="section-heading">
        <div><h2>Pronóstico y reposición</h2><p>Demanda estimada para los próximos 7 días. La sugerencia no modifica el stock.</p></div>
        <button className="button button-secondary" onClick={() => void load()} disabled={loading}>{loading ? 'Calculando…' : 'Actualizar'}</button>
      </div>
      {generatedAt && <p className="forecast-meta">Calculado: {new Date(generatedAt).toLocaleString('es-AR')} · Random Forest con validación temporal.</p>}
      {syntheticDemoEnabled && <div className="form-message success forecast-demo-note" role="status">Modo demo sintético activo. Los resultados marcados como sintéticos no representan ventas reales.</div>}
      {error && <div className="form-message error" role="alert">{error}</div>}
      {loading ? <div className="empty-state"><span className="loader" /> Calculando pronósticos…</div> : products.length === 0 ?
        <div className="empty-state">No hay artículos activos para analizar.</div> :
        <div className="forecast-list">{products.map(product => <article className="forecast-row" key={product.productId}>
          <div className="forecast-product"><strong>{product.name}</strong><span>{product.code} · Stock actual: {product.availableUnits}</span></div>
          {product.status === 'insufficient_data' ?
            <div className="forecast-detail"><span className="pending-pill">Falta historial</span><small>{product.observedDays} días con ventas; se necesitan al menos 28.</small></div> :
            <div className="forecast-detail">{product.dataSource === 'synthetic' && <span className="pending-pill">Datos sintéticos de demo</span>}<strong>{product.forecastUnits} u. previstas</strong><span>{product.recommendedUnits === 0 ? 'Sin reposición sugerida' : `Reponer ${product.recommendedUnits} u.`}</span><small>{product.dataSource === 'synthetic' ? `${product.realObservedDays} días reales con ventas · Error en datos sintéticos: ${product.mae} u./día` : `Error medio en validación: ${product.mae} u./día`}</small></div>}
        </article>)}</div>}
      <p className="forecast-footnote">La recomendación cubre la demanda estimada de 7 días menos las existencias actuales. Revisala antes de realizar una compra.</p>
    </section>
  );
}

function CatalogAdmin({ session }: { session: Session }) {
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [unitPrice, setUnitPrice] = useState('');
  const [initialStock, setInitialStock] = useState('0');
  const [stockValues, setStockValues] = useState<Record<string, string>>({});

  const loadProducts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await catalogApi.list(session.accessToken);
      setProducts(result.products);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'No se pudo cargar el catálogo.');
    } finally {
      setLoading(false);
    }
  }, [session.accessToken]);

  useEffect(() => { void loadProducts(); }, [loadProducts]);

  async function createProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { product } = await catalogApi.create({ code, name, description, unitPrice }, session.accessToken);
      try {
        await inventoryApi.set(product.id, Number(initialStock), 'Stock inicial del artículo', session.accessToken);
        setNotice(`Artículo ${product.name} creado con ${initialStock} unidades.`);
      } catch (stockError) {
        setNotice(`El artículo se creó, pero quedó con stock 0. Podés cargarlo desde la lista. ${stockError instanceof Error ? stockError.message : ''}`);
      }
      setCode(''); setName(''); setDescription(''); setUnitPrice(''); setInitialStock('0');
      await loadProducts();
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : 'No se pudo crear el artículo.');
    } finally {
      setBusy(false);
    }
  }

  async function updateStock(product: Product) {
    const value = Number(stockValues[product.id] ?? product.availableUnits);
    setBusy(true); setError(''); setNotice('');
    try {
      await inventoryApi.set(product.id, value, 'Ajuste manual desde administración', session.accessToken);
      setNotice(`Stock de ${product.name} actualizado a ${value} unidades.`);
      await loadProducts();
    } catch (stockError) {
      setError(stockError instanceof Error ? stockError.message : 'No se pudo actualizar el stock.');
    } finally { setBusy(false); }
  }

  return (
    <section className="content-card catalog-admin">
      <div className="section-heading"><div><h2>Catálogo y stock</h2><p>Catálogo administra artículos; Comercio registra cada ajuste de existencias.</p></div>
        <button className="button button-secondary" onClick={() => void loadProducts()} disabled={loading}>Actualizar</button></div>
      <div className="catalog-content">
        {error && <div className="form-message error" role="alert">{error}</div>}
        {notice && <div className="form-message success" role="status">{notice}</div>}
        <form className="product-form" onSubmit={createProduct}>
          <h3>Nuevo artículo</h3>
          <div className="product-fields">
            <label className="field"><span>Código</span><input required maxLength={40} value={code} onChange={e => setCode(e.target.value)} placeholder="SKU-001" /></label>
            <label className="field"><span>Nombre</span><input required maxLength={150} value={name} onChange={e => setName(e.target.value)} placeholder="Nombre del artículo" /></label>
            <label className="field"><span>Precio unitario ($)</span><input required inputMode="decimal" pattern="[0-9]{1,10}(\.[0-9]{1,2})?" value={unitPrice} onChange={e => setUnitPrice(e.target.value)} placeholder="1250.00" /></label>
            <label className="field"><span>Stock inicial</span><input required type="number" min="0" max="1000000" step="1" value={initialStock} onChange={e => setInitialStock(e.target.value)} /></label>
          </div>
          <label className="field"><span>Descripción</span><input maxLength={1000} value={description} onChange={e => setDescription(e.target.value)} placeholder="Descripción breve (opcional)" /></label>
          <button className="button button-primary" disabled={busy}>{busy ? 'Guardando…' : 'Crear artículo'}</button>
        </form>
        <h3 className="list-title">Artículos registrados</h3>
        {loading ? <div className="empty-state"><span className="loader" /> Cargando catálogo…</div> : products.length === 0 ?
          <div className="empty-state">Todavía no hay artículos.</div> :
          <div className="product-list">{products.map(product => <article className="product-row" key={product.id}>
            <div className="product-info"><strong>{product.name}</strong><span>{product.code} · ${product.unitPrice}</span></div>
            <label className="stock-control"><span>Stock: {product.availableUnits}</span><input aria-label={`Nuevo stock de ${product.name}`} type="number" min="0" max="1000000" step="1" value={stockValues[product.id] ?? product.availableUnits} onChange={e => setStockValues(values => ({ ...values, [product.id]: e.target.value }))} /></label>
            <button className="button button-secondary button-small" disabled={busy} onClick={() => void updateStock(product)}>Guardar stock</button>
          </article>)}</div>}
      </div>
    </section>
  );
}

const customerTabs: TabItem<'new' | 'orders'>[] = [
  { key: 'new', label: 'Nuevo pedido' },
  { key: 'orders', label: 'Mis pedidos' },
];

function CustomerDashboard({ session }: { session: Session }) {
  const user = session.user;
  const [tab, setTab] = useTab('CUSTOMER', customerTabs);
  // Mensajes de "Mis pedidos" separados de los de "Nuevo pedido"
  const [historyError, setHistoryError] = useState('');
  const [historyNotice, setHistoryNotice] = useState('');
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [orders, setOrders] = useState<Order[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [clientSessionId] = useState(() => {
    const key = 'uch-fyd.client-session.v1';
    let value = sessionStorage.getItem(key);
    if (!value) { value = crypto.randomUUID(); sessionStorage.setItem(key, value); }
    return value;
  });
  const totalItems = Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);
  useEffect(() => {
    catalogApi.list().then(result => setProducts(result.products))
      .catch(loadError => setError(loadError instanceof Error ? loadError.message : 'No se pudo cargar el catálogo.'))
      .finally(() => setLoading(false));
  }, []);
  const loadOrders = useCallback(async () => {
    try { const result = await ordersApi.list(session.accessToken); setOrders(result.orders); }
    catch (loadError) { setHistoryError(loadError instanceof Error ? loadError.message : 'No se pudieron cargar tus pedidos.'); }
  }, [session.accessToken]);
  useEffect(() => { void loadOrders(); }, [loadOrders]);

  async function checkout() {
    setBusy(true); setError(''); setNotice('');
    const traceId = crypto.randomUUID().replaceAll('-', '');
    try {
      const result = await ordersApi.create(Object.entries(cart).map(([productId, quantity]) => ({ productId, quantity })), session.accessToken, idempotencyKey, clientSessionId, traceId);
      setNotice(`Pedido confirmado. Código ${result.order.id.slice(0, 8)} · Seguimiento ${result.traceId}`);
      setCart({}); setIdempotencyKey(crypto.randomUUID());
      const refreshed = await catalogApi.list(); setProducts(refreshed.products);
      await loadOrders();
    } catch (checkoutError) {
      setError(checkoutError instanceof Error ? checkoutError.message : 'No se pudo confirmar el pedido.');
    } finally { setBusy(false); }
  }

  async function cancelOrder(order: Order) {
    setBusy(true); setHistoryError(''); setHistoryNotice('');
    try {
      const result = await ordersApi.cancel(order.id, session.accessToken);
      setHistoryNotice(`Pedido ${order.id.slice(0, 8)} cancelado; el stock fue repuesto. Seguimiento ${result.traceId}`);
      const refreshed = await catalogApi.list(); setProducts(refreshed.products);
      await loadOrders();
    } catch (cancelError) { setHistoryError(cancelError instanceof Error ? cancelError.message : 'No se pudo cancelar el pedido.'); }
    finally { setBusy(false); }
  }
  return (
    <main className="dashboard customer-dashboard">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Tu espacio</p>
          <h1>Hola, {user.displayName.split(' ')[0]}.</h1>
          <p className="page-subtitle">Tu cuenta está activa y lista para usar.</p>
        </div>
        <span className="active-pill"><span className="status-dot" /> Cuenta activa</span>
      </div>
      <TabNav tabs={customerTabs} value={tab} onChange={setTab} label="Secciones del cliente" idPrefix="customer" />
      {/* Ambos paneles quedan montados (ocultos) para conservar el carrito al cambiar de pestaña */}
      <div role="tabpanel" id="customer-panel-new" aria-labelledby="customer-tab-new" hidden={tab !== 'new'}>
      <section className="content-card">
        <div className="section-heading"><div><h2>Catálogo</h2><p>Artículos disponibles para consultar.</p></div></div>
        {error && <div className="form-message error catalog-message" role="alert">{error}</div>}
        {loading ? <div className="empty-state"><span className="loader" /> Cargando artículos…</div> : products.length === 0 ? <div className="empty-state">No hay artículos publicados todavía.</div> :
          <div className="customer-products">{products.map(product => <article className="customer-product" key={product.id}><span className="product-code">{product.code}</span><h3>{product.name}</h3><p>{product.description || 'Artículo disponible en el catálogo.'}</p><div className="product-price">${product.unitPrice}</div><span className={product.availableUnits > 0 ? 'stock-available' : 'stock-empty'}>{product.availableUnits > 0 ? `${product.availableUnits} disponibles` : 'Sin stock'}</span><button className="button button-primary add-cart" disabled={product.availableUnits < 1 || busy} onClick={() => setCart(current => ({ ...current, [product.id]: Math.min(product.availableUnits, (current[product.id] ?? 0) + 1) }))}>{cart[product.id] ? `En carrito: ${cart[product.id]} · +1` : 'Agregar al pedido'}</button></article>)}</div>}
      </section>
      {error && <div className="form-message error order-message" role="alert">{error}</div>}
      {notice && <div className="form-message success order-message" role="status">{notice}</div>}
      {totalItems > 0 && <section className="content-card order-cart"><div className="section-heading"><div><h2>Tu pedido</h2><p>{totalItems} artículo(s) seleccionados</p></div><button className="button button-primary" disabled={busy} onClick={() => void checkout()}>{busy ? 'Procesando…' : 'Confirmar pedido'}</button></div><div className="cart-lines">{products.filter(product => cart[product.id]).map(product => <div className="cart-line" key={product.id}><span>{product.name}</span><div className="cart-quantity"><button aria-label={`Quitar uno de ${product.name}`} onClick={() => setCart(current => { const next = { ...current }; if (next[product.id] <= 1) delete next[product.id]; else next[product.id] -= 1; return next; })}>−</button><strong>{cart[product.id]}</strong><button aria-label={`Agregar uno de ${product.name}`} disabled={cart[product.id] >= product.availableUnits} onClick={() => setCart(current => ({ ...current, [product.id]: current[product.id] + 1 }))}>+</button></div><strong>${formatLineTotal(product.unitPrice, cart[product.id])}</strong></div>)}</div></section>}
      </div>
      <div role="tabpanel" id="customer-panel-orders" aria-labelledby="customer-tab-orders" hidden={tab !== 'orders'}>
        {historyNotice && <div className="form-message success order-message" role="status">{historyNotice}</div>}
        <OrderHistory orders={orders} busy={busy} onCancel={cancelOrder} title="Mis pedidos" error={historyError} />
      </div>
    </main>
  );
}

function AdminOrders({ session }: { session: Session }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setOrders((await ordersApi.list(session.accessToken)).orders); setError(''); }
    catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'No se pudieron cargar los pedidos.'); }
  }, [session.accessToken]);
  useEffect(() => { void load(); }, [load]);
  async function cancel(order: Order) {
    setBusy(true); setError('');
    try { await ordersApi.cancel(order.id, session.accessToken); await load(); }
    catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'No se pudo cancelar el pedido.'); }
    finally { setBusy(false); }
  }
  return <div className="dashboard admin-order-section"><OrderHistory orders={orders} busy={busy} onCancel={cancel} title="Todos los pedidos" error={error} onRefresh={() => void load()} />
    <p className="dashboard-footnote">La administración puede consultar y cancelar pedidos; la cancelación repone el inventario.</p></div>;
}

function OrderHistory({ orders, busy, onCancel, title, error, onRefresh }: { orders: Order[]; busy: boolean; onCancel: (order: Order) => void; title: string; error?: string; onRefresh?: () => void }) {
  return <section className="content-card order-history"><div className="section-heading"><div><h2>{title}</h2><p>Confirmaciones y cancelaciones registradas.</p></div>{onRefresh && <button className="button button-secondary" onClick={onRefresh}>Actualizar</button>}</div>
    {error && <div className="form-message error order-message">{error}</div>}
    {orders.length === 0 ? <div className="empty-state">Todavía no hay pedidos.</div> : <div className="order-list">{orders.map(order => <article className="order-card" key={order.id}><div className="order-topline"><strong>Pedido {order.id.slice(0, 8)}</strong><span className={order.status === 'CONFIRMED' ? 'active-pill' : 'pending-pill'}>{order.status === 'CONFIRMED' ? 'Confirmado' : 'Cancelado'}</span></div><div className="order-items">{order.items.map(item => <span key={item.productId}>{item.quantity} × {item.name}</span>)}</div><div className="order-bottomline"><time>{new Date(order.createdAt).toLocaleString('es-AR')}</time><strong>${order.totalAmount} {order.currency}</strong>{order.status === 'CONFIRMED' && <button className="button button-quiet button-small" disabled={busy} onClick={() => onCancel(order)}>Cancelar pedido</button>}</div></article>)}</div>}
  </section>;
}
