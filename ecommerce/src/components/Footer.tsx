"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useBranch } from "./BranchProvider";

export function Footer() {
	const { profile, record } = useBranch();
	const ref = useRef<HTMLElement | null>(null);
	const [visible, setVisible] = useState(false);

	// Reveal the footer content the first time it scrolls into view.
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		if (typeof IntersectionObserver === "undefined") {
			setVisible(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					setVisible(true);
					observer.disconnect();
				}
			},
			{ threshold: 0.15 }
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const marqueeText = `${profile.displayName} ✦ ${profile.tagline} ✦ `;

	return (
		<footer
			ref={ref}
			className={`mt-auto border-t overflow-hidden ${visible ? "footer-visible" : ""}`}
			style={{ borderColor: "var(--color-border)" }}
		>
			<div className="mx-auto max-w-6xl px-5 sm:px-8 pt-14 pb-10 grid gap-10 sm:grid-cols-2 lg:grid-cols-4 text-sm">
				<div className="footer-reveal sm:col-span-2 lg:col-span-1">
					<div className="font-display text-xl font-medium mb-2">
						{profile.displayName}
					</div>
					<p className="text-muted-brand max-w-xs leading-relaxed">{profile.tagline}</p>
				</div>

				<div className="footer-reveal reveal-delay-1">
					<div className="label-micro mb-4" style={{ color: "var(--color-muted)" }}>
						Shop
					</div>
					<ul className="flex flex-col gap-2.5">
						<li>
							<Link href="/products" className="link-underline">
								All products
							</Link>
						</li>
						<li>
							<Link href="/cart" className="link-underline">
								Your bag
							</Link>
						</li>
						<li>
							<Link href="/" className="link-underline">
								New arrivals
							</Link>
						</li>
					</ul>
				</div>

				<div className="footer-reveal reveal-delay-2">
					<div className="label-micro mb-4" style={{ color: "var(--color-muted)" }}>
						Visit us
					</div>
					<p className="text-muted-brand leading-relaxed">
						{record?.location || "Accra, Ghana"}
					</p>
					{record?.phone && (
						<a
							href={`tel:${record.phone.replace(/\s+/g, "")}`}
							className="link-underline mt-2 inline-block"
						>
							{record.phone}
						</a>
					)}
				</div>

				<div className="footer-reveal reveal-delay-3">
					<div className="label-micro mb-4" style={{ color: "var(--color-muted)" }}>
						Good to know
					</div>
					<ul className="flex flex-col gap-2.5 text-muted-brand">
						<li>Secure Paystack payments</li>
						<li>Delivery across Ghana</li>
						<li>Live in-store inventory</li>
					</ul>
				</div>
			</div>

			{/* Watermark marquee — the wordmark drifting by, whisper-faint. */}
			<div
				className="footer-reveal reveal-delay-2 relative select-none pointer-events-none"
				aria-hidden
			>
				<div className="footer-marquee-track">
					{[0, 1].map((copy) => (
						<span
							key={copy}
							className="font-display whitespace-nowrap pr-8"
							style={{
								fontSize: "clamp(3.5rem, 9vw, 7rem)",
								lineHeight: 1.1,
								fontWeight: 500,
								color: "color-mix(in oklab, var(--color-foreground) 7%, transparent)",
							}}
						>
							{marqueeText.repeat(2)}
						</span>
					))}
				</div>
			</div>

			<div className="border-t" style={{ borderColor: "var(--color-border)" }}>
				<div
					className="footer-reveal reveal-delay-3 mx-auto max-w-6xl px-5 sm:px-8 py-5 flex flex-wrap items-center justify-between gap-2"
					style={{ color: "var(--color-muted)" }}
				>
					<span className="label-micro" style={{ fontSize: "0.58rem" }}>
						© {new Date().getFullYear()} {profile.displayName}
					</span>
					<span className="label-micro" style={{ fontSize: "0.58rem" }}>
						Powered by SalesPro Marketplace
					</span>
				</div>
			</div>
		</footer>
	);
}
