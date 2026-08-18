// Local branding/theme registry for storefront branches.
//
// The backend (Branch table) is the source of truth for which branches exist
// and which products belong to them. This file only adds the *visual* layer
// (logo, colors, layout variant, tagline, font) keyed by slug.
//
// Design language: premium-minimal. Every branch stays near-monochrome —
// ink foregrounds on ivory/white paper with hairline borders. Branches are
// differentiated by temperature (warm vs cool neutrals), radius and type,
// NOT by loud color. `accent` is a muted tone reserved for small semantic
// moments (low stock, errors, active links) and must never dominate a page.
//
// To add a new branch storefront WITHOUT a code change you can:
//   1) Insert a Branch row in the database with the desired name (slug is
//      derived as a kebab-cased version of the name).
//   2) The site will fall back to DEFAULT_THEME below and still render.
// To customise the new branch's look, add an entry to BRANCH_PROFILES.

import type { BranchSlug } from "./types";

export type LayoutVariant = "boutique-grid" | "minimal-luxury" | "modern-card";

export interface BranchTheme {
	primary: string;
	primaryForeground: string;
	secondary: string;
	accent: string;
	background: string;
	foreground: string;
	muted: string;
	border: string;
	radius: string;
	fontHeading: string;
	fontBody: string;
}

export const DEFAULT_THEME: BranchTheme = {
	primary: "#161616",
	primaryForeground: "#fdfdfc",
	secondary: "#f4f4f2",
	accent: "#8a7357",
	background: "#fdfdfc",
	foreground: "#161616",
	muted: "#87847e",
	border: "#e8e7e3",
	radius: "0.125rem",
	fontHeading: "var(--font-display)",
	fontBody: "var(--font-body)",
};

export const BRANCH_PROFILES: Record<BranchSlug, BranchProfile> = {
	odeneho: {
		slug: "odeneho",
		displayName: "Odeneho Clothing",
		tagline: "Royal threads. Made in Ghana.",
		logoMark: "Od",
		heroEyebrow: "New Season",
		heroTitle: "Heritage tailoring,\nreimagined for today.",
		heroSubtitle:
			"Hand-finished kaftans, kente blends and ceremonial pieces — sourced from the Odeneho atelier and shipped across Ghana.",
		layout: "boutique-grid",
		theme: {
			// Warm monochrome: espresso ink on ivory paper, bronze accent.
			primary: "#2a2018",
			primaryForeground: "#faf7f2",
			secondary: "#f1ede5",
			accent: "#8a6b47",
			background: "#faf8f4",
			foreground: "#211a13",
			muted: "#8a8175",
			border: "#e5dfd3",
			radius: "0.25rem",
			fontHeading: "var(--font-display)",
			fontBody: "var(--font-body)",
		},
	},
	madepa: {
		slug: "madepa",
		displayName: "Madepa Clothing",
		tagline: "Modern luxury, unapologetic style.",
		logoMark: "Ma",
		heroEyebrow: "Capsule Drop",
		heroTitle: "Quietly bold pieces\nfor everyday icons.",
		heroSubtitle:
			"A curated edit of resort wear, tailored separates and limited collaborations from the Madepa studio in East Legon.",
		layout: "minimal-luxury",
		theme: {
			// Cool monochrome: pure ink on white, graphite accent, sharp corners.
			primary: "#101012",
			primaryForeground: "#fafafa",
			secondary: "#f4f4f4",
			accent: "#55565c",
			background: "#ffffff",
			foreground: "#111113",
			muted: "#83838a",
			border: "#e7e7e6",
			radius: "0rem",
			fontHeading: "var(--font-display)",
			fontBody: "var(--font-body)",
		},
	},
};

export interface BranchProfile {
	slug: BranchSlug;
	displayName: string;
	tagline: string;
	logoMark: string; // short text or initials shown in the navbar pill
	heroEyebrow: string;
	heroTitle: string;
	heroSubtitle: string;
	layout: LayoutVariant;
	theme: BranchTheme;
}

export function getBranchProfile(slug: BranchSlug | null | undefined): BranchProfile {
	const key = (slug || "").toLowerCase();
	if (key && BRANCH_PROFILES[key]) return BRANCH_PROFILES[key];
	// Synthetic profile for unknown branches — preserves multi-tenancy without
	// requiring a code deploy when a new Branch row is added.
	return {
		slug: key || "default",
		displayName: key ? capitalize(key) : "Marketplace",
		tagline: "Discover what's in store.",
		logoMark: key ? key.slice(0, 2).toUpperCase() : "MP",
		heroEyebrow: "Welcome",
		heroTitle: "Shop the latest\nfrom your local store.",
		heroSubtitle: "Browse curated picks and have them delivered fast.",
		layout: "modern-card",
		theme: DEFAULT_THEME,
	};
}

function capitalize(s: string) {
	return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Convert a theme object into inline CSS variable declarations for next/script
 *  usage; kept as a helper instead of inline strings in JSX for testability. */
export function themeToCssVars(theme: BranchTheme): Record<string, string> {
	return {
		"--color-primary": theme.primary,
		"--color-primary-foreground": theme.primaryForeground,
		"--color-secondary": theme.secondary,
		"--color-accent": theme.accent,
		"--color-background": theme.background,
		"--color-foreground": theme.foreground,
		"--color-muted": theme.muted,
		"--color-border": theme.border,
		"--radius": theme.radius,
		"--font-heading": theme.fontHeading,
		"--font-body": theme.fontBody,
	};
}
