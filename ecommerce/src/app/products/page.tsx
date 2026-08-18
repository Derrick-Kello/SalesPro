// Products listing — supports ?category=... and ?search=... query params.

import Link from "next/link";
import { ProductGrid } from "@/components/ProductGrid";
import { fetchCategories, fetchProducts } from "@/lib/api";
import { getActiveBranch } from "@/lib/serverBranch";

export const dynamic = "force-dynamic";

interface SearchParams {
	category?: string;
	search?: string;
}

export default async function ProductsPage({
	searchParams,
}: {
	searchParams: Promise<SearchParams>;
}) {
	const { slug, profile, record } = await getActiveBranch();
	const { category, search } = await searchParams;

	let products: Awaited<ReturnType<typeof fetchProducts>> = [];
	let categories: string[] = [];
	let error: string | null = null;

	if (record) {
		try {
			[products, categories] = await Promise.all([
				fetchProducts(slug, { category, search, limit: 200 }),
				fetchCategories(slug),
			]);
		} catch (err) {
			error = err instanceof Error ? err.message : "Could not load products.";
		}
	}

	const hasFilters = Boolean(search || category);

	return (
		<section className="mx-auto max-w-6xl px-5 sm:px-8 py-10 sm:py-14">
			<header className="flex flex-wrap items-end justify-between gap-4 mb-7">
				<div>
					<h1 className="font-display text-3xl sm:text-4xl font-medium">
						{category ? category : "All products"}
					</h1>
					<p className="text-sm text-muted-brand mt-1.5">
						{search ? (
							<>
								{products.length} result{products.length === 1 ? "" : "s"} for{" "}
								<strong>&ldquo;{search}&rdquo;</strong> at {profile.displayName}
							</>
						) : (
							<>
								{products.length} item{products.length === 1 ? "" : "s"} at{" "}
								{profile.displayName}
							</>
						)}
					</p>
				</div>
				<form className="flex items-center gap-2" action="/products" method="get">
					{category && <input type="hidden" name="category" value={category} />}
					<div className="relative">
						<svg
							aria-hidden
							className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
							width="15"
							height="15"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							style={{ color: "var(--color-muted)" }}
						>
							<circle cx="11" cy="11" r="8" />
							<path d="m21 21-4.3-4.3" />
						</svg>
						<input
							type="text"
							name="search"
							defaultValue={search || ""}
							placeholder="Search the store"
							className="input-brand w-56 !pl-9"
						/>
					</div>
					<button type="submit" className="btn-brand-soft text-sm">
						Search
					</button>
				</form>
			</header>

			<div className="flex flex-wrap gap-2 mb-8">
				<Link
					href="/products"
					className="chip-brand"
					style={
						!category
							? {
									background: "var(--color-foreground)",
									color: "var(--color-background)",
									borderColor: "var(--color-foreground)",
								}
							: undefined
					}
				>
					All
				</Link>
				{categories.map((c) => (
					<Link
						key={c}
						href={`/products?category=${encodeURIComponent(c)}`}
						className="chip-brand"
						style={
							c.toLowerCase() === (category || "").toLowerCase()
								? {
										background: "var(--color-foreground)",
										color: "var(--color-background)",
										borderColor: "var(--color-foreground)",
									}
								: undefined
						}
					>
						{c}
					</Link>
				))}
			</div>

			{error && (
				<div
					className="card-brand p-4 mb-6 text-sm"
					style={{ background: "var(--color-secondary)" }}
				>
					{error}
				</div>
			)}

			<ProductGrid
				products={products}
				showBrowseAllOnEmpty={hasFilters}
				emptyText={
					hasFilters
						? "No products match these filters at this branch."
						: "No products available at this branch yet."
				}
			/>
		</section>
	);
}
