"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatMoney } from "@/lib/money";
import type { Product } from "@/lib/types";
import { ProductImage } from "./ProductImage";
import { useAuth } from "./AuthProvider";
import { useNotice } from "./NoticeProvider";

const LOW_STOCK_THRESHOLD = 5;

export function ProductCard({ product }: { product: Product }) {
	const router = useRouter();
	const { isAuthenticated } = useAuth();
	const { notify } = useNotice();
	const target = `/products/${product.id}`;
	const lowStock =
		product.inStock && product.branchStock > 0 && product.branchStock <= LOW_STOCK_THRESHOLD;

	// One card per garment; colours live behind it. A group spanning several
	// prices reads "from X" rather than picking one silently, and a group with
	// no priced colour never advertises GHS 0.00.
	const colourCount = product.variantCount ?? 1;
	const from = product.priceFrom ?? product.price;
	const to = product.priceTo ?? product.price;
	const priceLabel =
		from <= 0
			? "Price on request"
			: to > from
				? `from ${formatMoney(from)}`
				: formatMoney(from);

	function handleClick(e: React.MouseEvent<HTMLAnchorElement>) {
		if (isAuthenticated) return;
		e.preventDefault();
		notify("Please sign up to view this product.", "info");
		router.push(`/signup?next=${encodeURIComponent(target)}`);
	}

	return (
		<Link
			href={isAuthenticated ? target : `/signup?next=${encodeURIComponent(target)}`}
			onClick={handleClick}
			className="group product-card flex flex-col gap-3"
		>
			<div
				className="relative overflow-hidden border"
				style={{
					borderRadius: "var(--radius)",
					borderColor: "color-mix(in oklab, var(--color-border) 60%, transparent)",
				}}
			>
				<ProductImage
					name={product.name}
					category=""
					className="product-media aspect-[4/5] w-full"
				/>
				{!product.inStock && (
					<div
						className="absolute inset-0 grid place-items-center"
						style={{ background: "color-mix(in oklab, var(--color-background) 62%, transparent)" }}
					>
						<span className="label-micro" style={{ color: "var(--color-foreground)" }}>
							Sold out
						</span>
					</div>
				)}
				{lowStock && (
					<span
						className="absolute top-2.5 left-2.5 label-micro px-2 py-1"
						style={{
							fontSize: "0.56rem",
							background: "color-mix(in oklab, var(--color-background) 88%, transparent)",
							color: "var(--color-foreground)",
							borderRadius: "var(--radius)",
						}}
					>
						Only {product.branchStock} left
					</span>
				)}
			</div>
			<div className="flex flex-col gap-1">
				<span className="label-micro" style={{ color: "var(--color-muted)", fontSize: "0.58rem" }}>
					{product.category}
				</span>
				<h3 className="font-display text-base font-medium leading-snug line-clamp-2 group-hover:underline underline-offset-4 decoration-1">
					{product.name}
				</h3>
				{colourCount > 1 && (
					<span
						className="label-micro"
						style={{ color: "var(--color-muted)", fontSize: "0.56rem" }}
					>
						{colourCount} colours
					</span>
				)}
				<div className="flex items-center justify-between gap-2 pt-0.5">
					<span className="text-sm font-medium tracking-tight">
						{priceLabel}
					</span>
					{!isAuthenticated && (
						<span
							className="label-micro"
							style={{ color: "var(--color-muted)", fontSize: "0.56rem" }}
						>
							Sign up to view
						</span>
					)}
				</div>
			</div>
		</Link>
	);
}
