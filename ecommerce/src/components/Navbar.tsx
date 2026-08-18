"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useBranch } from "./BranchProvider";
import { useCart } from "./CartProvider";
import { useAuth } from "./AuthProvider";

export function Navbar() {
	const { profile, slug, record } = useBranch();
	const { itemCount } = useCart();
	const { user, isAuthenticated, logout } = useAuth();
	const pathname = usePathname();

	const isActive = (href: string) =>
		href === "/" ? pathname === "/" : pathname.startsWith(href);

	const navLinkStyle = (href: string) =>
		isActive(href)
			? { textDecoration: "underline", textUnderlineOffset: "6px", textDecorationThickness: "1px" }
			: undefined;

	return (
		<header
			className="sticky top-0 z-30 backdrop-blur-md border-b"
			style={{
				background: "color-mix(in oklab, var(--color-background) 88%, transparent)",
				borderColor: "var(--color-border)",
			}}
		>
			<div className="mx-auto max-w-6xl px-5 sm:px-8 py-4 flex items-center justify-between gap-3">
				<Link href="/" className="flex items-center gap-3 group min-w-0">
					<span
						aria-hidden
						className="grid place-items-center w-9 h-9 shrink-0 font-display font-medium text-sm border"
						style={{
							borderColor: "var(--color-foreground)",
							color: "var(--color-foreground)",
							borderRadius: "var(--radius)",
						}}
					>
						{profile.logoMark}
					</span>
					<span className="hidden sm:flex flex-col leading-tight min-w-0">
						<span className="font-display text-lg font-medium truncate">
							{profile.displayName}
						</span>
						<span
							className="label-micro truncate"
							style={{ color: "var(--color-muted)", fontSize: "0.55rem" }}
						>
							{profile.tagline}
						</span>
					</span>
				</Link>

				<nav className="flex items-center gap-0.5 sm:gap-2">
					<Link href="/" className="btn-brand-ghost" style={navLinkStyle("/")}>
						Home
					</Link>
					<Link href="/products" className="btn-brand-ghost" style={navLinkStyle("/products")}>
						Shop
					</Link>
					<Link
						href="/cart"
						className="btn-brand-ghost relative"
						style={navLinkStyle("/cart")}
						aria-label={`Cart, ${itemCount} item${itemCount === 1 ? "" : "s"}`}
					>
						<svg
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						>
							<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
							<path d="M3 6h18" />
							<path d="M16 10a4 4 0 0 1-8 0" />
						</svg>
						<span className="hidden sm:inline">Cart</span>
						{itemCount > 0 && (
							<span
								className="absolute -top-1 -right-1 grid place-items-center min-w-4.5 h-4.5 px-1 rounded-full text-[10px] font-semibold animate-pop-in"
								style={{
									background: "var(--color-foreground)",
									color: "var(--color-background)",
								}}
							>
								{itemCount > 99 ? "99+" : itemCount}
							</span>
						)}
					</Link>
					{isAuthenticated ? (
						<>
							<span
								className="hidden md:inline label-micro px-2 max-w-32 truncate"
								style={{ color: "var(--color-muted)", fontSize: "0.6rem" }}
							>
								{user?.name?.split(" ")[0]}
							</span>
							<button type="button" onClick={logout} className="btn-brand-ghost">
								Log out
							</button>
						</>
					) : (
						<>
							<Link href="/login" className="btn-brand-ghost hidden sm:inline-flex">
								Log in
							</Link>
							<Link href="/signup" className="btn-brand !py-2.5 !px-4">
								Sign up
							</Link>
						</>
					)}
				</nav>
			</div>

			{!record && (
				<div
					className="text-center text-xs py-1.5 px-4"
					style={{ background: "var(--color-secondary)", color: "var(--color-muted)" }}
				>
					Showing fallback storefront for &ldquo;{slug}&rdquo; — no matching branch in
					the inventory yet.
				</div>
			)}
		</header>
	);
}
