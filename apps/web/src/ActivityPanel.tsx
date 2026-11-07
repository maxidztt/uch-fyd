import { Fragment, useCallback, useEffect, useState } from 'react';
import { adminOrdersApi, type ActivityEvent, type ActivityOrder, type Session } from './api';

type Tone = 'ok' | 'warn' | 'bad' | 'wait';

const emailLabels = { PENDING: 'Pendiente', SENT: 'Enviado', FAILED: 'Falló' } as const;
const chainLabels = { PENDING: 'Pendiente', ANCHORED: 'Anclado', FAILED: 'Falló' } as const;
const tones = { PENDING: 'warn', SENT: 'ok', ANCHORED: 'ok', FAILED: 'bad' } as const;

const SEPOLIA_CHAIN_ID = 11155111;

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString('es-AR') : '—';
}

// Indicador compacto: texto + símbolo además del color
function StatusChip({ label, text, tone }: { label: string; text: string; tone: Tone }) {
  const symbol = tone === 'ok' ? '✓' : tone === 'bad' ? '✕' : '…';
  return <span className={`status-chip chip-${tone}`}><span aria-hidden="true">{symbol}</span><span className="chip-label">{label}:</span> {text}</span>;
}

function emailChip(event?: ActivityEvent) {
  const status = event?.email.status;
  return status ? { text: emailLabels[status], tone: tones[status] as Tone } : { text: 'En proceso', tone: 'wait' as Tone };
}

function chainChip(event?: ActivityEvent) {
  const status = event?.blockchain.status;
  return status ? { text: chainLabels[status], tone: tones[status] as Tone } : { text: 'En proceso', tone: 'wait' as Tone };
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch { setCopied(false); }
  }
  return <button type="button" className="button button-quiet button-small" onClick={() => void copy()} aria-label={`Copiar ${label}`}>{copied ? 'Copiado' : 'Copiar'}</button>;
}

function EventDetail({ event }: { event: ActivityEvent }) {
  const { email, blockchain } = event;
  const emailInfo = emailChip(event);
  const chainInfo = chainChip(event);
  const hash = blockchain.transactionHash;
  return (
    <li className="timeline-item">
      <strong>{event.type === 'ORDER_CONFIRMED' ? 'Evento: pedido confirmado' : 'Evento: pedido cancelado'}</strong>
      <div className="timeline-row">
        <StatusChip label="Correo" {...emailInfo} />
        {email.attempts ? <small>{email.attempts} intento{email.attempts === 1 ? '' : 's'}</small> : null}
        {email.sentAt && <small>Enviado: {formatDate(email.sentAt)}</small>}
      </div>
      {email.status === 'FAILED' && email.lastError && <p className="timeline-error">Error de correo: {email.lastError}</p>}
      <div className="timeline-row">
        <StatusChip label="Blockchain" {...chainInfo} />
        {blockchain.anchoredAt && <small>Anclado: {formatDate(blockchain.anchoredAt)}</small>}
      </div>
      {hash && (
        <div className="timeline-row">
          <code className="hash">{hash}</code>
          <CopyButton value={hash} label="hash de la transacción" />
          {blockchain.chainId === SEPOLIA_CHAIN_ID && (
            <a className="tx-link" href={`https://sepolia.etherscan.io/tx/${hash}`} target="_blank" rel="noopener noreferrer">Ver en Etherscan (Sepolia)</a>
          )}
          {blockchain.chainId !== null && blockchain.chainId !== SEPOLIA_CHAIN_ID && <small>Cadena {blockchain.chainId}</small>}
        </div>
      )}
    </li>
  );
}

