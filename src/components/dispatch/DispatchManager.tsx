import { deliveryLabels, fulfillmentLabels } from '../common/fulfillmentLabels';
import type { ExternalRequest } from '../../types/dispatch';
import {PendingDeliveryReviews} from './PendingDeliveryReviews';
import {OrderEntrancePhoto} from '../customer/OrderEntrancePhoto';
import {HistoricalOperations} from './HistoricalOperations';
import { DriverAccounts, SettleDriver } from "./DriverAccounts";
import React, { useCallback, useState } from "react";
import { dispatchClient, pickupText } from "../../lib/dispatchClient";
import { api } from "../../lib/api";
import { formatCOP, formatDateBogota, formatTimeBogota } from "../../lib/formatters";
import { useDispatchQuery, useDispatchAction } from "./useDispatchQuery";
import {
  control,
  primary,
  field,
  Status,
  Feedback,
  SimulationBanner,
} from "./DispatchUi";
type CargoDispatch = {
  id: string;
  status: string;
  fulfillmentStatus: string;
  pickedUpAt?: number;
  cashDue: number;
  cashCollected: number;
  external?: Pick<ExternalRequest, 'providerId' | 'simulation' | 'providerStage' | 'status' | 'cancellationPending' | 'cashCollectionReference' | 'cargoWebhookReceivedAt'> & {bankReceipt?: {netCOP:number}};
};

function cargoClosingLabel({ external }: CargoDispatch) {
  if (!external || external.simulation || external.providerId !== 'rappi-cargo') return;
  if (external.providerStage === 'PENDING_REVIEW') return deliveryLabels.PENDIENTE_REVISION;
  if (external.providerStage === 'DELIVERED') return 'Entregado por Cargo';
}

export function cargoDeliveryEvidence(form: FormData, cashDue: number) {
  return {
    collectedCOP: cashDue > 0 ? Number(form.get('collectedCOP')) : 0,
    collectionReference: cashDue > 0 ? String(form.get('collectionReference') ?? '').trim() : '',
  };
}

