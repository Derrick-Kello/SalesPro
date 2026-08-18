"use client";

import Link from "next/link";
import { useBranch } from "@/components/BranchProvider";
import { useCart } from "@/components/CartProvider";
import { useAuth } from "@/hooks/useAuth";
import { ProductImage } from "@/components/ProductImage";
import { formatMoney } from "@/lib/money";

export default function CartPage() {
	const { profile } = useBranch();
	const { isAuthenticated } = useAuth();
	const { lines, subtotal, removeLine, updateQuantity, clear, isHydrated } = useCart();

	if (!isAuthenticated) {
		return (
			<section className="mx-auto max-w-2xl px-5 sm:px-8 py-20 text-center flex flex-col gap-4 items-center animate-fade-up">
				<div
					aria-hidden
					className="w-20 h-20 rounded-full grid place-items-center"
					style={{ background: "var(--color-secondary)", color: "var(--color-primary)" }}
				>
					<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
						<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
						<path d="M3 6h18" />
						<path d="M16 10a4 4 0 0 1-8 0" />
					</svg>
				</div>
				<h1 className="font-display text-3xl font-medium">Sign up to view your bag</h1>
				<p className="text-muted-brand max-w-sm">
					We keep your bag tied to your account so you can continue from any session.
				</p>
				<Link href="/signup?next=%2Fcart" className="btn-brand mt-2">
					Sign up
				</Link>
				<Link href="/login?next=%2Fcart" className="btn-brand-soft">
					Log in
				</Link>
			</section>
		);
	}

	if (!isHydrated) {
		return (
			<div className="mx-auto max-w-5xl px-5 sm:px-8 py-12 grid lg:grid-cols-[2fr_1fr] gap-10">
				<div className="flex flex-col gap-3">
					<div className="skeleton h-8 w-40" />
					<div className="skeleton h-28" />
					<div className="skeleton h-28" />
				</div>
				<div className="skeleton h-56" />
			</div>
		);
	}

	if (lines.length === 0) {
		return (
			<section className="mx-auto max-w-2xl px-5 sm:px-8 py-20 text-center flex flex-col gap-4 items-center animate-fade-up">
				<div
					aria-hidden
					className="w-20 h-20 rounded-full grid place-items-center text-3xl"
					style={{ background: "var(--color-secondary)" }}
				>
					🛍
				</div>
				<h1 className="font-display text-3xl font-medium">Your bag is empty</h1>
				<p className="text-muted-brand max-w-sm">
					Browse {profile.displayName}&apos;s collection and add a few favourites.
				</p>
				<Link href="/products" className="btn-brand mt-2">
					Start shopping
				</Link>
			</section>
		);
	}

	const itemCount = lines.reduce((sum, l) => sum + l.quantity, 0);

	return (
		<section className="mx-auto max-w-5xl px-5 sm:px-8 py-10 grid lg:grid-cols-[2fr_1fr] gap-10">
			<div className="flex flex-col gap-4 animate-fade-up">
				<div className="flex items-baseline justify-between">
					<h1 className="font-display text-3xl font-medium">
						Your bag{" "}
						<span className="text-base font-normal text-muted-brand">
							({itemCount} item{itemCount === 1 ? "" : "s"})
						</span>
					</h1>
					<button
						type="button"
						onClick={clear}
						className="text-xs underline-offset-2 hover:underline text-muted-brand"
					>
						Clear all
					</button>
				</div>

				<ul className="flex flex-col gap-3">
					{lines.map((line) => (
						<li
							key={`${line.productId}::${line.tagId ?? "_"}`}
							className="card-elevated p-3 flex gap-4"
						>
							<Link href={`/products/${line.productId}`} className="shrink-0">
								<ProductImage
									name={line.name}
									category={line.tagLabel || ""}
									className="w-20 h-20 sm:w-24 sm:h-24"
								/>
							</Link>
							<div className="flex-1 flex flex-col min-w-0">
								<div className="flex items-start justify-between gap-3">
									<div className="min-w-0">
										<Link
											href={`/products/${line.productId}`}
											className="font-semibold hover:underline underline-offset-2 line-clamp-2"
										>
											{line.name}
										</Link>
										{line.tagLabel && (
											<div className="text-xs text-muted-brand mt-0.5">
												{line.tagLabel}
											</div>
										)}
										<div className="text-xs text-muted-brand mt-0.5">
											{formatMoney(line.price)} each
										</div>
									</div>
									<div className="font-semibold whitespace-nowrap">
										{formatMoney(line.price * line.quantity)}
									</div>
								</div>
								<div className="mt-auto pt-3 flex items-center justify-between">
									<div
										className="flex items-center overflow-hidden"
										style={{
											border: "1px solid var(--color-border)",
											borderRadius: "var(--radius)",
										}}
									>
										<button
											type="button"
											className="px-3 py-1.5 leading-none transition-colors hover:bg-black/5"
											onClick={() =>
												updateQuantity(line.productId, line.tagId, line.quantity - 1)
											}
											aria-label="Decrease quantity"
										>
											−
										</button>
										<span className="px-3 min-w-8 text-center font-semibold tabular-nums">
											{line.quantity}
										</span>
										<button
											type="button"
											className="px-3 py-1.5 leading-none transition-colors hover:bg-black/5"
											onClick={() =>
												updateQuantity(line.productId, line.tagId, line.quantity + 1)
											}
											aria-label="Increase quantity"
										>
											+
										</button>
									</div>
									<button
										type="button"
										onClick={() => removeLine(line.productId, line.tagId)}
										className="text-xs text-muted-brand hover:underline underline-offset-2 flex items-center gap-1"
									>
										<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
											<path d="M3 6h18" />
											<path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
											<path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
										</svg>
										Remove
									</button>
								</div>
							</div>
						</li>
					))}
				</ul>
			</div>

			<aside className="card-elevated p-5 h-fit lg:sticky lg:top-24 flex flex-col gap-3 animate-fade-up animate-delay-1">
				<h2 className="font-display text-lg font-medium">Order summary</h2>
				<dl className="flex flex-col gap-2 text-sm">
					<div className="flex justify-between">
						<dt className="text-muted-brand">Subtotal</dt>
						<dd>{formatMoney(subtotal)}</dd>
					</div>
					<div className="flex justify-between">
						<dt className="text-muted-brand">Shipping</dt>
						<dd className="text-muted-brand">Calculated next</dd>
					</div>
					<div
						className="flex justify-between text-base font-semibold pt-2 border-t"
						style={{ borderColor: "var(--color-border)" }}
					>
						<dt>Total</dt>
						<dd>{formatMoney(subtotal)}</dd>
					</div>
				</dl>
				<Link href="/checkout" className="btn-brand w-full justify-center">
					Continue to checkout
				</Link>
				<Link href="/products" className="btn-brand-ghost text-sm justify-center">
					← Keep shopping
				</Link>
				<p className="text-[11px] text-muted-brand text-center flex items-center justify-center gap-1.5 pt-1">
					<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
						<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
					</svg>
					Secure checkout powered by Paystack
				</p>
			</aside>
		</section>
	);
}
