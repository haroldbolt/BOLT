import { useLayoutEffect, useRef, type CSSProperties } from 'react';
import {
  Bone, Bug, Cat, Cookie, Dog, Package, PawPrint, Pill, ShoppingBasket, Sparkles, Tags,
  type LucideIcon,
} from 'lucide-react';
import { CATALOG_SECTIONS, type CatalogSection } from '../../lib/brandDirectory';
import './CustomerCategoryNav.css';

const icons: Record<CatalogSection, LucideIcon> = {
  Todo: ShoppingBasket,
  Marcas: Tags,
  Perros: Dog,
  Gatos: Cat,
  Alimentos: PawPrint,
  Arenas: Package,
  Snacks: Cookie,
  Farmacia: Pill,
  Antipulgas: Bug,
  Higiene: Sparkles,
  Accesorios: Bone,
};

interface CategoryNavProps {
  selectedCategory: CatalogSection;
  onSelectCategory: (category: CatalogSection) => void;
}

export function CustomerCategoryNav({ selectedCategory, onSelectCategory }: CategoryNavProps) {
  const viewport = useRef<HTMLElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const index = CATALOG_SECTIONS.indexOf(selectedCategory);

  useLayoutEffect(() => {
    const nav = viewport.current;
    const button = activeButton.current;
    if (!nav || !button) return;
    // Reveal external category changes without moving the page or stealing keyboard focus.
    const bounds = nav.getBoundingClientRect();
    const selected = button.getBoundingClientRect();
    if (selected.left < bounds.left) nav.scrollLeft += Math.floor(selected.left - bounds.left);
    else if (selected.right > bounds.right) nav.scrollLeft += Math.ceil(selected.right - bounds.right);
  }, [selectedCategory]);

  return (
    <nav ref={viewport} className="customer-category-nav" aria-label="Categorías del catálogo">
      <div className="customer-category-nav__rail">
        {CATALOG_SECTIONS.map(category => {
          const Icon = icons[category];
          const active = selectedCategory === category;
          return (
            <button
              key={category}
              ref={active ? activeButton : undefined}
              type="button"
              aria-pressed={active}
              onClick={() => onSelectCategory(category)}
            >
              <Icon aria-hidden="true" size={18} />
              <span>{category}</span>
            </button>
          );
        })}
        {index >= 0 && (
          <span
            className="customer-category-nav__indicator"
            style={{ '--category-index': index } as CSSProperties}
            aria-hidden="true"
          />
        )}
      </div>
    </nav>
  );
}
