import {ProductImage} from '../common/ProductImage';
import React from 'react';
import {PresentationSelector} from './PresentationSelector';
import {usePresentation} from './PresentationContext';
import {hasSalePrice} from '../../lib/presentationSelection';
import {validOffer} from '../../lib/catalogPurchase';
import {DELIVERY_DATA_UNAVAILABLE,REVIEW_MESSAGE} from '../../lib/checkoutReadiness';
import { Heart, ShoppingCart, LoaderCircle, Minus, Plus, Scale, Bookmark, ShieldCheck, Trash2 } from 'lucide-react';
import { Product } from '../../types';
import { formatCOP } from '../../lib/formatters';

interface ProductCardProps {
  product: Product;
  quantityInCart: number;
  onAddToCart: (product: Product) => void;
  onUpdateQuantity: (product: Product, newQuantity: number) => void;
  isFavorite: boolean;
  onToggleFavorite: (product: Product) => void;
  onOpenDetails: (product: Product) => void;
  selectedStoreId: string;
  isCompared?: boolean;
  onToggleCompare?: (product: Product) => void;
  isInWishlist?: boolean;
  onOpenSaveToWishlist?: (product: Product) => void;
}

export const ProductCard: React.FC<ProductCardProps> = ({
  product,
  onAddToCart,
  onUpdateQuantity,
  isFavorite,
  onToggleFavorite,
  onOpenDetails,
  selectedStoreId,
  isCompared = false,
  onToggleCompare,
  isInWishlist = false,
  onOpenSaveToWishlist,
}) => {
  const presentation = usePresentation(product);
  const {selected, availability, selectorRef, selectedId, select, focusSelector} = presentation;
  const quantityInCart = presentation.quantity;
  const hasUnits = quantityInCart > 0;
  const displayProduct = selected || product;
  const add = (event:React.MouseEvent<HTMLButtonElement>) => {
    if(event.detail>1) return; // The second click of a double click is the same purchase gesture.
    if(!selected) {focusSelector();return;}
    if(availability.canAdd && !presentation.busy) void presentation.add(onAddToCart);
  };
  const blocked = presentation.busy || (!!selected && !availability.canAdd);
  const offer = validOffer(selected);
  const stepButtonClass = 'flex min-h-11 items-center justify-center rounded-xl text-red-700 transition hover:bg-red-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-600 disabled:opacity-40';
  const addLabel = !selected ? `Agregar ${product.name}: elige una presentación`
    : hasUnits ? `Agregar una unidad de ${selected.presentation}` : `Agregar ${product.name}, ${selected.presentation}`;

  return (
    <article aria-label={product.name} className="bg-white rounded-3xl p-3 shadow-xs border border-slate-100 flex flex-col h-full min-w-0 relative group hover:shadow-md transition">
      {/* Top badges & Actions (Compare & Heart) */}
      <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between z-10 pointer-events-none">
        <div className="flex flex-col gap-1 items-start">
          {product.requiresPrescription && (
            <span className="bg-blue-600 text-white font-extrabold text-[10px] px-2 py-0.5 rounded-md shadow-xs flex items-center gap-1">
              <ShieldCheck className="w-2.5 h-2.5" />
              Rx Vet
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 pointer-events-auto">
          {onToggleCompare && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCompare(product);
              }}
              className={`w-7 h-7 rounded-full backdrop-blur-xs shadow-xs flex items-center justify-center transition-all cursor-pointer ${
                isCompared
                  ? 'bg-amber-400 text-slate-900 ring-2 ring-amber-500 scale-105'
                  : 'bg-white/90 text-slate-400 hover:text-slate-800'
              }`}
              aria-pressed={isCompared}
              title={isCompared ? 'Quitar del comparador' : 'Comparar producto (hasta 3)'}
            >
              <Scale className="w-3.5 h-3.5" />
            </button>
          )}

          {onOpenSaveToWishlist && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenSaveToWishlist(product);
              }}
              className={`w-7 h-7 sm:w-8 sm:h-8 rounded-full backdrop-blur-xs shadow-xs flex items-center justify-center hover:scale-110 active:scale-95 transition cursor-pointer ${
                isInWishlist
                  ? 'bg-amber-500 text-white shadow-xs ring-1 ring-amber-600/30'
                  : 'bg-white/90 text-slate-400 hover:text-amber-600'
              }`}
              title={isInWishlist ? 'En tu lista de deseos (organizar)' : 'Guardar en Lista de Deseos'}
            >
              <Bookmark className={`w-3.5 h-3.5 ${isInWishlist ? 'fill-white' : ''}`} />
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(product);
            }}
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/90 backdrop-blur-xs shadow-xs flex items-center justify-center hover:scale-110 active:scale-95 transition cursor-pointer"
            title={isFavorite ? 'Quitar de favoritos' : 'Agregar a favoritos'}
          >
            <Heart
              className={`w-4 h-4 transition ${
                isFavorite ? 'fill-red-600 text-red-600' : 'text-slate-400 hover:text-red-500'
              }`}
            />
          </button>
        </div>
      </div>

      <button type="button" onClick={()=>onOpenDetails(product)} className="w-full aspect-square shrink-0 rounded-2xl overflow-hidden bg-slate-50" aria-label={`Ver ${product.name}`}>
        <ProductImage src={displayProduct.image} alt={`${product.name}${selected ? ` · ${selected.presentation}` : ''}`} className="w-full h-full object-contain group-hover:scale-105 transition duration-300" loading="lazy" />
      </button>
      <div className="flex flex-col flex-1 min-w-0 pt-3">
        <p className="min-h-4 text-[11px] text-slate-500 font-medium truncate">{product.brand ? `Por ${product.brand}` : ''}</p>
        <button type="button" onClick={()=>onOpenDetails(product)} className="text-left mt-1"><h3 className="text-xs sm:text-sm font-bold text-slate-800 line-clamp-2 min-h-8 sm:min-h-10 leading-4 sm:leading-5">{product.name}</h3></button>
        <div className="mt-2 min-h-8" aria-live="polite" aria-atomic="true">
          {offer?.percent && <span className="block text-[11px] font-extrabold text-red-600">{offer.percent}% de descuento</span>}
          <div className="flex items-baseline gap-1.5 flex-wrap">
            <span className={`${selected && hasSalePrice(selected) ? 'text-lg sm:text-xl' : 'text-sm'} font-black text-slate-900 tracking-tight`}>{!selected ? 'Selecciona una presentación' : hasSalePrice(selected) ? formatCOP(selected.price) : 'Precio por confirmar'}</span>
            {offer && <span className="text-xs text-slate-400 line-through">{formatCOP(offer.originalPrice)}</span>}
          </div>
        </div>
        <PresentationSelector product={product} selectedId={selectedId} onSelect={select} selectorRef={selectorRef} storeId={presentation.storeId} disabled={presentation.busy} />
        {availability.message !== REVIEW_MESSAGE && availability.message !== DELIVERY_DATA_UNAVAILABLE && (
          <p className={`mt-2 text-[11px] font-semibold ${availability.canAdd ? 'text-emerald-700' : 'text-slate-600'}`}>{availability.message}</p>
        )}
        {availability.available !== undefined && availability.canAdd && availability.available<=2 && <p className="text-[10px] text-amber-700">¡Últimas {availability.available} unidades!</p>}
        {availability.message.includes('Reintenta') && <button type="button" onClick={presentation.retry} className="text-xs underline py-2 text-left">Reintentar entrega</button>}
        <div className="mt-auto pt-2">
          {presentation.feedback?.error && (
            <p role="status" className="mb-2 text-[11px] font-semibold leading-4 text-red-700">{presentation.feedback.text}</p>
          )}
          <div role={hasUnits ? 'group' : undefined} aria-label={hasUnits ? `Cantidad de ${selected?.presentation}` : undefined}
            className={hasUnits ? 'grid min-h-11 grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-stretch rounded-xl bg-red-50 outline-1 -outline-offset-1 outline-red-200' : undefined}>
            {hasUnits && <button type="button" onClick={() => selected && onUpdateQuantity(selected, quantityInCart - 1)} disabled={presentation.busy}
              aria-label={quantityInCart === 1 ? `Quitar ${selected?.presentation} del carrito` : `Quitar una unidad de ${selected?.presentation}`} className={stepButtonClass}>
              {quantityInCart === 1 ? <Trash2 aria-hidden="true" className="size-4" /> : <Minus aria-hidden="true" className="size-4" />}
            </button>}
            {hasUnits && <span role="status" aria-atomic="true" className="self-center text-center text-[11px] leading-tight font-extrabold tabular-nums text-slate-900">
              {quantityInCart}<span className="sr-only min-[375px]:not-sr-only"> {quantityInCart === 1 ? 'unidad' : 'unidades'}</span>
            </span>}
            <button type="button" onClick={add} disabled={blocked} aria-busy={presentation.adding} aria-label={addLabel}
              className={hasUnits ? stepButtonClass : 'w-full min-h-11 px-2 py-2 rounded-xl bg-red-600 hover:bg-red-700 active:scale-[0.98] text-white text-sm font-extrabold flex items-center justify-center gap-2 transition disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-red-600 focus-visible:ring-offset-2'}>
              {hasUnits ? <Plus aria-hidden="true" className="size-4" /> : <>
                {presentation.adding ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <ShoppingCart aria-hidden="true" className="size-4" />}
                {presentation.adding ? 'Agregando…' : 'Agregar'}
              </>}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
};
