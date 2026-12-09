import { useEffect, useRef } from 'react';
import { History, Package } from 'lucide-react';
import type { Order } from '../../types';
import { DEMO_ORDERS_PREVIEW_ID, DEMO_ORDERS_PREVIEW_PATH } from '../../lib/demoOrdersPreview';
import { OrderTracking } from './OrderTracking';

interface CustomerOrdersPageProps {
  activeOrders: Order[];
  activeOrderId?: string;
  onSelectOrder: (orderId: string) => void;
  loading: boolean;
  error?: string;
  demoAvailable: boolean;
  demoPreview: boolean;
  loadingDemo: boolean;
  onRetry: () => void;
  onOpenHistory: () => void;
  onContinueShopping: () => void;
}

export function CustomerOrdersPage({
  activeOrders, activeOrderId, onSelectOrder, loading, error, demoAvailable, demoPreview, loadingDemo,
  onRetry, onOpenHistory, onContinueShopping,
}: CustomerOrdersPageProps) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  return (
    <main className="mx-auto max-w-6xl space-y-4 px-4 pt-safe sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-red-100 py-3">
        <h1 ref={title} tabIndex={-1} className="text-2xl font-black tracking-tight text-slate-950">Pedidos</h1>
        {demoPreview ? (
          <a href="/pedidos" className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-bold text-red-800 underline">
            Ver mis pedidos
          </a>
        ) : <button type="button" aria-haspopup="dialog" onClick={onOpenHistory}
          className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-red-100 bg-white px-3 text-sm font-bold text-red-800 focus-visible:outline-2 focus-visible:outline-red-700">
          <History size={16} aria-hidden="true" /> Ver historial
        </button>}
      </header>

      {demoAvailable && !demoPreview && <a href={DEMO_ORDERS_PREVIEW_PATH}
        className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-red-50 px-3 text-sm font-bold text-red-800 focus-visible:outline-2 focus-visible:outline-red-700">
        <Package size={16} aria-hidden="true" /> Ver pedido de prueba
      </a>}

      {!demoPreview && !loadingDemo && activeOrders.length > 1 && (
        <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
          Pedido en seguimiento
          <select value={activeOrderId} onChange={event => onSelectOrder(event.target.value)}
            className="min-h-11 max-w-full rounded-xl border border-slate-300 bg-white px-3">
            {activeOrders.map(order => (
              <option key={order.id} value={order.id}>{order.purchaseCode || order.orderNumber}</option>
            ))}
          </select>
        </label>
      )}

      {demoPreview ? (
        <OrderTracking orderId={DEMO_ORDERS_PREVIEW_ID} demoOrder embedded onBack={onContinueShopping} />
      ) : loadingDemo ? (
        <p role="status">Preparando el pedido de prueba…</p>
      ) : activeOrderId ? (
        <OrderTracking orderId={activeOrderId} guestOnly embedded onBack={onContinueShopping} />
      ) : (
        <section className="mx-auto max-w-lg rounded-3xl border border-slate-200 bg-white p-6 text-center">
          <Package size={28} className="mx-auto mb-3 text-red-700" aria-hidden="true" />
          {loading ? <p role="status">Consultando tus pedidos…</p>
            : error ? <>
              <p role="alert">{error}</p>
              <button type="button" onClick={onRetry} className="mt-2 min-h-11 font-bold text-red-800 underline">Reintentar</button>
            </> : <>
              <h2 className="text-lg font-extrabold">No tienes pedidos activos</h2>
              <button type="button" onClick={onContinueShopping}
                className="mt-4 min-h-11 rounded-xl bg-red-700 px-4 text-sm font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700">
                Ir a la tienda
              </button>
            </>}
        </section>
      )}
    </main>
  );
}
