"use client";

import Link from "next/link";
import type { Product } from "@/lib/types";
import { ProductCard } from "./ProductCard";
import { useBranch } from "./BranchProvider";

interface Props {
	products: Product[];
	emptyText?: string;
	showBrowseAllOnEmpty?: boolean;
}

// `useBranch` reads context, but layout variant is part of the branch profile.
// We turn it into a CSS class on the grid wrapper so each variant feels distinct.
function gridClassFor(layout: string) {
	switch (layout) {
		case "minimal-luxury":
			return "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-10";
		case "modern-card":
			return "grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4";
		case "boutique-grid":
		default:
			return "grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-4";
	}
}

export function ProductGrid({ products, emptyText, showBrowseAllOnEmpty }: Props) {
	const { profile } = useBranch();
	if (!products.length) {
		return (
			<div className="text-center py-16 flex flex-col items-center gap-4">
				<div
					aria-hidden
					className="w-16 h-16 rounded-full grid place-items-center"
					style={{ background: "var(--color-secondary)", color: "var(--color-muted)" }}
				>
					<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
						<circle cx="11" cy="11" r="8" />
						<path d="m21 21-4.3-4.3" />
					</svg>
				</div>
				<p className="text-muted-brand max-w-sm">
					{emptyText || "Nothing here yet — check back soon."}
				</p>
				{showBrowseAllOnEmpty && (
					<Link href="/products" className="btn-brand-soft text-sm">
						Browse everything
					</Link>
				)}
			</div>
		);
	}
	return (
		<div className={gridClassFor(profile.layout)}>
			{products.map((p) => (
				<ProductCard key={p.id} product={p} />
			))}
		</div>
	);
}
