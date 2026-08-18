import Link from "next/link";

export default function ProductNotFound() {
	return (
		<section className="mx-auto max-w-xl px-5 py-20 text-center flex flex-col items-center gap-4 animate-fade-up">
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
			<h1 className="font-display text-3xl font-medium">Product not found</h1>
			<p className="text-muted-brand max-w-sm">
				That product may not be available at this branch right now — but the rest of
				the collection is.
			</p>
			<Link href="/products" className="btn-brand mt-2">
				Back to the shop
			</Link>
		</section>
	);
}
