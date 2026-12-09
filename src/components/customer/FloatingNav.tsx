import { House, Package, Search, Tag, UserRound } from 'lucide-react';
import { customerNavigationUrl } from '../../lib/backendRequest';
import { formatCOP } from '../../lib/formatters';

export type CustomerNavTab = 'turbo' | 'favoritos' | 'deseos' | 'ofertas' | 'categorias';
export type CustomerDestination = 'inicio' | 'buscar' | 'pedidos' | 'ofertas' | 'cuenta';

const destinations = [
  { id: 'inicio', label: 'Inicio', Icon: House },
  { id: 'buscar', label: 'Buscar', Icon: Search },
  { id: 'pedidos', label: 'Pedidos', Icon: Package },
  { id: 'ofertas', label: 'Ofertas', Icon: Tag },
  { id: 'cuenta', label: 'Mi cuenta', Icon: UserRound },
] as const;

interface FloatingNavProps {
  destination: CustomerDestination;
  onNavigate: (destination: CustomerDestination) => void;
  activeOrdersCount: number;
  cartLineCount: number;
  cartTotal: number;
  cartTotalPending?: boolean;
  onOpenCart: () => void;
}

export function FloatingNav({
  destination, onNavigate, activeOrdersCount, cartLineCount, cartTotal, cartTotalPending, onOpenCart,
}: FloatingNavProps) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 pl-safe pr-safe pb-safe">
      <div className="mx-auto flex max-w-lg flex-col gap-2">
        {cartLineCount > 0 && (
          <button type="button" aria-haspopup="dialog" onClick={onOpenCart}
            className="pointer-events-auto flex min-h-11 items-center justify-between gap-2 rounded-2xl bg-red-700 px-4 py-3 text-white shadow-xl hover:bg-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700">
            <span className="flex items-center gap-2.5">
              <span className="grid min-w-6 place-items-center rounded-full bg-white px-1 text-xs font-black leading-6 text-red-700">
                {cartLineCount}
                <span className="sr-only"> {cartLineCount === 1 ? 'presentación' : 'presentaciones'}</span>
              </span>
              <span className="text-sm font-extrabold">Ver carrito</span>
            </span>
            <span className="text-sm font-black">{cartTotalPending ? 'Por confirmar' : formatCOP(cartTotal)}
              <span className="ml-2 text-yellow-300" aria-hidden="true">→</span>
            </span>
          </button>
        )}
        <nav id="tour-bottom-nav" aria-label="Navegación de BOLT Cliente"
          className="pointer-events-auto grid grid-cols-5 items-stretch gap-1 rounded-3xl border border-slate-200 bg-white p-1.5 shadow-xl">
          {destinations.map(({ id, label, Icon }) => {
            const current = destination === id ? 'page' : undefined;
            const className = `flex min-h-12 min-w-0 touch-manipulation flex-col items-center justify-center gap-1 rounded-2xl px-0.5 py-1.5 text-center text-[0.6875rem] leading-tight focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-red-700 sm:text-xs ${
                destination === id ? 'bg-red-50 font-extrabold text-red-800' : 'font-semibold text-slate-600 hover:bg-slate-50'
              }`;
            const content = <>
              <span className="relative">
                <Icon size={19} aria-hidden="true" strokeWidth={destination === id ? 2.5 : 2} />
                {id === 'pedidos' && activeOrdersCount > 0 && (
                  <span aria-hidden="true" className="absolute -top-1 -right-2 grid min-w-3.5 place-items-center rounded-full bg-amber-300 px-0.5 text-[0.5625rem] font-black leading-[0.875rem] text-red-950">
                    {activeOrdersCount}
                  </span>
                )}
              </span>
              <span>{label}</span>
            </>;
            if (id === 'pedidos') {
              return <a key={id} href={customerNavigationUrl('/pedidos')} aria-current={current}
                aria-label={activeOrdersCount > 0 ? `Pedidos, ${activeOrdersCount} ${activeOrdersCount === 1 ? 'activo' : 'activos'}` : undefined}
                className={className} onClick={event => {
                  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                  event.preventDefault();
                  onNavigate(id);
                }}>{content}</a>;
            }
            return <button key={id} type="button" aria-current={current} className={className} onClick={() => onNavigate(id)}>{content}</button>;
          })}
        </nav>
      </div>
    </div>
  );
}