export function CargoReconciliation({ dispatch, busy, action }: {
  dispatch: CargoDispatch;
  busy: boolean;
  action: (id: string, name: string, body?: unknown) => unknown;
}) {
  const external = dispatch.external;
  if (!external || external.simulation || external.providerId !== 'rappi-cargo') return null;
  const labels = {
    PICKED_UP: 'Recogida reportada por Cargo',
    PENDING_REVIEW: deliveryLabels.PENDIENTE_REVISION,
    DELIVERED: 'Entrega reportada por Cargo',
    FAILED: 'Incidencia reportada por Cargo',
    RETURNED: 'Retorno reportado por Cargo',
  };
  const stage = external.providerStage;
  const received = external.cargoWebhookReceivedAt;
  const canRecordPickup = stage !== 'PENDING_REVIEW' && !dispatch.pickedUpAt && !external.cancellationPending &&
    !['DELIVERED', 'CANCELLED'].includes(dispatch.status) && stage !== 'FAILED' && stage !== 'RETURNED' &&
    ['LISTO_PARA_DESPACHO', 'REPARTIDOR_ASIGNADO'].includes(dispatch.fulfillmentStatus) &&
    (external.status === 'ACCEPTED' || external.status === 'ASSIGNED' || stage === 'PICKED_UP' || stage === 'DELIVERED');
  return <section aria-label="Conciliación de Rappi Cargo" className="space-y-3 rounded-xl border p-3">
    <p className="text-sm font-semibold">{stage ? labels[stage] : 'Seguimiento de Rappi Cargo'}</p>
    <p className="text-sm text-slate-600">
      {typeof received === 'number' && received > 0 && Number.isFinite(new Date(received).getTime())
        ? <>Primer aviso directo de Rappi verificado · <time dateTime={new Date(received).toISOString()}>{formatDateBogota(received)} · {formatTimeBogota(received)} (Bogotá)</time></>
        : 'Sin aviso directo de Rappi verificado'}
    </p>
    {cargoClosingLabel(dispatch) && dispatch.cashDue > dispatch.cashCollected &&
      <p className="text-sm">Recaudo por verificar · {formatCOP(dispatch.cashDue)}</p>}
    {canRecordPickup && <>
      {stage === 'PICKED_UP' && <div>
        <p className="mb-1 text-sm">Si estás entregando el paquete al repartidor en este momento, registra la recogida con la hora actual.</p>
        <button className={control} disabled={busy} type="button" onClick={() => void action(dispatch.id, 'cargo/pickup', { witnessedNow: true })}>
          Confirmar recogida física ahora
        </button>
      </div>}
      <details><summary className="cursor-pointer py-2 text-sm font-bold">Registrar una recogida anterior con soporte</summary>
        <form className="grid gap-2 sm:grid-cols-2" onSubmit={event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const pickedUpAt = String(form.get('pickedUpAt')) + '-05:00';
          void action(dispatch.id, 'cargo/pickup', { pickupEvidence: {
            pickedUpAt: new Date(pickedUpAt).toISOString(), sourceReference: String(form.get('sourceReference')).trim(),
          } });
        }}>
          <label className="text-sm">Fecha y hora de recogida en Bogotá<input className={field} type="datetime-local" name="pickedUpAt" step="1" required /></label>
          <label className="text-sm">Referencia del soporte de recogida<input className={field} name="sourceReference" autoComplete="off" minLength={8} maxLength={160}
            pattern="[A-Za-z0-9_.:\x2f\x2d]{8,160}" title="Entre 8 y 160 caracteres. Usa letras, números, punto, guion, guion bajo, barra o dos puntos." required /></label>
          <button className={control} disabled={busy} type="submit">Guardar la hora de recogida verificada</button>
        </form>
      </details>
    </>}
    {stage === 'DELIVERED' && dispatch.status === 'PICKED_UP' &&
      <form className="grid gap-2 sm:grid-cols-3" onSubmit={event => {
        event.preventDefault();
        const evidence = cargoDeliveryEvidence(new FormData(event.currentTarget), dispatch.cashDue);
        event.currentTarget.reset();
        void action(dispatch.id, 'cargo/delivery', evidence);
      }}>
        <p className="text-sm text-slate-600 sm:col-span-3">{dispatch.cashDue > 0
          ? 'La entrega en efectivo no requiere código.'
          : 'Si hay código de entrega, Rappi lo valida con el cliente.'}</p>
        {dispatch.cashDue > 0 && <>
          <label className="text-sm">Efectivo verificado en COP<input className={field} name="collectedCOP" type="number" inputMode="numeric" min="1" step="1" required /></label>
          <label className="text-sm">Comprobante de recaudo<input className={field} name="collectionReference" pattern=".*\S.*" maxLength={100} required /></label>
        </>}
        <button className={control} disabled={busy} type="submit">Confirmar entrega</button>
      </form>}
    {stage === 'RETURNED' && dispatch.status !== 'CANCELLED' &&
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void action(dispatch.id, 'cargo/return', { reference: String(form.get('reference') || '') });
      }}>
        <label className="text-sm">Constancia de retorno físico a la sede<input className={field} name="reference" maxLength={100} required /></label>
        <button className={control} disabled={busy} type="submit">Confirmar retorno sin recaudo</button>
      </form>}
    {stage !== 'PENDING_REVIEW' && dispatch.status === 'DELIVERED' && dispatch.cashCollected > 0 && (external.bankReceipt
      ? <p className="text-sm">Liquidación bancaria registrada por {formatCOP(external.bankReceipt.netCOP)}</p>
      : <form className="grid gap-2 sm:grid-cols-3" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void action(dispatch.id, 'cargo/settlement', {
          reference: String(form.get('reference') || ''),
          netCOP: Number(form.get('netCOP')),
          deductionsCOP: Number(form.get('deductionsCOP')),
        });
      }}>
        <label className="text-sm">Referencia de la línea de liquidación<input className={field} name="reference" maxLength={100} required /></label>
        <label className="text-sm">Neto recibido en COP<input className={field} name="netCOP" type="number" inputMode="numeric" min="1" step="1" required /></label>
        <label className="text-sm">Deducciones en COP<input className={field} name="deductionsCOP" type="number" inputMode="numeric" min="0" step="1" required /></label>
        <button className={control} disabled={busy} type="submit">Registrar liquidación bancaria</button>
      </form>)}
  </section>;
}

