"use client";

import Link from "next/link";
import { useBranch } from "./BranchProvider";

const TRUST_POINTS = [
	"Secure Paystack checkout",
	"Nationwide delivery",
	"Live boutique stock",
];

export function Hero() {
	const { profile } = useBranch();
	const isMinimal = profile.layout === "minimal-luxury";

	return (
		<section
			className="relative overflow-hidden border-b flex flex-col"
			style={{
				borderColor: "var(--color-border)",
				// Fill the first viewport (minus the sticky navbar) — the trust
				// line sits exactly on the fold.
				minHeight: "calc(100svh - 4.5rem)",
			}}
		>
			<div className="relative flex-1 w-full mx-auto max-w-6xl px-5 sm:px-8 py-14 sm:py-16 grid lg:grid-cols-[1.15fr_1fr] gap-12 lg:gap-16 items-center content-center">
				<div className="flex flex-col gap-6">
					<span className="label-micro animate-fade-up" style={{ color: "var(--color-muted)" }}>
						{profile.heroEyebrow}
					</span>
					<h1
						className={`font-display whitespace-pre-line leading-[1.04] animate-fade-up animate-delay-1 ${
							isMinimal
								? "text-4xl sm:text-6xl lg:text-[4.25rem] font-medium"
								: "text-4xl sm:text-5xl lg:text-6xl font-medium"
						}`}
					>
						{profile.heroTitle}
					</h1>
					<p className="text-base sm:text-lg max-w-xl leading-relaxed text-muted-brand animate-fade-up animate-delay-2">
						{profile.heroSubtitle}
					</p>
					<div className="flex flex-wrap gap-3 mt-3 animate-fade-up animate-delay-3">
						<Link href="/products" className="btn-brand">
							Shop the collection
						</Link>
						<Link href="/products" className="btn-brand-soft">
							New arrivals
						</Link>
					</div>
				</div>

				{/* Editorial visual — one composed tonal panel, not a color collage. */}
				<div className="relative max-w-md w-full mx-auto lg:ml-auto animate-fade-up animate-delay-2">
					<div
						className="relative aspect-[4/5] w-full overflow-hidden"
						style={{
							background:
								"linear-gradient(165deg, var(--color-secondary), color-mix(in oklab, var(--color-secondary) 70%, var(--color-primary) 12%))",
							borderRadius: "var(--radius)",
						}}
					>
						{/* Inner hairline frame — the gallery-mat detail. */}
						<div
							aria-hidden
							className="absolute inset-4 sm:inset-5 pointer-events-none"
							style={{
								border: "1px solid color-mix(in oklab, var(--color-foreground) 18%, transparent)",
								borderRadius: "var(--radius)",
							}}
						/>
						<div className="absolute inset-0 flex flex-col items-center justify-center gap-4">
							<span
								className="font-display select-none"
								style={{
									fontSize: "clamp(4.5rem, 12vw, 7.5rem)",
									fontWeight: 500,
									lineHeight: 1,
									color: "color-mix(in oklab, var(--color-foreground) 82%, var(--color-secondary))",
								}}
							>
								{profile.logoMark}
							</span>
							<span className="label-micro" style={{ color: "var(--color-muted)" }}>
								{profile.displayName}
							</span>
						</div>
						<span
							className="absolute bottom-4 left-1/2 -translate-x-1/2 label-micro whitespace-nowrap"
							style={{ color: "color-mix(in oklab, var(--color-muted) 75%, transparent)", fontSize: "0.58rem" }}
						>
							Est. Ghana
						</span>
					</div>
				</div>
			</div>

			{/* Trust line — quiet reassurance, typography only. */}
			<div className="border-t" style={{ borderColor: "var(--color-border)" }}>
				<div className="mx-auto max-w-6xl px-5 sm:px-8 py-4 flex flex-wrap items-center justify-center sm:justify-between gap-x-8 gap-y-2">
					{TRUST_POINTS.map((point, i) => (
						<span
							key={point}
							className={`label-micro ${i === 1 ? "hidden sm:inline" : ""}`}
							style={{ color: "var(--color-muted)", fontSize: "0.62rem" }}
						>
							{point}
						</span>
					))}
				</div>
			</div>
		</section>
	);
}
