"use client";

// Checkout: collect shipping/contact info, init Paystack on the server, then
// redirect to the Paystack hosted page. The pending order payload is stashed
// in sessionStorage so the success page (which Paystack redirects back to)
// can complete the order against the backend.

import { useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { useBranch } from "@/components/BranchProvider";
import { useCart } from "@/components/CartProvider";
import { useAuth } from "@/hooks/useAuth";
import { initPaystack } from "@/lib/api";
import { formatMoney, STORE_CURRENCY } from "@/lib/money";

const SHIPPING_FEE = 25; // GHS — flat rate; replace with calculator later.

interface PendingOrder {
	branchSlug: string;
	currency: string;
	shipping: number;
	customer: {
		name: string;
		email: string;
		phone: string;
		address: string;
	};
	items: { productId: number; quantity: number; tagId: number | null }[];
	expectedTotal: number;
	reference?: string;
}

const PENDING_KEY = "salespro:pendingOrder";

export default function CheckoutPage() {
	const router = useRouter();
	const { slug, profile, record } = useBranch();
	const { isAuthenticated, user } = useAuth();
	const { lines, subtotal, isHydrated } = useCart();
	const [submitting, setSubmitting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [form, setForm] = useState({
		name: user?.name || "",
		email: user?.email || "",
		phone: "",
		address: "",
		city: "",
		notes: "",
	});

	const total = subtotal + (lines.length ? SHIPPING_FEE : 0);

	function update<K extends keyof typeof form>(k: K, v: string) {
		setForm((prev) => ({ ...prev, [k]: v }));
	}

	async function handleSubmit(e: React.FormEvent) {
		e.preventDefault();
		setError(null);

		if (!record) {
			setError("This branch isn't available right now. Try again shortly.");
			return;
		}
		if (!lines.length) return;
		if (!form.name.trim() || !form.email.trim() || !form.phone.trim() || !form.address.trim()) {
			setError("Please fill in your name, email, phone and address.");
			return;
		}

		const payload: PendingOrder = {
			branchSlug: slug,
			currency: STORE_CURRENCY,
			shipping: SHIPPING_FEE,
			customer: {
				name: form.name.trim(),
				email: form.email.trim().toLowerCase(),
				phone: form.phone.trim(),
				address: [form.address.trim(), form.city.trim()].filter(Boolean).join(", "),
			},
			items: lines.map((l) => ({
				productId: l.productId,
				quantity: l.quantity,
				tagId: l.tagId,
			})),
			expectedTotal: Math.round((total + Number.EPSILON) * 100) / 100,
		};

		setSubmitting(true);
		try {
			const callbackUrl = `${window.location.origin}/checkout/success`;
			const init = await initPaystack({
				amount: payload.expectedTotal,
				email: payload.customer.email,
				currency: STORE_CURRENCY,
				callbackUrl,
				metadata: {
					branchSlug: slug,
					branchName: record.name,
					customerName: payload.customer.name,
					itemCount: lines.length,
				},
			});

			payload.reference = init.reference;
			window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(payload));

			window.location.href = init.authorizationUrl;
		} catch (err) {
			setSubmitting(false);
			setError(err instanceof Error ? err.message : "Could not start payment.");
		}
	}

	if (!isHydrated) {
		return (
			<div className="mx-auto max-w-5xl px-5 sm:px-8 py-12 grid lg:grid-cols-[1.3fr_1fr] gap-10">
				<div className="flex flex-col gap-4">
					<div className="skeleton h-8 w-40" />
					<div className="skeleton h-44" />
					<div className="skeleton h-44" />
				</div>
				<div className="skeleton h-64" />
			</div>
		);
	}
	if (!isAuthenticated) {
		return (
			<section className="mx-auto max-w-2xl px-5 sm:px-8 py-20 text-center flex flex-col gap-4 items-center animate-fade-up">
				<h1 className="font-display text-3xl font-medium">Sign up to checkout</h1>
				<p className="text-muted-brand">
					Create an account to maintain your cart and complete payment.
				</p>
				<Link href="/signup?next=%2Fcheckout" className="btn-brand mt-2">
					Sign up
				</Link>
				<Link href="/login?next=%2Fcheckout" className="btn-brand-soft">
					Log in
				</Link>
			</section>
		);
	}

	if (!lines.length) {
		return (
			<section className="mx-auto max-w-2xl px-5 sm:px-8 py-20 text-center flex flex-col gap-4 items-center animate-fade-up">
				<h1 className="font-display text-3xl font-medium">Your bag is empty</h1>
				<p className="text-muted-brand">Add a few items to {profile.displayName} before checking out.</p>
				<Link href="/products" className="btn-brand">Shop the collection</Link>
			</section>
		);
	}

	return (
		<section className="mx-auto max-w-5xl px-5 sm:px-8 py-10">
			{/* Progress indicator — orient the customer inside the money path. */}
			<ol className="flex items-center gap-2 text-xs mb-8 animate-fade-up" aria-label="Checkout progress">
				<Step label="Bag" state="done" href="/cart" />
				<StepDivider />
				<Step label="Details" state="current" />
				<StepDivider />
				<Step label="Payment" state="upcoming" />
			</ol>

			<div className="grid lg:grid-cols-[1.3fr_1fr] gap-10">
				<form onSubmit={handleSubmit} className="flex flex-col gap-6 animate-fade-up">
					<header>
						<h1 className="font-display text-3xl font-medium mb-1">Checkout</h1>
						<p className="text-sm text-muted-brand">
							Shipping from {record?.name || profile.displayName} ·{" "}
							{record?.location || "Accra"}
						</p>
					</header>

					<fieldset className="card-elevated p-5 flex flex-col gap-3">
						<legend className="text-sm font-semibold px-1">Contact</legend>
						<Field
							label="Full name"
							value={form.name}
							onChange={(v) => update("name", v)}
							autoComplete="name"
							required
						/>
						<div className="grid sm:grid-cols-2 gap-3">
							<Field
								label="Email"
								type="email"
								value={form.email}
								onChange={(v) => update("email", v)}
								autoComplete="email"
								required
							/>
							<Field
								label="Phone"
								type="tel"
								value={form.phone}
								onChange={(v) => update("phone", v)}
								autoComplete="tel"
								required
							/>
						</div>
					</fieldset>

					<fieldset className="card-elevated p-5 flex flex-col gap-3">
						<legend className="text-sm font-semibold px-1">Shipping address</legend>
						<Field
							label="Address line"
							value={form.address}
							onChange={(v) => update("address", v)}
							autoComplete="street-address"
							required
						/>
						<Field
							label="City / Region"
							value={form.city}
							onChange={(v) => update("city", v)}
							autoComplete="address-level2"
						/>
						<Field
							label="Delivery notes (optional)"
							value={form.notes}
							onChange={(v) => update("notes", v)}
						/>
					</fieldset>

					{error && (
						<div
							role="alert"
							className="card-brand p-3 text-sm flex items-start gap-2"
							style={{
								borderColor: "#a13a2e",
								color: "#a13a2e",
							}}
						>
							<svg className="shrink-0 mt-0.5" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
								<circle cx="12" cy="12" r="10" />
								<line x1="12" y1="8" x2="12" y2="12" />
								<line x1="12" y1="16" x2="12.01" y2="16" />
							</svg>
							{error}
						</div>
					)}

					<button type="submit" disabled={submitting} className="btn-brand w-full justify-center">
						{submitting ? (
							<>
								<Spinner />
								Redirecting to Paystack…
							</>
						) : (
							<>
								<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
									<rect x="3" y="11" width="18" height="11" rx="2" />
									<path d="M7 11V7a5 5 0 0 1 10 0v4" />
								</svg>
								Pay {formatMoney(total)} with Paystack
							</>
						)}
					</button>
					<p className="text-xs text-muted-brand text-center">
						You&apos;ll be redirected to Paystack&apos;s secure page to finish payment.
						Your order is created and stock is reserved only after a successful payment.
					</p>
				</form>

				<aside className="card-elevated p-5 h-fit lg:sticky lg:top-24 flex flex-col gap-3 animate-fade-up animate-delay-1">
					<h2 className="font-display text-lg font-medium">Order summary</h2>
					<ul className="flex flex-col gap-2 text-sm">
						{lines.map((l) => (
							<li key={`${l.productId}::${l.tagId ?? "_"}`} className="flex justify-between gap-3">
								<span className="flex-1">
									<span
										className="inline-grid place-items-center min-w-5 h-5 px-1 mr-1.5 rounded-full text-[11px] font-semibold align-middle"
										style={{ background: "var(--color-secondary)" }}
									>
										{l.quantity}
									</span>
									{l.name}
									{l.tagLabel && (
										<span className="text-muted-brand"> · {l.tagLabel}</span>
									)}
								</span>
								<span className="whitespace-nowrap">{formatMoney(l.price * l.quantity)}</span>
							</li>
						))}
					</ul>
					<div
						className="pt-3 border-t flex flex-col gap-1 text-sm"
						style={{ borderColor: "var(--color-border)" }}
					>
						<div className="flex justify-between">
							<span className="text-muted-brand">Subtotal</span>
							<span>{formatMoney(subtotal)}</span>
						</div>
						<div className="flex justify-between">
							<span className="text-muted-brand">Shipping</span>
							<span>{formatMoney(SHIPPING_FEE)}</span>
						</div>
						<div className="flex justify-between font-semibold text-base pt-2">
							<span>Total</span>
							<span>{formatMoney(total)}</span>
						</div>
					</div>
					<p className="text-[11px] text-muted-brand text-center flex items-center justify-center gap-1.5 pt-1">
						<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
							<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
						</svg>
						Payments encrypted &amp; verified by Paystack
					</p>
				</aside>
			</div>
		</section>
	);
}

function Step({
	label,
	state,
	href,
}: {
	label: string;
	state: "done" | "current" | "upcoming";
	href?: string;
}) {
	const content = (
		<span
			className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full font-medium"
			style={
				state === "current"
					? {
							background: "var(--color-primary)",
							color: "var(--color-primary-foreground)",
						}
					: state === "done"
						? { background: "var(--color-secondary)" }
						: { color: "var(--color-muted)" }
			}
			aria-current={state === "current" ? "step" : undefined}
		>
			{state === "done" && (
				<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
					<polyline points="20 6 9 17 4 12" />
				</svg>
			)}
			{label}
		</span>
	);
	return <li>{href ? <Link href={href}>{content}</Link> : content}</li>;
}

function StepDivider() {
	return (
		<li aria-hidden className="w-6 h-px" style={{ background: "var(--color-border)" }} />
	);
}

function Spinner() {
	return (
		<svg
			className="animate-spin"
			width="15"
			height="15"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.5"
			strokeLinecap="round"
		>
			<path d="M21 12a9 9 0 1 1-6.219-8.56" />
		</svg>
	);
}

function Field({
	label,
	value,
	onChange,
	type = "text",
	autoComplete,
	required,
}: {
	label: string;
	value: string;
	onChange: (v: string) => void;
	type?: string;
	autoComplete?: string;
	required?: boolean;
}) {
	return (
		<label className="flex flex-col gap-1">
			<span className="text-xs font-medium text-muted-brand">
				{label}
				{required && <span style={{ color: "var(--color-accent)" }}> *</span>}
			</span>
			<input
				type={type}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				autoComplete={autoComplete}
				required={required}
				className="input-brand"
			/>
		</label>
	);
}