export function DispatchManager({
  authenticated,
  onAuthenticate,
  storeFilter,
  initialOrderRef,
  onViewOrderTracking,
}: {
  authenticated: boolean;
  storeFilter?:string[];
  initialOrderRef?: string;
  onViewOrderTracking?: (orderId: string) => void;
  onAuthenticate: () => void;
}) {
  const load = useCallback(() => dispatchClient.admin(), []),
    q = useDispatchQuery(load, authenticated),
    a = useDispatchAction(q.refresh);
  const [transfers, setTransfers] = useState<Record<string, string>>({}),
    [config, setConfig] = useState<Record<string, number>>({});
  const [orderRef, setOrderRef] = useState(initialOrderRef?.toLowerCase());
  const matchesOrder = ({ id, code }: { id: string; code?: string }) =>
    !orderRef || [id, code].some(value => value?.toLowerCase() === orderRef);
  const data = q.data,
    visibleOrders=q.data?.orders.filter(o=>(!storeFilter||storeFilter.includes(o.storeId)) && matchesOrder(o))||[],
    seconds = (n: number | null) =>
      n === null ? "Sin datos" : `${Math.round(n)} s`;
  if (!authenticated)
    return (
      <section className="p-6 bg-white rounded-2xl border">
        <h2 className="text-xl font-black">Despachos y asignación</h2>
        <p className="my-3">
          Inicia una sesión administrativa para supervisar la operación.
        </p>
        <button className={primary} onClick={onAuthenticate}>
          Ingresar a administración
        </button>
      </section>
    );
  const action = (id: string, name: string, body?: unknown) =>
    a.run(
      () => dispatchClient.admin("/" + id + "/" + name, "POST", body),
      "Operación registrada",
    );
  return (
    <div className="space-y-5">
      {data?.simulation && <SimulationBanner />}
      <div className="flex flex-wrap justify-between gap-3">
        <div>
          <h2 className="font-black text-2xl">Despachos y asignación</h2>
          <p className="text-sm text-slate-500">
            Una compra, todas sus entregas. Actualización cada 3 segundos.
          </p>
        </div>
        <a className={control} href="/conductor" target="_blank" rel="noopener">
          Abrir BOLT Conductor
        </a>
      </div>
      {orderRef && <button type="button" className={control} onClick={() => setOrderRef(undefined)}>Ver todos los despachos de la sede</button>}
      <Feedback error={a.error || q.error} notice={a.notice} />
      {q.loading && <p role="status">Consultando operación…</p>}
      {data && (
        <>
          <PendingDeliveryReviews orders={(data.pendingDeliveryReviews||[]).filter(o=>!storeFilter||storeFilter.includes(o.storeId))} onChanged={q.refresh}/>
          <HistoricalOperations orders={data.historicalOrders.filter(o=>!storeFilter||storeFilter.includes(o.storeId))} onChanged={q.refresh} onViewOrderTracking={onViewOrderTracking}/>
          <div className="grid sm:grid-cols-4 gap-3">
            {[
              [
                "Asignación promedio (global)",
                seconds(data.metrics.averageAssignmentSeconds),
              ],
              [
                "Espera en bodega (global)",
                seconds(data.metrics.averageWarehouseWaitSeconds),
              ],
              ["Búsquedas sin capacidad", data.metrics.failedSearches],
              [
                "Ofertas vencidas / rechazadas",
                `${data.metrics.expiredOffers} / ${data.metrics.rejectedOffers}`,
              ],
            ].map(([label, value]) => (
              <div key={label} className="bg-white border rounded-2xl p-4">
                <p className="text-xs text-slate-500">{label}</p>
                <p className="text-xl font-black">{value}</p>
              </div>
            ))}
          </div>
          {visibleOrders.length === 0 && (
            <p className="p-5 bg-white rounded-xl">
              No hay compras registradas en el motor de despachos.
            </p>
          )}
          {[...visibleOrders].reverse().map((order) => (
            <article
              key={order.id}
              className="bg-white border rounded-2xl overflow-hidden"
            >
              <header className="p-5 bg-slate-50 flex flex-wrap justify-between gap-2">
                <div>
                  <h3 className="font-black text-xl">{order.code}</h3>
                  <p className="text-sm">
                    {order.warehouse?.name || order.storeId} · {(order.dispatches.length === 1 && cargoClosingLabel(order.dispatches[0])) || fulfillmentLabels[order.status]}
                  </p>
                </div>
                {onViewOrderTracking
                  ? <button type="button" className={control} onClick={() => onViewOrderTracking(order.id)}>Ver seguimiento</button>
                  : <a href={"/pedido/" + order.id} className={control} target="_blank" rel="noopener">Ver seguimiento</a>}
              </header>
              <div className="px-4"><OrderEntrancePhoto orderId={order.id} audience="admin"/></div>
              <div className="grid lg:grid-cols-2 gap-4 p-4">
                {order.dispatches.map((d) => (
                  <section
                    key={d.id}
                    className="rounded-xl border p-4 space-y-3"
                  >
                    <div className="flex flex-wrap justify-between gap-2">
                      <h4 className="font-black">{d.code}</h4>
                      <Status value={cargoClosingLabel(d) ?? d.status} />
                    </div>
                    {!cargoClosingLabel(d) && <p className="text-sm">
                      Preparación: {fulfillmentLabels[d.fulfillmentStatus]}
                    </p>}
                    <ul className="text-sm">
                      {d.items.map((i, n) => (
                        <li key={n}>
                          {i.quantity} × {i.name} · {i.presentation}
                        </li>
                      ))}
                    </ul>
                    <p className="text-sm">
                      {d.weightGrams
                        ? `${d.weightGrams / 1000} kg con embalaje`
                        : "Peso pendiente"}{" "}
                      ·{" "}
                      {d.providerId === "OWN"
                        ? "Flota propia"
                        : d.external?.providerName ||
                          "Proveedor pendiente"}{" "}
                      ·{" "}
                      {data.drivers.find((x) => x.driverId === d.driverId)
                        ?.name ||
                        d.external?.driver?.name ||
                        "Repartidor pendiente"}
                    </p>
                    {!cargoClosingLabel(d) && <>
                    <p className="text-sm">{pickupText(d.estimate)}</p>
                    <p className="text-sm">
                      Recaudo asignado: {formatCOP(d.cashDue)} · recibido:{" "}
                      {formatCOP(d.cashCollected)}
                    </p>
                    {d.reason && (
                      <p className="bg-amber-50 text-amber-900 p-2 rounded-lg text-sm">
                        Incidencia: {d.reason}
                      </p>
                    )}
                    {d.external && (
                      <p className="text-sm">
                        Servicio externo: <Status value={d.external.status} />
                      </p>
                    )}
                    {d.offers.map((o) => (
                      <p key={o.id} className="text-xs">
                        Oferta a{" "}
                        {data.drivers.find((x) => x.driverId === o.driverId)
                          ?.name || o.driverId}
                        : <Status value={o.status === "ACCEPTED" ? "OFFER_ACCEPTED" : o.status} /> · vence{" "}
                        {new Date(o.expiresAt).toLocaleTimeString("es-CO", {
                          timeZone: "America/Bogota",
                        })}
                      </p>
                    ))}
                    <div className="flex flex-wrap gap-2">
                      {d.fulfillmentStatus === "CONFIRMADO" && (
                        <button
                          className={control}
                          disabled={a.busy}
                          onClick={() =>
                            void a.run(() =>
                              api.updateOrderStatus(
                                order.id,
                                "EN_ALISTAMIENTO",
                                d.shipmentId,
                              ),
                            )
                          }
                        >
                          Iniciar preparación
                        </button>
                      )}
                      {d.fulfillmentStatus === "EN_ALISTAMIENTO" && (
                        <button
                          className={primary}
                          disabled={a.busy}
                          onClick={() =>
                            void a.run(
                              () =>
                                api.updateOrderStatus(
                                  order.id,
                                  "LISTO_PARA_DESPACHO",
                                  d.shipmentId,
                                ),
                              "Entrega lista para buscar repartidor",
                            )
                          }
                        >
                          Marcar preparado para recoger
                        </button>
                      )}
                      {d.fulfillmentStatus === "LISTO_PARA_DESPACHO" &&
                        ["PENDING", "SEARCHING"].includes(d.status) && (
                          <button
                            className={primary}
                            disabled={a.busy}
                            onClick={() => void action(d.id, "search")}
                          >
                            Buscar repartidor
                          </button>
                        )}
                      {["SEARCH_EXHAUSTED", "INCIDENT"].includes(d.status) &&
                        !d.driverId &&
                        !d.external && (
                          <button
                            className={control}
                            disabled={a.busy}
                            onClick={() => void action(d.id, "restart-search")}
                          >
                            Reintentar búsqueda
                          </button>
                        )}
                      {["ASSIGNED","INCIDENT"].includes(d.status) && !d.pickedUpAt && d.driverId && (
                        <button
                          className={control}
                          disabled={a.busy || !!d.releaseRequested}
                          onClick={() => void action(d.id, "release")}
                        >
                          {d.releaseRequested
                            ? "Liberación pendiente"
                            : "Solicitar liberación"}
                        </button>
                      )}
                      {d.external &&
                        (["UNKNOWN", "REQUESTING", "ACCEPTED"].includes(d.external.status) ||
                          (!d.external.simulation && d.external.status === "ASSIGNED" && d.status !== "DELIVERED")) && (
                          <>
                            <button
                              className={control}
                              disabled={a.busy}
                              onClick={() => void action(d.id, "reconcile")}
                            >
                              Consultar servicio externo
                            </button>
                            {!d.pickedUpAt && !d.external.providerStage && (
                            <button
                              className={control}
                              disabled={a.busy}
                              onClick={() =>
                                void action(d.id, "cancel-external")
                              }
                            >
                              Cancelar servicio externo
                            </button>
                            )}
                          </>
                        )}
                    </div>
                    </>}
                    <CargoReconciliation dispatch={d} busy={a.busy} action={action} />
                    {!cargoClosingLabel(d) && ["PICKED_UP","INCIDENT"].includes(d.status) && !!d.pickedUpAt && d.driverId && (
                      <div className="flex flex-wrap gap-2">
                        <label className="text-sm flex-1">
                          Transferencia de custodia autorizada
                          <select
                            className={field}
                            value={transfers[d.id] || ""}
                            onChange={(e) =>
                              setTransfers({
                                ...transfers,
                                [d.id]: e.target.value,
                              })
                            }
                          >
                            <option value="">
                              Seleccionar conductor disponible
                            </option>
                            {data.drivers
                              .filter(
                                (x) =>
                                  x.status === "AVAILABLE" &&
                                  x.driverId !== d.driverId,
                              )
                              .map((x) => (
                                <option key={x.driverId} value={x.driverId}>
                                  {x.name}
                                </option>
                              ))}
                          </select>
                        </label>
                        <button
                          className={control}
                          disabled={a.busy || !transfers[d.id]}
                          onClick={() =>
                            void action(d.id, "transfer", {
                              toDriverId: transfers[d.id],
                            })
                          }
                        >
                          Solicitar transferencia
                        </button>
                      </div>
                    )}
                  </section>
                ))}
              </div>
            </article>
          ))}
          <section className="bg-white rounded-2xl border p-5 space-y-3">
            <h3 className="text-lg font-black">
              Disponibilidad de flota propia
            </h3>
            {data.drivers.map((d) => (
              <div
                key={d.driverId}
                className="border-t py-3 flex flex-wrap justify-between gap-3"
              >
                <div>
                  <strong>{d.name}</strong> <Status value={d.status} />
                  <p className="text-sm">
                    {d.storeIds.join(", ")} ·{" "}
                    {d.vehicle
                      ? `${d.vehicle.maxLoadGrams / 1000} kg`
                      : "Capacidad pendiente"}
                  </p>
                  <p className="text-xs text-slate-500">
                    {d.location
                      ? `Ubicación de hace ${Math.floor(d.location.ageSeconds)} s${d.location.stale ? " · vencida" : ""}`
                      : "Sin ubicación"}
                    {d.heartbeatStale ? " · presencia vencida" : ""}
                  </p>
                  <p className="text-sm">
                    Efectivo pendiente: {formatCOP(d.cashHeldCOP)}
                  </p>
                  <SettleDriver
                    id={d.driverId}
                    busy={a.busy}
                    submit={(amountCOP, receiptId) =>
                      void a.run(
                        () =>
                          dispatchClient.admin(
                            "/drivers/" + d.driverId + "/settlement",
                            "POST",
                            { amountCOP, receiptId },
                          ),
                        "Recibo registrado",
                      )
                    }
                  />
                </div>
                <button
                  className={control}
                  disabled={a.busy}
                  onClick={() =>
                    void a.run(() =>
                      dispatchClient.admin("/drivers/" + d.driverId, "PATCH", {
                        enabled: !d.enabled,
                        storeIds: d.storeIds,
                      }),
                    )
                  }
                >
                  {d.enabled ? "Deshabilitar cuenta" : "Habilitar cuenta"}
                </button>
              </div>
            ))}
          </section>
          <DriverAccounts
            registered={data.drivers.map((d) => d.driverId)}
            refresh={q.refresh}
          />
          <details className="bg-white rounded-2xl border p-5">
            <summary className="cursor-pointer font-bold">
              Parámetros de asignación
            </summary>
            <form
              className="grid md:grid-cols-3 gap-3 mt-4"
              onSubmit={(e) => {
                e.preventDefault();
                void a.run(
                  () =>
                    dispatchClient.admin("/config", "PUT", {
                      ...data.config,
                      ...config,
                    }),
                  "Parámetros guardados",
                );
              }}
            >
              {Object.entries(data.config).map(([key, value]) => (
                <label key={key} className="text-sm">
                  {(
                    {
                      offerSeconds: "Vigencia de oferta (s)",
                      searchSeconds: "Búsqueda máxima (s)",
                      locationMaxAgeSeconds: "Vigencia de ubicación (s)",
                      heartbeatMaxAgeSeconds: "Vigencia de presencia (s)",
                      routeMaxAgeSeconds: "Vigencia de ETA (s)",
                      routeTieSeconds: "Empate de ETA (s)",
                      providerTimeoutSeconds: "Espera del proveedor (s)",
                      locationAccuracyMeters: "Precisión máxima GPS (m)",
                      driverSessionHours: "Sesión de conductor (h)",
                      pinAttempts: "Intentos de PIN",
                    } as Record<string, string>
                  )[key] || key}
                  <input
                    type="number"
                    className={field}
                    value={config[key] ?? value}
                    onChange={(e) =>
                      setConfig({ ...config, [key]: Number(e.target.value) })
                    }
                  />
                </label>
              ))}
              <button className={primary} disabled={a.busy}>
                Guardar parámetros
              </button>
            </form>
            <p className="text-sm mt-3">
              Los vehículos, dimensiones, modalidades y tarifas se administran
              en Flota & Repartidores.
            </p>
          </details>
          <p className="text-sm text-slate-500">
            Rappi e inDrive: desactivados. Pendientes convenio, acceso
            autorizado y homologación.
          </p>
          <details className="bg-white rounded-2xl border p-4">
            <summary className="font-bold cursor-pointer">
              Auditoría reciente
            </summary>
            <ul className="text-xs space-y-2 mt-3">
              {data.events
                .slice(-20)
                .reverse()
                .map((e) => (
                  <li key={e.id}>
                    {new Date(e.at).toLocaleString("es-CO")} · {e.type} ·{" "}
                    {e.dispatchId || "Configuración"}
                  </li>
                ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