function OrderDetail({ order }: { order: ActivityOrder }) {
  return (
    <div className="activity-detail">
      <ol className="timeline">
        <li className="timeline-item"><strong>Pedido creado</strong><small>{formatDate(order.createdAt)}</small></li>
        {order.status === 'CANCELLED' && <li className="timeline-item"><strong>Pedido cancelado</strong><small>{formatDate(order.cancelledAt)}</small></li>}
        {order.events.map(event => <EventDetail key={event.eventId} event={event} />)}
      </ol>
      <div className="activity-meta">
        <h3>Artículos</h3>
        <ul className="activity-items">
          {order.items.map((item, index) => <li key={index}><span>{item.quantity} × {item.name}</span><span>${item.lineTotal} {order.currency}</span></li>)}
        </ul>
        {order.traceId && (
          <p className="timeline-row">Seguimiento: <code className="hash">{order.traceId}</code><CopyButton value={order.traceId} label="código de seguimiento" /></p>
        )}
      </div>
    </div>
  );
}

export default function ActivityPanel({ session }: { session: Session }) {
  const [orders, setOrders] = useState<ActivityOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setOrders((await adminOrdersApi.activity(session.accessToken, 100)).orders);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'No se pudo cargar la actividad.');
    } finally {
      setLoading(false);
    }
  }, [session.accessToken]);

  useEffect(() => { void load(); }, [load]);

  return (
    <main className="dashboard">
      <div className="page-heading">
        <div>
          <p className="eyebrow">Panel de administración</p>
          <h1>Actividad</h1>
          <p className="page-subtitle">Historial de pedidos con el seguimiento de correos y anclaje en blockchain.</p>
        </div>
        <button className="button button-secondary" onClick={() => void load()} disabled={loading}>
          <span aria-hidden="true">⟳</span> Actualizar
        </button>
      </div>
      <section className="content-card">
        <div className="section-heading">
          <div><h2>Pedidos recientes</h2><p>Tocá un pedido para ver su línea de tiempo.</p></div>
          <span className="count-badge">{loading ? '—' : orders.length}</span>
        </div>
        {error && (
          <div className="form-message error activity-error" role="alert">
            {error} <button className="button button-quiet button-small" onClick={() => void load()} disabled={loading}>Reintentar</button>
          </div>
        )}
        {loading ? (
          <div className="empty-state" role="status"><span className="loader" /> Cargando actividad…</div>
        ) : orders.length === 0 && !error ? (
          <div className="empty-state"><span className="empty-icon">✓</span><strong>Todavía no hay pedidos</strong></div>
        ) : orders.length > 0 && (
          <div className="activity-scroll">
            <table className="activity-table">
              <thead>
                <tr><th scope="col">Fecha</th><th scope="col">Cliente</th><th scope="col">Total</th><th scope="col">Estado</th><th scope="col">Seguimiento</th></tr>
              </thead>
              <tbody>
                {orders.map(order => {
                  const last = order.events[order.events.length - 1];
                  const open = openId === order.id;
                  const email = emailChip(last);
                  const chain = chainChip(last);
                  return (
                    <Fragment key={order.id}>
                      <tr className={open ? 'activity-row is-open' : 'activity-row'}>
                        <td data-label="Fecha">
                          <button type="button" className="row-toggle" aria-expanded={open} aria-controls={`detail-${order.id}`} onClick={() => setOpenId(open ? null : order.id)}>
                            <span aria-hidden="true">{open ? '▾' : '▸'}</span> {formatDate(order.createdAt)}
                          </button>
                        </td>
                        <td data-label="Cliente"><strong>{order.customerName}</strong><br /><small>{order.customerEmail}</small></td>
                        <td data-label="Total">${order.totalAmount} {order.currency}</td>
                        <td data-label="Estado"><span className={order.status === 'CONFIRMED' ? 'active-pill' : 'pending-pill'}>{order.status === 'CONFIRMED' ? 'Confirmado' : 'Cancelado'}</span></td>
                        <td data-label="Seguimiento"><div className="chip-group"><StatusChip label="Correo" {...email} /><StatusChip label="Blockchain" {...chain} /></div></td>
                      </tr>
                      {open && <tr className="activity-detail-row" id={`detail-${order.id}`}><td colSpan={5}><OrderDetail order={order} /></td></tr>}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}
