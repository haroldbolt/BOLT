import {ProductImage} from '../common/ProductImage';
import {PresentationSelector} from './PresentationSelector';
import {presentationChip, productDescription} from '../../lib/presentationDisplay';
import {usePresentation} from './PresentationContext';
import {singleUnitOnly, hasSalePrice, pendingCommercialTransport} from '../../lib/presentationSelection';
import {validOffer} from '../../lib/catalogPurchase';
import {catalogPhotoGallery, MAX_PRODUCT_GALLERY_PHOTOS} from '../../lib/productImages';
import React, {useState} from 'react';
import { X, Heart, Plus, Minus, ShieldCheck, Scale, Bookmark } from 'lucide-react';
import { Product } from '../../types';
import { formatCOP } from '../../lib/formatters';

interface ProductDetailModalProps {
  product: Product | null;
  onClose: () => void;
  onAddToCart: (product: Product, quantity: number) => void;
  onBuyNow: (product: Product, quantity: number) => void;
  onConfirmAddress: () => void;
  catalogReady: boolean;
  isFavorite: boolean;
  onToggleFavorite: (p: Product) => void;
  isCompared?: boolean;
  onToggleCompare?: (p: Product) => void;
  isInWishlist?: boolean;
  onOpenSaveToWishlist?: (p: Product) => void;
}

