import React, { useEffect, useState, useRef } from 'react';
import { X, ArrowRight, Zap, CheckCircle2, Bike, Package, AlertCircle, MapPin } from 'lucide-react';
import { PushNotification, pushService, notificationLifetime } from '../../lib/notifications';

interface PushNotificationBannerProps {
  orderId?: string;
  onNavigateToOrder: (orderId: string) => void;
  notice?: {title:string;message:string;actionLabel:string;onAction:()=>void;onDismiss:()=>void};
}

export const PushNotificationBanner: React.FC<PushNotificationBannerProps> = ({
  onNavigateToOrder, notice, orderId,
}) => {
  const [latest, setActiveNotification] = useState<PushNotification | null>(()=>pushService.getActiveNotification());
  const activeNotification = orderId && latest?.orderId !== orderId ? null : latest;

  const timerRef=useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastShown = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const refresh = () => {
      const current = pushService.getActiveNotification();
      const id = current?.id ?? null;
      if (id === lastShown.current) return;
      lastShown.current = id;
      setActiveNotification(current);
      if (timerRef.current) clearTimeout(timerRef.current);
      if (current) {
        timerRef.current = setTimeout(() => setActiveNotification(null),
          Math.max(0, notificationLifetime - (Date.now() - current.timestamp)));
      }
    };
    refresh();
    const unsubscribe = pushService.subscribe(refresh);
    return () => {
      unsubscribe();
      lastShown.current = undefined;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!activeNotification && !notice) return null;

  const getIcon = () => {
    if(notice) return <AlertCircle className="w-5 h-5 text-amber-400" />;
    switch (activeNotification!.type) {
      case 'ON_THE_WAY':
        return <Zap className="w-5 h-5 text-yellow-400 fill-yellow-400" />;
      case 'DELIVERED':
        return <CheckCircle2 className="w-5 h-5 text-emerald-400" />;
      case 'PICKED_UP':
        return <Bike className="w-5 h-5 text-yellow-400" />;
      case 'PREPARING':
      case 'READY':
        return <Package className="w-5 h-5 text-blue-400" />;
      case 'THREE_MINUTES':
      case 'ONE_MINUTE':
      case 'ARRIVED':
        return <MapPin className="w-5 h-5 text-yellow-400" />;
      default:
        return <Zap className="w-5 h-5 text-yellow-400" />;
    }
  };

  // The customer is already following this order. Keep the update visible
  // without covering the map controls or sending them back to the same page.
  if (orderId && activeNotification?.compact && !notice) {
    return <div role="status" className="pointer-events-none fixed inset-x-3 bottom-[max(1rem,var(--safe-bottom))] z-50 flex justify-center">
      <div className="flex max-w-sm items-center gap-3 rounded-2xl bg-slate-950 py-1 pr-1 pl-4 text-white shadow-lg">
        {getIcon()}
        <div className="min-w-0 break-words text-sm">
          <p className="font-bold">{activeNotification.title}</p>
          <p className="text-xs text-slate-200">{activeNotification.message}</p>
        </div>
        <button type="button" className="pointer-events-auto grid size-11 shrink-0 place-items-center rounded-full"
          aria-label="Descartar notificación" onClick={() => setActiveNotification(null)}><X size={17} /></button>
      </div>
    </div>;
  }

  return (
    <div role={notice ? 'alert' : 'status'} aria-live="polite" aria-atomic="true" className="fixed top-4 left-4 right-4 z-50 flex justify-center pointer-events-none animate-in slide-in-from-top-4 duration-300">
      <div className="pointer-events-auto max-w-md w-full bg-slate-900/95 backdrop-blur-md text-white rounded-3xl p-4 shadow-2xl border border-slate-700/80 flex flex-col gap-2.5">
        {/* App Title & Time */}
        <div className="flex items-center justify-between text-xs text-slate-400 border-b border-slate-800 pb-2">
          <div className="flex items-center gap-2">
            <img
              src="/assets/aistudio/Bolt_Pets_logo_original__1__ce47c0d5.jpg"
              alt="Bolt Pets"
              className="w-4 h-4 rounded-md object-cover"
            />
            <span className="font-bold text-slate-200">Bolt Pets • Notificación en vivo</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-400 font-medium">Ahora</span>
            <button
              onClick={() => notice ? notice.onDismiss() : setActiveNotification(null)}
              className="w-5 h-5 rounded-full hover:bg-slate-800 flex items-center justify-center text-slate-400 hover:text-white transition"
              title="Descartar notificación" aria-label="Descartar notificación"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Content body */}
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center shrink-0 mt-0.5">
            {getIcon()}
          </div>
          <div className="flex-1 min-w-0">
            <h4 className="text-sm font-black text-white leading-tight">
              {notice?.title || activeNotification?.title}
            </h4>
            <p className="text-xs text-slate-300 mt-1 leading-relaxed">
              {notice?.message || activeNotification?.message}
            </p>
          </div>
        </div>

        <button
          onClick={() => {
            setActiveNotification(null);
            if (notice) notice.onAction();
            else if (activeNotification) onNavigateToOrder(activeNotification.orderId);
          }}
          className="w-full bg-red-600 hover:bg-red-700 active:scale-98 text-white text-xs font-black py-2.5 px-4 rounded-xl flex items-center justify-center gap-1.5 shadow-md shadow-red-600/30 transition mt-1"
        >
          <span>{notice?.actionLabel || 'Ver pedido'}</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
