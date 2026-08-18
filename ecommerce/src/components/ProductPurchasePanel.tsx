"use client";

// Variant picker + quantity stepper + add-to-cart, scoped to one product.
// Renders nothing dynamic on the server so it's safe inside a Server Component
// product page.

import { useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCart } from "@/components/CartProvider";
import { useAuth } from "@/components/AuthProvider";
import { useNotice } from "@/components/NoticeProvider";
import { formatMoney } from "@/lib/money";
import type { Product, ProductTag } from "@/lib/types";

interface Props {
	product: Product;
}

const LOW_STOCK_THRESHOLD = 5;

export function ProductPurchasePanel({ product }: Props) {
	const router = useRouter();
	const pathname = usePathname();
	const { addLine } = useCart();
	const { isAuthenticated } = useAuth();
	const { notify } = useNotice();
	const groupNames = useMemo(() => Object.keys(product.variantGroups), [product]);
	const firstAvailableTag = useMemo(() => {
		for (const group of Object.values(product.variantGroups)) {
			const available = group.find((t) => t.quantity == null || t.quantity > 0);
			if (available) return available;
		}
		return null;
	}, [product]);
	const [selectedTagId, setSelectedTagId] = useState<number | null>(() => {
		if (groupNames.length === 0) return null;
		return firstAvailableTag?.id ?? null;
	});
	const [qty, setQty] = useState(1);
	const [justAdded, setJustAdded] = useState(false);

	const selectedTag = useMemo<ProductTag | null>(() => {
		for (const g of Object.values(product.variantGroups)) {
			const hit = g.find((t) => t.id === selectedTagId);
			if (hit) return hit;
		}
		return null;
	}, [product, selectedTagId]);

	// If the product tracks per-tag stock the per-tag quantity wins, otherwise
	// fall back to the branch-level stock from the product summary.
	const tracksPerTagStock = useMemo(
		() => Object.values(product.variantGroups).some((g) => g.some((t) => t.quantity != null)),
		[product]
	);
	// For tracked-tag products, some tags may have `quantity = null` (untracked).
	// In that case we should fall back to branch-level stock, not zero.
	const maxStock = tracksPerTagStock
		? selectedTag
			? selectedTag.quantity ?? product.branchStock
			: 0
		: product.branchStock;
	const requiresTag = tracksPerTagStock;
	// Each colour is its own product row, so an unpriced row would otherwise
	// check out at GHS 0.00. Treat 0 as "not yet priced" and refuse the sale.
	const unpriced = product.price <= 0;
	const cantBuy =
		!product.inStock || maxStock <= 0 || unpriced || (requiresTag && !selectedTag);
	const lowStock = maxStock > 0 && maxStock <= LOW_STOCK_THRESHOLD;
	const colours = product.variants ?? [];

	function isAvailable(t: ProductTag) {
		return t.quantity == null || t.quantity > 0;
	}

	function handleAdd() {
		if (cantBuy) return;
		if (!isAuthenticated) {
			notify("Please sign up to add products to cart.", "info");
			router.push(`/signup?next=${encodeURIComponent(pathname || `/products/${product.id}`)}`);
			return;
		}
		addLine({
			productId: product.id,
			name: product.name,
			price: product.price,
			quantity: qty,
			tagId: selectedTag?.id ?? null,
			// Display-only label (never sent with the order). Falls back to the
			// colour so two colours of one garment aren't identical bag lines.
			tagLabel: selectedTag?.name ?? (colours.length > 1 ? product.variant : null),
			maxStock: Math.max(qty, maxStock),
		});
		notify(`${product.name} added to your bag.`, "success");
		setJustAdded(true);
		setTimeout(() => setJustAdded(false), 1500);
	}

	function handleBuyNow() {
		if (cantBuy) return;
		if (!isAuthenticated) {
			notify("Please sign up to continue.", "info");
			router.push(`/signup?next=${encodeURIComponent(pathname || `/products/${product.id}`)}`);
			return;
		}
		handleAdd();
		router.push("/checkout");
	}

	return (
		<div className="flex flex-col gap-5">
			<div className="flex items-baseline gap-3">
				<span className="text-2xl sm:text-3xl font-medium tracking-tight">
					{unpriced ? "Price on request" : formatMoney(product.price)}
				</span>
				{lowStock && !unpriced && (
					<span className="label-micro" style={{ color: "var(--color-accent)", fontSize: "0.6rem" }}>
						Only {maxStock} left
					</span>
				)}
			</div>

			{colours.length > 1 && (
				<div className="flex flex-col gap-2">
					<div className="text-sm font-medium">
						Colour
						<span className="text-muted-brand font-normal"> — {product.variant}</span>
					</div>
					<div className="flex flex-wrap gap-2">
						{colours.map((c) => {
							const active = c.id === product.id;
							return (
								<Link
									key={c.id}
									// Each colour is a distinct product row, so switching colour
									// navigates — price, stock and SKU all come from the server
									// for the colour actually being bought.
									href={`/products/${c.id}`}
									scroll={false}
									aria-current={active ? "true" : undefined}
									className="chip-brand text-sm"
									style={
										active
											? {
													background: "var(--color-primary)",
													color: "var(--color-primary-foreground)",
													borderColor: "var(--color-primary)",
													boxShadow: "var(--shadow-sm)",
												}
											: !c.inStock
												? { opacity: 0.45 }
												: undefined
									}
									title={c.inStock ? undefined : "Sold out at this branch"}
								>
									{c.variant}
								</Link>
							);
						})}
					</div>
				</div>
			)}

			{groupNames.map((g) => (
				<div key={g} className="flex flex-col gap-2">
					<div className="text-sm font-medium">
						{g}
						{requiresTag && <span style={{ color: "var(--color-accent)" }}> *</span>}
						{selectedTag && (
							<span className="text-muted-brand font-normal"> — {selectedTag.name}</span>
						)}
					</div>
					<div className="flex flex-wrap gap-2">
						{product.variantGroups[g].map((t) => {
							const out = !isAvailable(t);
							const active = t.id === selectedTagId;
							return (
								<button
									key={t.id}
									type="button"
									disabled={out}
									onClick={() => setSelectedTagId(t.id)}
									aria-pressed={active}
									className="chip-brand text-sm disabled:opacity-40 disabled:line-through"
									style={
										active
											? {
													background: "var(--color-primary)",
													color: "var(--color-primary-foreground)",
													borderColor: "var(--color-primary)",
													boxShadow: "var(--shadow-sm)",
												}
											: undefined
									}
									title={out ? "Sold out" : undefined}
								>
									{t.name}
									{t.quantity != null && (
										<span className="opacity-70">· {t.quantity}</span>
									)}
								</button>
							);
						})}
					</div>
				</div>
			))}

			<div className="flex items-center gap-3">
				<div
					className="flex items-center overflow-hidden"
					style={{
						border: "1px solid var(--color-border)",
						borderRadius: "var(--radius)",
					}}
				>
					<button
						type="button"
						className="px-3.5 py-2 text-lg leading-none transition-colors hover:bg-black/5 disabled:opacity-35"
						onClick={() => setQty((q) => Math.max(1, q - 1))}
						disabled={qty <= 1}
						aria-label="Decrease quantity"
					>
						−
					</button>
					<span className="px-3 min-w-9 text-center font-semibold tabular-nums" aria-live="polite">
						{qty}
					</span>
					<button
						type="button"
						className="px-3.5 py-2 text-lg leading-none transition-colors hover:bg-black/5 disabled:opacity-35"
						onClick={() => setQty((q) => Math.min(maxStock || 99, q + 1))}
						disabled={qty >= (maxStock || 99)}
						aria-label="Increase quantity"
					>
						+
					</button>
				</div>
				<span className="text-xs text-muted-brand flex items-center gap-1.5">
					<span
						aria-hidden
						className="w-1.5 h-1.5 rounded-full"
						style={{
							background: maxStock > 0
								? lowStock
									? "var(--color-accent)"
									: "#4a7a5c"
								: "#a13a2e",
						}}
					/>
					{maxStock > 0
						? `${maxStock} available at this branch`
						: "Out of stock"}
				</span>
			</div>

			<div className="flex flex-wrap gap-3">
				<button
					type="button"
					onClick={handleAdd}
					disabled={cantBuy}
					className="btn-brand flex-1 sm:flex-none sm:min-w-44"
				>
					{justAdded ? (
						<>
							<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
								<polyline points="20 6 9 17 4 12" />
							</svg>
							Added to bag
						</>
					) : (
						"Add to bag"
					)}
				</button>
				<button
					type="button"
					onClick={handleBuyNow}
					disabled={cantBuy}
					className="btn-brand-soft flex-1 sm:flex-none"
				>
					Buy now
				</button>
			</div>

			{unpriced && (
				<p className="text-xs" style={{ color: "var(--color-accent)" }}>
					This colour isn&apos;t priced online yet — contact the branch to order it.
				</p>
			)}

			{requiresTag && !selectedTag && (
				<p className="text-xs" style={{ color: "var(--color-accent)" }}>
					Choose a variant to continue.
				</p>
			)}
		</div>
	);
}