function ProductDetailGallery({ product, primaryImage, discount }: {
  product: Pick<Product, 'name' | 'image' | 'gallery'>;
  primaryImage: string;
  discount?: number;
}) {
  const [chosenPhoto, setChosenPhoto] = useState<string>();
  const primary = primaryImage?.trim() ?? '';
  const gallery = catalogPhotoGallery(product).slice(0, MAX_PRODUCT_GALLERY_PHOTOS);
  const photos = catalogPhotoGallery({ image: primary, gallery });
  const currentPhoto = chosenPhoto && photos.includes(chosenPhoto) ? chosenPhoto : primary;
  // An explicitly missing variant photo remains a placeholder until the customer chooses another view.
  const showThumbnails = photos.length > 1 || (photos.length === 1 && photos[0] !== primary);

  return (
    <div className="min-w-0">
      <div className="relative flex aspect-4/3 w-full items-center justify-center overflow-hidden bg-slate-50 min-[669px]:aspect-square">
        <ProductImage src={currentPhoto} alt={product.name} className="h-full w-full object-contain" />
        {discount !== undefined && (
          <span className="absolute bottom-3 left-4 rounded-md bg-yellow-400 px-2.5 py-1 text-xs font-black text-red-950 shadow-xs">
            -{discount}% DESCUENTO
          </span>
        )}
      </div>
      {showThumbnails && (
        <div role="group" aria-label="Fotos del producto" className="flex flex-wrap justify-center gap-1.5 px-2 py-2.5">
          {photos.map((src, index) => (
            <button
              key={src}
              type="button"
              aria-label={`Ver foto ${index + 1} de ${photos.length}`}
              aria-pressed={src === currentPhoto}
              onClick={() => setChosenPhoto(src)}
              className="size-11 shrink-0 overflow-hidden rounded-lg border-2 border-slate-200 bg-slate-50 p-0.5 hover:border-red-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 aria-pressed:border-red-600"
            >
              <ProductImage src={src} alt="" className="h-full w-full object-contain" loading="lazy" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export const ProductDetailModal: React.FC<ProductDetailModalProps> = props => props.product ? <ProductDetailContent key={props.product.id} {...props} product={props.product} /> : null;
const ProductDetailContent: React.FC<ProductDetailModalProps & {product:Product}> = ({
  product,
  onClose,
  onAddToCart,
  onBuyNow,
  onConfirmAddress,
  catalogReady,
  isFavorite,
  onToggleFavorite,
  isCompared = false,
  onToggleCompare,
  isInWishlist = false,
  onOpenSaveToWishlist,
}) => {


  const [draft, setDraft] = useState<{productId: string; quantity: number}>();
  const presentation = usePresentation(product, {draft});
  const {selected: selectedProduct, availability, selectorRef, selectedId, select, focusSelector} = presentation;
  const quantity = presentation.desiredQuantity ?? 1;
  const displayImage = selectedProduct ? selectedProduct.image : product.image;
  const selectedChip = selectedProduct ? presentationChip(product, selectedId) : undefined;
  const displayPresentation = selectedChip
    ? [selectedChip.label, selectedChip.detail].filter(Boolean).join(' · ')
    : 'Selecciona una presentación';
  const displaySku = selectedProduct?.sku || 'No disponible';
  const blocked = !catalogReady || presentation.busy ||
    (!!selectedProduct && (!hasSalePrice(selectedProduct) || pendingCommercialTransport(selectedProduct)));
  const offer = validOffer(selectedProduct);
  const changeQuantity = (next: number) => {
    if (selectedProduct) setDraft({productId: selectedProduct.id, quantity: next});
  };
  const addToCart = () => {
    if (!selectedProduct) return focusSelector();
    if (!presentation.hasDestination) return onConfirmAddress();
    void presentation.add(sale => onAddToCart(sale, quantity));
  };
  const buyNow = () => {
    if (!selectedProduct) return focusSelector();
    onBuyNow(selectedProduct, quantity);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in">
      <div role="dialog" aria-modal="true" aria-labelledby="product-detail-heading" className="relative flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl min-[669px]:max-w-2xl">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 bg-white p-4">
          <div className="flex items-center gap-2">
            <button
              onClick={() => onToggleFavorite(product)}
              className="w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center transition cursor-pointer"
              title={isFavorite ? 'Quitar de favoritos' : 'Agregar a favoritos'}
            >
              <Heart
                className={`w-5 h-5 ${
                  isFavorite ? 'fill-red-600 text-red-600' : 'text-slate-500'
                }`}
              />
            </button>

            {onOpenSaveToWishlist && (
              <button
                type="button"
                onClick={() => onOpenSaveToWishlist(product)}
                className={`h-9 px-3 rounded-full flex items-center gap-1.5 text-xs font-bold transition cursor-pointer ${
                  isInWishlist
                    ? 'bg-amber-500 text-white shadow-xs'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                }`}
                title={isInWishlist ? 'En tu lista de deseos (organizar)' : 'Guardar en Lista de Deseos'}
              >
                <Bookmark className={`w-4 h-4 ${isInWishlist ? 'fill-white' : ''}`} />
                <span>{isInWishlist ? 'En listas' : 'Guardar en lista'}</span>
              </button>
            )}

            {onToggleCompare && (
              <button
                type="button"
                onClick={() => onToggleCompare(product)}
                className={`h-9 px-3 rounded-full flex items-center gap-1.5 text-xs font-bold transition cursor-pointer ${
                  isCompared
                    ? 'bg-amber-400 text-slate-900 shadow-xs'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                }`}
                title={isCompared ? 'Quitar del comparador' : 'Comparar con otros productos (hasta 3)'}
              >
                <Scale className="w-4 h-4" />
                <span>{isCompared ? 'En comparador' : 'Comparar'}</span>
              </button>
            )}
          </div>

          <span className="text-xs font-bold text-slate-500 uppercase tracking-wider truncate max-w-[140px]">
            {product.brand}
          </span>

          <button
            aria-label="Cerrar ficha del producto" onClick={onClose}
            className="w-9 h-9 rounded-full bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Contenedor responsivo: imagen y detalles lado a lado en modo desplegado */}
        <div className="min-h-0 overflow-y-auto min-[669px]:grid min-[669px]:grid-cols-2">
          <ProductDetailGallery
            key={JSON.stringify([product.id, selectedId, displayImage])}
            product={product}
            primaryImage={displayImage}
            discount={offer?.percent}
          />

          {/* Content details */}
          <div className="p-5 space-y-4 flex flex-col justify-between">
          <div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900">
                {!selectedProduct ? 'Selecciona una presentación' : hasSalePrice(selectedProduct) ? formatCOP(selectedProduct.price) : 'Precio por confirmar'}
              </span>
              {offer && (
                <span className="text-sm text-slate-400 line-through font-semibold">
                  {formatCOP(offer.originalPrice)}
                </span>
              )}
            </div>
            <h2 id="product-detail-heading" className="text-lg font-black text-slate-900 mt-1 leading-snug">
              {product.name}
            </h2>
            <div className="flex items-center gap-3 text-xs text-slate-500 mt-1.5 font-medium flex-wrap">
              <span>Presentación: <strong className="text-slate-700">{displayPresentation}</strong></span>
              <span>•</span>
              <span>SKU: <code className="bg-slate-100 px-1 py-0.5 rounded text-slate-700">{displaySku}</code></span>
            </div>

            <PresentationSelector product={product} selectedId={selectedId} onSelect={id => {setDraft(undefined); select(id);}} selectorRef={selectorRef} storeId={presentation.storeId} disabled={presentation.busy} />
          </div>

          {/* Recomendaciones de uso veterinario */}
          {product.requiresPrescription && (
            <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-2xl flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
              <div className="text-xs text-blue-900">
                <p className="font-black">Medicamento de Uso Veterinario</p>
                <p className="mt-0.5 text-blue-700 leading-relaxed">
                  Compra directa sin adjuntar archivos ni recetas. Sigue las indicaciones, dosificación y advertencias de tu médico veterinario tratante para este tratamiento.
                </p>
              </div>
            </div>
          )}

          {/* Technical and Veterinary Specifications */}
          <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 space-y-2 text-xs">
            <h4 className="font-black text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              Ficha Técnica & Trazabilidad
            </h4>

            {product.icaRegistration && (
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-500">Registro ICA:</span>
                <span className="font-bold text-slate-800">{product.icaRegistration}</span>
              </div>
            )}
            {product.activeIngredient && (
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-500">Principio Activo:</span>
                <span className="font-bold text-slate-800">{product.activeIngredient}</span>
              </div>
            )}
            {product.concentration && (
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-500">Concentración:</span>
                <span className="font-bold text-slate-800">{product.concentration}</span>
              </div>
            )}
            {product.pharmaceuticalForm && (
              <div className="flex justify-between py-1 border-b border-slate-200/60">
                <span className="text-slate-500">Forma Farmacéutica:</span>
                <span className="font-bold text-slate-800">{product.pharmaceuticalForm}</span>
              </div>
            )}
            <div className="flex justify-between py-1">
              <span className="text-slate-500">Almacenamiento:</span>
              <span className="font-bold text-slate-800">
                {product.storageCondition === 'CADENA_FRIO_2_8' ? 'Cadena de frío (2°C - 8°C)' : 'Lugar fresco y seco (<30°C)'}
              </span>
            </div>
          </div>

          {/* Description */}
          <div>
            <h4 className="font-bold text-slate-900 text-xs mb-1">Descripción</h4>
            <p className="text-xs text-slate-600 leading-relaxed">{productDescription(product)}</p>
          </div>

          </div>
        </div>

        <div className="shrink-0 space-y-2 border-t border-slate-200 bg-white px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p role="status" className="text-xs font-semibold text-slate-600">{availability.message}</p>
              {availability.message.includes('Reintenta') && <button type="button" onClick={presentation.retry} className="py-2 text-xs font-bold underline">Reintentar entrega</button>}
            </div>
            {selectedProduct && <div role="group" aria-label="Cantidad" className="flex shrink-0 items-center gap-2 rounded-xl bg-slate-50">
              <button type="button" disabled={presentation.busy || quantity <= 1} aria-label="Quitar una unidad" onClick={() => changeQuantity(quantity - 1)}
                className="flex size-11 items-center justify-center rounded-xl text-red-700 hover:bg-red-50 disabled:opacity-40">
                <Minus className="size-4" />
              </button>
              <span className="text-sm font-black tabular-nums">{quantity}</span>
              <button type="button" disabled={presentation.busy || singleUnitOnly(selectedProduct) || quantity >= Number.MAX_SAFE_INTEGER} aria-label="Agregar una unidad" onClick={() => changeQuantity(quantity + 1)}
                className="flex size-11 items-center justify-center rounded-xl text-red-700 hover:bg-red-50 disabled:opacity-40">
                <Plus className="size-4" />
              </button>
            </div>}
          </div>
          <p role="status" aria-atomic="true" className={`empty:hidden text-xs font-semibold ${presentation.feedback?.error ? 'text-red-700' : 'text-emerald-700'}`}>{presentation.feedback?.text}</p>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={addToCart} disabled={blocked || (!!selectedProduct && presentation.hasDestination && !availability.canAdd)}
              className="min-h-11 rounded-xl border border-red-600 px-2 py-2 text-sm font-extrabold text-red-700 hover:bg-red-50 disabled:border-slate-200 disabled:text-slate-500">
              {presentation.adding ? 'Agregando…' : 'Agregar al carrito'}
            </button>
            <button type="button" onClick={buyNow} disabled={blocked}
              className="min-h-11 rounded-xl bg-red-600 px-2 py-2 text-sm font-extrabold text-white hover:bg-red-700 disabled:bg-slate-300">
              Comprar ahora
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
