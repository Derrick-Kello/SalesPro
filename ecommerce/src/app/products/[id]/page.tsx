import Link from "next/link";
import { notFound } from "next/navigation";
import { ProductImage } from "@/components/ProductImage";
import { ProductPurchasePanel } from "@/components/ProductPurchasePanel";
import { fetchProduct, fetchProducts } from "@/lib/api";
import { getActiveBranch } from "@/lib/serverBranch";
import { ProductGrid } from "@/components/ProductGrid";

export const dynamic = "force-dynamic";

export default async function ProductPage({
	params,
}: {
	params: Promise<{ id: string }>;
}) {
	const { id } = await params;
	const { slug, profile, record } = await getActiveBranch();
	if (!record) {
		return (
			<div className="mx-auto max-w-2xl p-10 text-center">
				<h1 className="font-display text-2xl mb-2">Store unavailable</h1>
				<p className="text-muted-brand">
					No matching branch was found in the inventory for this storefront.
				</p>
			</div>
		);
	}

	const product = await fetchProduct(slug, id).catch(() => null);
	if (!product) notFound();

	const related = await fetchProducts(slug, { category: product.category, limit: 8 })
		// Listings are grouped by garment, so the current product's group may be
		// represented by a sibling colour's id — match on name, not id, or the
		// garment you're looking at reappears under "More from…".
		.then((items) =>
			items
				.filter((p) => p.name.toLowerCase() !== product.name.toLowerCase())
				.slice(0, 4)
		)
		.catch(() => []);

	return (
		<article className="mx-auto max-w-6xl px-5 sm:px-8 py-10">
			<nav aria-label="Breadcrumb" className="text-xs text-muted-brand mb-6 flex gap-2 items-center">
				<Link href="/" className="hover:underline underline-offset-2">{profile.displayName}</Link>
				<span aria-hidden>/</span>
				<Link href="/products" className="hover:underline underline-offset-2">Shop</Link>
				<span aria-hidden>/</span>
				<Link
					href={`/products?category=${encodeURIComponent(product.category)}`}
					className="hover:underline underline-offset-2"
				>
					{product.category}
				</Link>
			</nav>

			<div className="grid lg:grid-cols-2 gap-8 lg:gap-14">
				<div className="flex flex-col gap-3 animate-fade-up">
					<div
						className="overflow-hidden border"
						style={{
							borderRadius: "var(--radius)",
							borderColor: "color-mix(in oklab, var(--color-border) 60%, transparent)",
						}}
					>
						<ProductImage
							name={product.name}
							category={product.category}
							className="aspect-square w-full"
						/>
					</div>
					<div className="grid grid-cols-3 gap-2">
						{[0, 1, 2].map((i) => (
							<ProductImage
								key={i}
								name={`${product.name} ${i}`}
								category=""
								className="aspect-square w-full opacity-80 transition-opacity hover:opacity-100"
							/>
						))}
					</div>
				</div>

				<div className="flex flex-col gap-6 animate-fade-up animate-delay-1">
					<header className="flex flex-col gap-2.5">
						<span className="label-micro" style={{ color: "var(--color-muted)" }}>
							{product.category}
						</span>
						<h1 className="font-display text-3xl sm:text-4xl font-medium leading-tight">
							{product.name}
						</h1>
					</header>
					<p className="text-sm leading-relaxed text-muted-brand max-w-prose">
						{product.description ||
							"A signature piece from our collection. Crafted with care and designed to last."}
					</p>

					<ProductPurchasePanel product={product} />

					<dl className="card-brand p-4 text-sm grid grid-cols-2 gap-y-2.5">
						<dt className="text-muted-brand">Branch</dt>
						<dd className="font-medium">{record.name}</dd>
						<dt className="text-muted-brand">Stock at branch</dt>
						<dd className="font-medium">{product.branchStock}</dd>
						{product.barcode && (
							<>
								<dt className="text-muted-brand">SKU</dt>
								<dd className="font-medium">{product.barcode}</dd>
							</>
						)}
					</dl>

					{/* Purchase reassurance — repeated near the action, where doubt strikes. */}
					<ul
						className="flex flex-col text-sm text-muted-brand divide-y"
						style={{ borderColor: "var(--color-border)" }}
					>
						<li className="py-2.5" style={{ borderColor: "inherit" }}>
							Secure payment via Paystack — order confirmed only after verification
						</li>
						<li className="py-2.5" style={{ borderColor: "inherit" }}>
							Delivered across Ghana from {record.location || "our boutique"}
						</li>
						<li className="py-2.5" style={{ borderColor: "inherit" }}>
							Live stock — reserved for you the moment payment clears
						</li>
					</ul>
				</div>
			</div>

			{related.length > 0 && (
				<section className="mt-16 sm:mt-20">
					<div className="flex items-end justify-between gap-3 mb-6">
						<h2 className="font-display text-2xl font-medium">
							More from {product.category}
						</h2>
						<Link
							href={`/products?category=${encodeURIComponent(product.category)}`}
							className="label-micro hover:underline underline-offset-4 decoration-1"
							style={{ fontSize: "0.62rem" }}
						>
							View all
						</Link>
					</div>
					<ProductGrid products={related} />
				</section>
			)}
		</article>
	);
}
