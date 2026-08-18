"use client";

// Paystack returns here after payment with `?reference=...&trxref=...`.
// We reload the pending order from sessionStorage and POST it to the backend,
// which re-verifies payment server-side before creating the Sale + decrementing
// inventory. The user's cart is cleared on success.

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { useBranch } from "@/components/BranchProvider";
import { useCart } from "@/components/CartProvider";
import { submitOrder } from "@/lib/api";
import { formatMoney } from "@/lib/money";
import type { OrderResponse } from "@/lib/types";

const PENDING_KEY = "salespro:pendingOrder";

interface PendingOrder {
	branchSlug: string;
	currency: string;
	shipping: number;
	customer: { name: string; email: string; phone: string; address: string };
	items: { productId: number; quantity: number; tagId: number | null }[];
	expectedTotal: number;
	reference?: string;
}

type Status = "verifying" | "success" | "error" | "missing";

export default function SuccessPage() {
	return (
		<Suspense fallback={<div className="mx-auto max-w-xl p-12 text-center text-muted-brand">Loading…</div>}>
			<SuccessInner />
		</Suspense>
	);
}

function SuccessInner() {
	const params = useSearchParams();
	const { profile, slug } = useBranch();
	const { clear } = useCart();
	const [status, setStatus] = useState<Status>("verifying");
	const [order, setOrder] = useState<OrderResponse | null>(null);
	const [error, setError] = useState<string | null>(null);
	const submitted = useRef(false);

	useEffect(() => {
		if (submitted.current) return;
		submitted.current = true;

		const reference = params.get("reference") || params.get("trxref") || "";
		const raw = sessionStorage.getItem(PENDING_KEY);
		if (!raw) {
			setStatus("missing");
			return;
		}
		let pending: PendingOrder;
		try {
			pending = JSON.parse(raw);
		} catch {
			setStatus("missing");
			return;
		}
		const ref = reference || pending.reference;
		if (!ref) {
			setStatus("error");
			setError("Payment reference missing.");
			return;
		}

		(async () => {
			try {
				const result = await submitOrder(pending.branchSlug || slug, {
					items: pending.items,
					customer: pending.customer,
					shipping: pending.shipping,
					paystackReference: ref,
					currency: pending.currency,
				});
				setOrder(result);
				setStatus("success");
				sessionStorage.removeItem(PENDING_KEY);
				clear();
			} catch (err) {
				setStatus("error");
				setError(err instanceof Error ? err.message : "Could not finalise order.");
			}
		})();
		// We deliberately omit `clear` and `slug` from deps — we only want this to
		// run once on mount.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	return (
		<section className="mx-auto max-w-xl px-5 sm:px-8 py-20 text-center flex flex-col items-center gap-4">
			{status === "verifying" && (
				<>
					<div
						className="w-16 h-16 rounded-full grid place-items-center"
						style={{ background: "var(--color-secondary)" }}
					>
						<svg
							className="animate-spin"
							width="24"
							height="24"
							viewBox="0 0 24 24"
							fill="none"
							stroke="var(--color-primary)"
							strokeWidth="2.5"
							strokeLinecap="round"
						>
							<path d="M21 12a9 9 0 1 1-6.219-8.56" />
						</svg>
					</div>
					<h1 className="font-display text-2xl font-medium">Confirming your payment…</h1>
					<p className="text-muted-brand text-sm max-w-sm">
						Hold tight while we verify with Paystack and reserve your items at{" "}
						{profile.displayName}. Don&apos;t close this page.
					</p>
				</>
			)}

			{status === "success" && order && (
				<>
					<div
						aria-hidden
						className="w-20 h-20 rounded-full grid place-items-center animate-pop-in"
						style={{
							background: "var(--color-primary)",
							color: "var(--color-primary-foreground)",
							boxShadow: "var(--shadow-lg)",
						}}
					>
						<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
							<polyline points="20 6 9 17 4 12" />
						</svg>
					</div>
					<h1 className="font-display text-3xl font-medium animate-fade-up">
						Order confirmed
					</h1>
					<p className="text-muted-brand animate-fade-up animate-delay-1">
						Thank you! We&apos;ve received your payment of{" "}
						<strong style={{ color: "var(--color-foreground)" }}>
							{formatMoney(order.grandTotal, order.currency)}
						</strong>
						.
					</p>
					<dl className="card-elevated p-5 text-sm grid grid-cols-2 gap-x-6 gap-y-2.5 w-full max-w-sm text-left animate-fade-up animate-delay-2">
						<dt className="text-muted-brand">Order number</dt>
						<dd className="font-semibold">#{order.orderId}</dd>
						<dt className="text-muted-brand">Branch</dt>
						<dd className="font-medium">{order.branch.name}</dd>
						<dt className="text-muted-brand">Reference</dt>
						<dd className="break-all font-mono text-xs self-center">{order.reference}</dd>
					</dl>
					<div
						className="card-brand p-4 text-sm text-left w-full max-w-sm animate-fade-up animate-delay-3"
						style={{ background: "var(--color-secondary)" }}
					>
						<div className="font-semibold mb-1.5">What happens next</div>
						<ul className="flex flex-col gap-1 text-muted-brand text-xs leading-relaxed">
							<li>1. {order.branch.name} packs your order from live stock.</li>
							<li>2. We&apos;ll reach you on your phone to arrange delivery.</li>
							<li>3. Keep your order number handy — it&apos;s your receipt.</li>
						</ul>
					</div>
					<Link href="/products" className="btn-brand mt-2 animate-fade-up animate-delay-4">
						Continue shopping
					</Link>
				</>
			)}

			{status === "error" && (
				<>
					<div
						aria-hidden
						className="w-16 h-16 rounded-full grid place-items-center text-2xl animate-pop-in"
						style={{
							background: "#a13a2e",
							color: "#faf7f2",
						}}
					>
						!
					</div>
					<h1 className="font-display text-2xl font-medium">Something went wrong</h1>
					<p className="text-muted-brand text-sm max-w-sm">
						{error || "We couldn't confirm your order. If you were charged, contact support — we'll sort it out."}
					</p>
					<Link href="/cart" className="btn-brand-soft mt-2">
						Back to cart
					</Link>
				</>
			)}

			{status === "missing" && (
				<>
					<h1 className="font-display text-2xl font-medium">No pending order</h1>
					<p className="text-muted-brand text-sm max-w-sm">
						We didn&apos;t find a checkout in progress. If you completed payment, your
						order may already be confirmed.
					</p>
					<Link href="/" className="btn-brand-soft mt-2">
						Go home
					</Link>
				</>
			)}
		</section>
	);
}
